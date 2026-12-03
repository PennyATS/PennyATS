/**
 * Decrypt a backup archive made by `pnpm backup:capture`, unpack it into a NEW empty directory, and verify its
 * checksums. Needs PENNYATS_BACKUP_KEY. Never touches a database; restore the dump yourself into a fresh,
 * isolated database (docs/backup-recovery.md).
 *   pnpm backup:open <pennyats-backup-....tar.enc> --out <new-directory>
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decryptBackupFile, parseBackupKey } from "../src/lib/backup-crypto";
import { verifyBackupSet } from "../src/lib/backup-set";

const root = fileURLToPath(new URL("../../../", import.meta.url));
if (existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const input = process.argv[2];
const outIndex = process.argv.indexOf("--out");
const out = outIndex > 0 ? process.argv[outIndex + 1] : undefined;
if (!input || !out) throw new Error("Usage: backup:open <archive.tar.enc> --out <new-directory>");
const target = path.resolve(out);
if (existsSync(target)) throw new Error("Output directory already exists; refusing to reuse it.");

const key = parseBackupKey(process.env.PENNYATS_BACKUP_KEY);
const work = await mkdtemp(path.join(tmpdir(), "pennyats-open-"));
try {
  const tarPath = path.join(work, "set.tar");
  await decryptBackupFile(path.resolve(input), tarPath, key);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await new Promise<void>((resolve, reject) => {
    const child = spawn("tar", ["-C", target, "--no-same-owner", "-xf", tarPath], { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("Could not unpack the archive."))));
  });
  const manifest = await verifyBackupSet(target);
  console.log(`Backup opened and verified: created ${manifest.createdAt}, revision ${manifest.appRevision}, migration ${manifest.codeSchemaMigration}.`);
  console.log(`Unpacked to ${target}. config.sealed is encrypted with the same key (decrypt it with backup-crypto when needed).`);
} catch (error) {
  await rm(target, { recursive: true, force: true });
  throw error;
} finally {
  await rm(work, { recursive: true, force: true });
}
