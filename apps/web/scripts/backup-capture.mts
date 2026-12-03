/**
 * Scheduled production capture: pg_dump + uploads archive + sealed config -> checksummed set -> one encrypted
 * archive -> off-host destination -> retention -> status file. Run it from cron or a systemd timer, e.g. daily.
 *
 * Required: DATABASE_URL, PENNYATS_BACKUP_KEY (32 random bytes, base64url; keep it OUTSIDE the database host and
 * back it up separately), PENNYATS_BACKUP_STATUS_FILE, and at least one destination:
 *   PENNYATS_BACKUP_DEST_DIR         a directory on another host or volume (NFS, rclone mount, synced folder)
 *   PENNYATS_BACKUP_UPLOAD_COMMAND   a command run with $PENNYATS_BACKUP_FILE set, e.g. `rclone copyto "$PENNYATS_BACKUP_FILE" remote:bucket/$(basename "$PENNYATS_BACKUP_FILE")`
 * Optional: PENNYATS_BACKUP_ALERT_WEBHOOK, PENNYATS_BACKUP_KEEP_DAILY/WEEKLY/MONTHLY, PENNYATS_BACKUP_CONFIG_VARS,
 * PENNYATS_PG_DUMP, STORAGE_DIR (local uploads).
 * It never restores anything and never writes to the production database.
 */
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { alertPayload, CaptureError, collectConfig, pgEnvFromUrl, type FailureCode } from "../src/lib/backup-capture";
import { encryptBackupFile, parseBackupKey } from "../src/lib/backup-crypto";
import { backupFileName, readRetention, selectBackupsToKeep } from "../src/lib/backup-retention";
import { makeBackupManifest, verifyBackupSet } from "../src/lib/backup-set";
import { updateBackupStatus } from "../src/lib/backup-status";
import { s3ConfigFromEnv } from "../src/lib/s3-storage";

const root = fileURLToPath(new URL("../../../", import.meta.url));
if (existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const env = process.env;

function run(command: string, args: string[], extraEnv: Record<string, string>, code: FailureCode, shell = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...env, ...extraEnv }, stdio: ["ignore", "inherit", "inherit"], shell });
    child.on("error", () => reject(new CaptureError(code, `${code}: could not start the command`)));
    child.on("exit", (status) => (status === 0 ? resolve() : reject(new CaptureError(code, `${code}: exit status ${status}`))));
  });
}

async function alert(code: FailureCode, at: Date) {
  const url = (env.PENNYATS_BACKUP_ALERT_WEBHOOK ?? "").trim();
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alertPayload(code, at)),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    console.error("Backup alert webhook could not be reached.");
  }
}

