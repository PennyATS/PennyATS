/**
 * Write one sealed upload object for the synthetic backup restore drill.
 * Usage: AUTH_SECRET=... tsx scripts/write-sealed-upload-fixture.mts <dir> <object-key> <plaintext>
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { sealFileBytes } from "../apps/web/src/lib/file-encryption";

const [, , dir, objectKey, plaintext = "synthetic sealed resume for restore drill\n"] = process.argv;
if (!dir || !objectKey) {
  console.error("Usage: write-sealed-upload-fixture.mts <dir> <object-key> [plaintext]");
  process.exit(1);
}
if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 16) {
  console.error("AUTH_SECRET must be set (at least 16 characters).");
  process.exit(1);
}

await mkdir(dir, { recursive: true });
await writeFile(path.join(dir, objectKey), sealFileBytes(Buffer.from(plaintext), objectKey));
console.log(`Wrote sealed fixture ${objectKey}`);
