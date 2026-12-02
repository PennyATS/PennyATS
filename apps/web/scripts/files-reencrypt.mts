/**
 * Re-encrypt uploaded files in STORAGE_DIR with the active file key.
 * Read-only by default; run with --apply after a backup during a write pause.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileNeedsRekey, openFileBytes, rekeyFileBytes } from "../src/lib/file-encryption";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
const apply = process.argv.includes("--apply");
const dir = path.resolve(process.env.STORAGE_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../.data/uploads"));
const KEY_PATTERN = /^[0-9a-f-]{36}\.[a-z]{2,5}$/;

let scanned = 0;
let changed = 0;

if (!existsSync(dir)) {
  console.log(`No upload directory at ${dir}. Nothing to re-encrypt.`);
  process.exit(0);
}

for (const name of await readdir(dir)) {
  if (!KEY_PATTERN.test(name)) continue;
  const filePath = path.join(dir, name);
  const stored = await readFile(filePath);
  openFileBytes(stored, name);
  scanned++;
  if (fileNeedsRekey(stored)) {
    changed++;
    if (apply) await writeFile(filePath, rekeyFileBytes(stored, name));
  }
}

console.log(`${apply ? "Re-encrypted" : "Would re-encrypt"} ${changed} of ${scanned} uploaded files.`);
if (!apply) console.log("Read-only check. Back up uploads, pause application writes, then pass --apply.");