const started = Date.now();
const statusFile = (env.PENNYATS_BACKUP_STATUS_FILE ?? "").trim();
let staging: string | undefined;
try {
  if (!statusFile) throw new CaptureError("config_invalid", "Set PENNYATS_BACKUP_STATUS_FILE.");
  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) throw new CaptureError("config_invalid", "Set DATABASE_URL.");
  let key: Buffer;
  try { key = parseBackupKey(env.PENNYATS_BACKUP_KEY); } catch (e) { throw new CaptureError("config_invalid", (e as Error).message); }
  const destDir = (env.PENNYATS_BACKUP_DEST_DIR ?? "").trim();
  const uploadCommand = (env.PENNYATS_BACKUP_UPLOAD_COMMAND ?? "").trim();
  if (!destDir && !uploadCommand) {
    throw new CaptureError("config_invalid", "Set PENNYATS_BACKUP_DEST_DIR or PENNYATS_BACKUP_UPLOAD_COMMAND: a backup that stays on the database host is not a backup.");
  }
  if (s3ConfigFromEnv(env)) {
    throw new CaptureError("config_invalid", "Uploads are in S3-compatible storage. Back that bucket up with the provider's versioning or replication; this command archives local storage only.");
  }
  const storageDir = path.resolve(env.STORAGE_DIR ?? ".data/uploads");
  if (!existsSync(storageDir)) throw new CaptureError("config_invalid", "The uploads directory does not exist.");

  staging = await mkdtemp(path.join(tmpdir(), "pennyats-capture-"));
  const set = path.join(staging, "set");
  await import("node:fs/promises").then((fs) => fs.mkdir(set, { mode: 0o700 }));

  // Order matters: dump first, uploads second. Every file the dump references already existed when the dump
  // began, so it is in the archive unless someone permanently deleted it in between; the restore check reports that.
  await run(env.PENNYATS_PG_DUMP?.trim() || "pg_dump", ["-Fc", "--no-owner", "--no-acl", "-f", path.join(set, "database.dump")],
    pgEnvFromUrl(databaseUrl), "dump_failed");
  await run("tar", ["-C", storageDir, "-czf", path.join(set, "uploads.tar.gz"), "."], {}, "uploads_failed");

  const config = collectConfig(env);
  const configPlain = path.join(staging, "config.json");
  await writeFile(configPlain, config.json, { mode: 0o600 });
  try { await encryptBackupFile(configPlain, path.join(set, "config.sealed"), key); }
  catch { throw new CaptureError("encrypt_failed", "Could not seal the configuration."); }
  await unlink(configPlain);

  const journal = JSON.parse(await readFile(path.join(root, "packages/db/migrations/meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };
  const manifest = await makeBackupManifest(set, {
    appRevision: env.PENNYATS_REVISION || `package:${pkg.version}`,
    codeSchemaMigration: journal.entries.at(-1)?.tag ?? "unknown",
  });
  await writeFile(path.join(set, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  try { await verifyBackupSet(set); } catch { throw new CaptureError("set_invalid", "The backup set failed its own checksum verification."); }

  const tarPath = path.join(staging, "set.tar");
  await run("tar", ["-C", set, "-cf", tarPath, "manifest.json", "database.dump", "uploads.tar.gz", "config.sealed"], {}, "encrypt_failed");
  const name = backupFileName(new Date());
  const archive = path.join(staging, name);
  try { await encryptBackupFile(tarPath, archive, key); } catch { throw new CaptureError("encrypt_failed", "Could not encrypt the backup archive."); }
  await unlink(tarPath);
  const bytes = (await stat(archive)).size;

  if (destDir) {
    try {
      const tmp = path.join(destDir, `.${name}.partial`);
      await copyFile(archive, tmp);
      await rename(tmp, path.join(destDir, name)); // appears only when complete
    } catch { throw new CaptureError("destination_failed", "Could not write to the backup destination directory."); }
  }
  if (uploadCommand) {
    await run(uploadCommand, [], { PENNYATS_BACKUP_FILE: archive }, "upload_command_failed", true);
  }

  if (destDir) {
    try {
      const { remove } = selectBackupsToKeep(await readdir(destDir), readRetention(env));
      for (const old of remove) await unlink(path.join(destDir, old));
      if (remove.length) console.log(`Retention removed ${remove.length} older backup(s).`);
    } catch { throw new CaptureError("retention_failed", "Backup saved, but retention cleanup failed."); }
  }

  await updateBackupStatus(statusFile, { lastSuccessAt: new Date().toISOString(), lastArchiveBytes: bytes, lastDurationMs: Date.now() - started });
  console.log(`Backup complete: ${name} (${bytes} bytes, ${config.names.length} configuration value(s) sealed).`);
} catch (error) {
  const code: FailureCode = error instanceof CaptureError ? error.code : "unexpected";
  const at = new Date();
  console.error(`Backup failed: ${code}. ${error instanceof CaptureError ? error.message : "See the job logs for the host error."}`);
  if (statusFile) {
    try { await updateBackupStatus(statusFile, { lastFailureAt: at.toISOString(), lastFailureCode: code }); }
    catch { console.error("Could not update the status file."); }
  }
  if (code !== "config_invalid" || statusFile) await alert(code, at);
  process.exitCode = 1;
} finally {
  if (staging) await rm(staging, { recursive: true, force: true });
}
