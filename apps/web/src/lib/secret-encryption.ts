import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Versioned AES-256-GCM for recoverable integration secrets (webhooks, calendar
 * OAuth refresh tokens, scheduling mail). Legacy three-part envelopes written
 * before key IDs remain readable via purpose-specific AUTH_SECRET derivation.
 */
const VERSION = "pas1";
const FALLBACK_KEY_ID = "auth1";
const KEY_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type SecretPurpose =
  | "webhook.signing"
  | "google.refresh_token"
  | "scheduling.email_body";

const LEGACY_DOMAIN: Record<SecretPurpose, string> = {
  "webhook.signing": "pennyats-webhook-secret-v1\0",
  "google.refresh_token": "pennyats-google-calendar-v1\0",
  "scheduling.email_body": "pennyats-scheduling-email-v1\0",
};

export type SecretContext = {
  purpose: SecretPurpose;
  /** Extra binding (for example Google connection user id). */
  subject?: string;
};

function keyring(env: NodeJS.ProcessEnv = process.env) {
  const keys = new Map<string, Buffer>();
  if (env.AUTH_SECRET) {
    if (env.AUTH_SECRET.length < 16) {
      throw new Error("AUTH_SECRET must be at least 16 characters for secret encryption.");
    }
    keys.set(
      FALLBACK_KEY_ID,
      createHash("sha256")
        .update("pennyats-secret-encryption-v1\0")
        .update(env.AUTH_SECRET)
        .digest(),
    );
  }

  for (const entry of (env.PENNYATS_SECRET_KEYS ?? "").split(",").filter(Boolean)) {
    const separator = entry.indexOf("=");
    const id = entry.slice(0, separator);
    const encoded = entry.slice(separator + 1);
    if (
      separator < 1 ||
      !KEY_ID.test(id) ||
      id === FALLBACK_KEY_ID ||
      !BASE64URL.test(encoded) ||
      keys.has(id)
    ) {
      throw new Error("Invalid PENNYATS_SECRET_KEYS configuration.");
    }
    const key = Buffer.from(encoded, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== encoded) {
      throw new Error("PENNYATS_SECRET_KEYS entries must contain 32-byte base64url keys.");
    }
    keys.set(id, key);
  }

  const activeId = env.PENNYATS_SECRET_ACTIVE_KEY || FALLBACK_KEY_ID;
  if (!keys.has(activeId)) throw new Error("Active secret encryption key is unavailable.");
  return { keys, activeId };
}

function aad(context: SecretContext): Buffer {
  return Buffer.from(
    `pennyats-secret-encryption-v1\0${context.purpose}\0${context.subject ?? ""}`,
    "utf8",
  );
}

function legacyKey(purpose: SecretPurpose, env: NodeJS.ProcessEnv): Buffer {
  if (!env.AUTH_SECRET) throw new Error("AUTH_SECRET is required to open legacy sealed secrets.");
  return createHash("sha256").update(LEGACY_DOMAIN[purpose]).update(env.AUTH_SECRET).digest();
}

function openLegacy(value: string, purpose: SecretPurpose, env: NodeJS.ProcessEnv): string {
  const parts = value.split(".");
  if (parts.length !== 3) throw new Error("Invalid sealed secret.");
  const [nonce, tag, data] = parts.map((part) => Buffer.from(part, "base64url"));
  if (!nonce || !tag || !data || nonce.length !== 12 || tag.length !== 16) {
    throw new Error("Invalid sealed secret.");
  }
  try {
    const cipher = createDecipheriv("aes-256-gcm", legacyKey(purpose, env), nonce);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8");
  } catch {
    throw new Error("Unable to decrypt sealed secret.");
  }
}

export function sealSecret(plaintext: string, context: SecretContext, env: NodeJS.ProcessEnv = process.env): string {
  const { keys, activeId } = keyring(env);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(activeId)!, nonce);
  cipher.setAAD(aad(context));
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    VERSION,
    activeId,
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    data.toString("base64url"),
  ].join(".");
}

export function openSecret(value: string, context: SecretContext, env: NodeJS.ProcessEnv = process.env): string {
  if (!value.startsWith(`${VERSION}.`)) return openLegacy(value, context.purpose, env);

  const [version, id, nonceText, tagText, dataText, extra] = value.split(".");
  if (
    version !== VERSION ||
    !id ||
    !nonceText ||
    !tagText ||
    !dataText ||
    extra !== undefined ||
    ![nonceText, tagText, dataText].every((part) => BASE64URL.test(part))
  ) {
    throw new Error("Invalid sealed secret.");
  }
  const nonce = Buffer.from(nonceText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  if (nonce.length !== 12 || tag.length !== 16) throw new Error("Invalid sealed secret.");
  const key = keyring(env).keys.get(id);
  if (!key) throw new Error("Secret encryption key is unavailable.");
  try {
    const cipher = createDecipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(context));
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(Buffer.from(dataText, "base64url")), cipher.final()]).toString("utf8");
  } catch {
    throw new Error("Unable to decrypt sealed secret.");
  }
}

export function secretNeedsRekey(value: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !value.startsWith(`${VERSION}.${keyring(env).activeId}.`);
}

export function rekeySecret(value: string, context: SecretContext, env: NodeJS.ProcessEnv = process.env): string {
  return secretNeedsRekey(value, env) ? sealSecret(openSecret(value, context, env), context, env) : value;
}
