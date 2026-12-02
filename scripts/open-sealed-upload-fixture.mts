/**
 * Decrypt a sealed upload fixture and write plaintext for the restore drill comparison.
 * Usage: AUTH_SECRET=... tsx scripts/open-sealed-upload-fixture.mts <sealed-file> <object-key> <out-file>
 */
import { readFile, writeFile } from "node:fs/promises";
import { openFileBytes } from "../apps/web/src/lib/file-encryption";

const [, , sealedPath, objectKey, outPath] = process.argv;
if (!sealedPath || !objectKey || !outPath) {
  console.error("Usage: open-sealed-upload-fixture.mts <sealed-file> <object-key> <out-file>");
  process.exit(1);
}
if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 16) {
  console.error("AUTH_SECRET must be set (at least 16 characters).");
  process.exit(1);
}

const plaintext = openFileBytes(await readFile(sealedPath), objectKey);
await writeFile(outPath, plaintext);
