import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { isEncryptedFile, openFileBytes, rekeyFileBytes, sealFileBytes } from "./file-encryption";
import { storageForDir } from "./storage";

const AUTH = "test-only-random-auth-secret-at-least-32-characters";

function withEnv(env: Record<string, string | undefined>, run: () => void | Promise<void>) {
  const before = {
    AUTH_SECRET: process.env.AUTH_SECRET,
    PENNYATS_FILE_KEYS: process.env.PENNYATS_FILE_KEYS,
    PENNYATS_FILE_ACTIVE_KEY: process.env.PENNYATS_FILE_ACTIVE_KEY,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(() => run())
    .finally(() => {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test("uploaded file bytes are sealed and bound to the object key", async () => withEnv({
  AUTH_SECRET: AUTH,
  PENNYATS_FILE_KEYS: undefined,
  PENNYATS_FILE_ACTIVE_KEY: undefined,
}, () => {
  const objectKey = "11111111-1111-4111-8111-111111111111.pdf";
  const plaintext = Buffer.from("%PDF-1.7\nsynthetic resume\n%%EOF");
  const sealed = sealFileBytes(plaintext, objectKey);
  assert.equal(isEncryptedFile(sealed), true);
  assert.equal(Buffer.from(sealed).includes(plaintext), false);
  assert.deepEqual(openFileBytes(sealed, objectKey), plaintext);
  assert.throws(() => openFileBytes(sealed, "22222222-2222-4222-8222-222222222222.pdf"));
  assert.deepEqual(openFileBytes(plaintext, objectKey), plaintext);
}));

test("file key rotation rewrites ciphertext while preserving plaintext", async () => withEnv({
  AUTH_SECRET: AUTH,
}, () => {
  const objectKey = "33333333-3333-4333-8333-333333333333.pdf";
  const plaintext = Buffer.from("resume-bytes");
  const first = sealFileBytes(plaintext, objectKey);
  const key = randomBytes(32).toString("base64url");
  process.env.PENNYATS_FILE_KEYS = `file2026=${key}`;
  process.env.PENNYATS_FILE_ACTIVE_KEY = "file2026";
  const rotated = rekeyFileBytes(first, objectKey);
  assert.equal(isEncryptedFile(rotated), true);
  assert.notDeepEqual(rotated, first);
  assert.deepEqual(openFileBytes(rotated, objectKey), plaintext);
}));

test("storage put seals on disk and get returns plaintext", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pennyats-file-enc-"));
  try {
    await withEnv({
      AUTH_SECRET: AUTH,
      PENNYATS_FILE_KEYS: undefined,
      PENNYATS_FILE_ACTIVE_KEY: undefined,
    }, async () => {
      const store = storageForDir(dir);
      const plaintext = Buffer.from("%PDF-1.7\nhello\n%%EOF");
      const key = await store.put(plaintext, ".pdf");
      const onDisk = await readFile(path.join(dir, key));
      assert.equal(isEncryptedFile(onDisk), true);
      assert.equal(onDisk.includes(plaintext), false);
      assert.deepEqual(Buffer.from(await store.get(key) ?? []), plaintext);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
