/**
 * Assemble existing pg_dump, uploads archive, and an operator-encrypted
 * configuration artifact into one checksummed set. Does not create the dump,
 * encrypt backup storage, or restore a database.
 */
import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeBackupManifest, verifyBackupSet } from "../src/lib/backup-set";

function option(name: string): string {
  const index = process.argv.indexOf(name);
  const value = process.argv[index + 1];
  if (index < 0 || !value || value.startsWith("--")) {
    throw new Error(`Missing ${name}. Required: --db, --uploads, --sealed-config, --out.`);
  }
  return value;
}

const dbSource = path.resolve(option("--db"));
const uploadsSource = path.resolve(option("--uploads"));
const configSource = path.resolve(option("--sealed-config"));
const output = path.resolve(option("--out"));
if (!/\.(age|gpg|enc)$/i.test(configSource)) {
  throw new Error("The configuration artifact must have an .age, .gpg, or .enc extension.");
}
for (const source of [dbSource, uploadsSource, configSource]) {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0) {
    throw new Error("Each backup input must be a nonempty regular file.");
  }
}
try {
  await lstat(output);
  throw new Error("Output already exists; refusing to overwrite a backup set.");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const root = fileURLToPath(new URL("../../../", import.meta.url));
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };
const journal = JSON.parse(await readFile(path.join(root, "packages/db/migrations/meta/_journal.json"), "utf8")) as
  { entries: { tag: string }[] };
const schemaMigration = journal.entries.at(-1)?.tag;
if (!schemaMigration) throw new Error("Cannot identify the code's latest schema migration.");

const parent = path.dirname(output);
await mkdir(parent, { recursive: true });
const staging = path.join(parent, `.pennyats-backup-${randomUUID()}`);
await mkdir(staging);
try {
  await copyFile(dbSource, path.join(staging, "database.dump"));
  await copyFile(uploadsSource, path.join(staging, "uploads.tar.gz"));
  await copyFile(configSource, path.join(staging, "config.sealed"));
  const manifest = await makeBackupManifest(staging, {
    appRevision: process.env.PENNYATS_REVISION || `package:${packageJson.version}`,
    codeSchemaMigration: schemaMigration,
  });
  await writeFile(path.join(staging, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await verifyBackupSet(staging);
  await rename(staging, output);
  console.log("Backup set assembled and checksum-verified. Database restore remains unverified.");
} catch (error) {
  // The generated staging directory is a direct child of the chosen output parent.
  if (path.dirname(staging) === parent && path.basename(staging).startsWith(".pennyats-backup-")) {
    await rm(staging, { recursive: true, force: true });
  }
  throw error;
}
