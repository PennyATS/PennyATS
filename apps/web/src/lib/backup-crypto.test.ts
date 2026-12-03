import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { decryptBackupFile, encryptBackupFile, parseBackupKey } from "./backup-crypto";

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "pennyats-bk-"));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const key = randomBytes(32);

for (const size of [0, 1, 1024 * 1024 - 1, 1024 * 1024, 1024 * 1024 + 1, 3 * 1024 * 1024 + 17]) {
  test(`round trips ${size} bytes`, () => withDir(async (dir) => {
    const plain = randomBytes(size);
    await writeFile(path.join(dir, "in"), plain);
    await encryptBackupFile(path.join(dir, "in"), path.join(dir, "enc"), key);
    await decryptBackupFile(path.join(dir, "enc"), path.join(dir, "out"), key);
    assert.ok(plain.equals(await readFile(path.join(dir, "out"))));
  }));
}

test("wrong key, flipped byte, and truncation are rejected", () => withDir(async (dir) => {
  await writeFile(path.join(dir, "in"), randomBytes(2.5 * 1024 * 1024));
  await encryptBackupFile(path.join(dir, "in"), path.join(dir, "enc"), key);
  await assert.rejects(decryptBackupFile(path.join(dir, "enc"), path.join(dir, "o1"), randomBytes(32)), /authentication/);
  const enc = await readFile(path.join(dir, "enc"));
  const flipped = Buffer.from(enc);
  flipped[flipped.length - 40] ^= 1;
  await writeFile(path.join(dir, "flipped"), flipped);
  await assert.rejects(decryptBackupFile(path.join(dir, "flipped"), path.join(dir, "o2"), key), /authentication/);
  // Dropping the final chunk must fail even though earlier chunks are intact.
  const cut = enc.subarray(0, 15 + 1024 * 1024 + 16);
  await writeFile(path.join(dir, "cut"), cut);
  await assert.rejects(decryptBackupFile(path.join(dir, "cut"), path.join(dir, "o3"), key), /authentication|truncated/);
  await writeFile(path.join(dir, "junk"), Buffer.from("hello"));
  await assert.rejects(decryptBackupFile(path.join(dir, "junk"), path.join(dir, "o4"), key), /Not a PennyATS/);
}));

test("encryption never overwrites an existing file", () => withDir(async (dir) => {
  await writeFile(path.join(dir, "in"), "x");
  await writeFile(path.join(dir, "enc"), "keep");
  await assert.rejects(encryptBackupFile(path.join(dir, "in"), path.join(dir, "enc"), key));
  assert.equal(await readFile(path.join(dir, "enc"), "utf8"), "keep");
}));

test("key parsing", () => {
  assert.equal(parseBackupKey(randomBytes(32).toString("base64url")).length, 32);
  assert.throws(() => parseBackupKey(undefined));
  assert.throws(() => parseBackupKey("short"));
});
