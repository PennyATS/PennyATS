import { createHash, createHmac, randomUUID } from "node:crypto";
import { openFileBytes, sealFileBytes } from "./file-encryption";

const KEY_PATTERN = /^[0-9a-f-]{36}\.[a-z]{2,5}$/;

export type S3StorageConfig = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  fetchImpl?: typeof fetch;
};

/** Minimal S3-compatible object storage (Put/Get/Delete/List) with SigV4. */
export class S3CompatibleStorage {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: S3StorageConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async put(bytes: Uint8Array, extension: string): Promise<string> {
    const key = `${randomUUID()}${extension.toLowerCase()}`;
    const sealed = sealFileBytes(bytes, key);
    const response = await this.request("PUT", key, sealed, {
      "content-type": "application/octet-stream",
      "content-length": String(sealed.byteLength),
    });
    if (!response.ok) throw new Error(`S3 put failed with status ${response.status}.`);
    return key;
  }

  async get(key: string): Promise<Uint8Array | null> {
    if (!KEY_PATTERN.test(key)) return null;
    const response = await this.request("GET", key);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`S3 get failed with status ${response.status}.`);
    return openFileBytes(new Uint8Array(await response.arrayBuffer()), key);
  }

  async delete(key: string): Promise<void> {
    if (!KEY_PATTERN.test(key)) return;
    const response = await this.request("DELETE", key);
    if (response.status !== 204 && response.status !== 200 && response.status !== 404) {
      throw new Error(`S3 delete failed with status ${response.status}.`);
    }
  }

  async check(): Promise<void> {
    const key = await this.put(Buffer.from("ok"), ".bin");
    try {
      const roundTrip = await this.get(key);
      if (!roundTrip || Buffer.from(roundTrip).toString("utf8") !== "ok") {
        throw new Error("S3 health round trip failed.");
      }
    } finally {
      await this.delete(key);
    }
  }

  async listKeys(): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const query = new URLSearchParams({ "list-type": "2", "max-keys": "1000" });
      if (token) query.set("continuation-token", token);
      const response = await this.request("GET", "", undefined, undefined, query);
      if (!response.ok) throw new Error(`S3 list failed with status ${response.status}.`);
      const xml = await response.text();
      for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        const key = decodeXml(match[1] ?? "");
        if (KEY_PATTERN.test(key)) keys.push(key);
      }
      token = xml.includes("<IsTruncated>true</IsTruncated>")
        ? decodeXml(xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] ?? "")
        : undefined;
      if (!token) break;
    } while (token);
    return keys;
  }

  private async request(
    method: string,
    objectKey: string,
    body?: Uint8Array,
    extraHeaders: Record<string, string> = {},
    query?: URLSearchParams,
  ): Promise<Response> {
    const url = this.objectUrl(objectKey, query);
    const headers = await signedHeaders(method, url, this.config, body, extraHeaders);
    return this.fetchImpl(url, { method, headers, body: body ? Buffer.from(body) : undefined });
  }

  private objectUrl(objectKey: string, query?: URLSearchParams): URL {
    const endpoint = this.config.endpoint.replace(/\/$/, "");
    const pathStyle = this.config.forcePathStyle !== false;
    const base = pathStyle
      ? `${endpoint}/${this.config.bucket}`
      : endpoint.replace("://", `://${this.config.bucket}.`);
    const url = new URL(objectKey ? `${base}/${objectKey}` : `${base}/`);
    if (query) {
      for (const [key, value] of query) url.searchParams.set(key, value);
    }
    return url;
  }
}

function decodeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

async function signedHeaders(
  method: string,
  url: URL,
  config: S3StorageConfig,
  body: Uint8Array | undefined,
  extra: Record<string, string>,
): Promise<Record<string, string>> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body ?? "");
  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...extra,
  };
  const signedHeaderNames = Object.keys(headers).map((name) => name.toLowerCase()).sort();
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${headers[name]!.trim().replace(/\s+/g, " ")}`)
    .join("\n") + "\n";
  const signedHeadersList = signedHeaderNames.join(";");
  const canonicalQuery = [...url.searchParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const canonicalRequest = [
    method,
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersList,
    payloadHash,
  ].join("\n");
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, dateStamp), config.region), "s3"),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeadersList}, Signature=${signature}`;
  return headers;
}

export function s3ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): S3StorageConfig | null {
  const endpoint = env.S3_ENDPOINT?.trim();
  const bucket = env.S3_BUCKET?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region: env.S3_REGION?.trim() || "us-east-1",
    forcePathStyle: env.S3_FORCE_PATH_STYLE !== "false",
  };
}
