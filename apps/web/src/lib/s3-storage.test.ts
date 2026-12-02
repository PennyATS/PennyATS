import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { isEncryptedFile } from "./file-encryption";
import { S3CompatibleStorage } from "./s3-storage";

const AUTH = "test-only-random-auth-secret-at-least-32-characters";

async function withMockS3(run: (baseUrl: string, store: Map<string, Buffer>) => Promise<void>) {
  const store = new Map<string, Buffer>();
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const objectKey = decodeURIComponent(url.pathname.replace(/^\/test-bucket\/?/, ""));
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      store.set(objectKey, Buffer.concat(chunks));
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      const keys = [...store.keys()].map((key) => `<Key>${key}</Key>`).join("");
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${keys}</ListBucketResult>`);
      return;
    }
    if (req.method === "GET") {
      const body = store.get(objectKey);
      if (!body) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(body);
      return;
    }
    if (req.method === "DELETE") {
      store.delete(objectKey);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock S3 failed to bind");
  const before = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = AUTH;
  try {
    await run(`http://127.0.0.1:${address.port}`, store);
  } finally {
    if (before === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = before;
    server.close();
    await once(server, "close");
  }
}

test("S3-compatible storage seals objects and round-trips plaintext", async () => {
  await withMockS3(async (endpoint, store) => {
    const storage = new S3CompatibleStorage({
      endpoint,
      region: "us-east-1",
      bucket: "test-bucket",
      accessKeyId: "test",
      secretAccessKey: "test",
      forcePathStyle: true,
    });
    const plaintext = Buffer.from("%PDF-1.7\ns3 resume\n%%EOF");
    const key = await storage.put(plaintext, ".pdf");
    assert.match(key, /^[0-9a-f-]{36}\.pdf$/);
    const onDisk = [...store.values()][0]!;
    assert.equal(isEncryptedFile(onDisk), true);
    assert.equal(onDisk.includes(plaintext), false);
    assert.deepEqual(Buffer.from(await storage.get(key) ?? []), plaintext);
    assert.deepEqual(await storage.listKeys(), [key]);
    await storage.delete(key);
    assert.equal(await storage.get(key), null);
    await storage.check();
  });
});
