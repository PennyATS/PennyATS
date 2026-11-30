import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const BACKUP_PARTS = ["database.dump", "uploads.tar.gz", "config.sealed"] as const;
export type BackupPart = typeof BACKUP_PARTS[number];

export type BackupManifest = {
  format: "pennyats-backup-set-v1";
  createdAt: string;
  appRevision: string;
  codeSchemaMigration: string;
  files: Record<BackupPart, { bytes: number; sha256: string }>;
};

async function digestFile(file: string): Promise<{ bytes: number; sha256: string }> {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Backup component must be a regular file.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { bytes: info.size, sha256: hash.digest("hex") };
}

export async function makeBackupManifest(
  directory: string,
  metadata: Pick<BackupManifest, "appRevision" | "codeSchemaMigration">,
): Promise<BackupManifest> {
  const files = {} as BackupManifest["files"];
  for (const name of BACKUP_PARTS) files[name] = await digestFile(path.join(directory, name));
  return {
    format: "pennyats-backup-set-v1",
    createdAt: new Date().toISOString(),
    ...metadata,
    files,
  };
}

function isManifest(value: unknown): value is BackupManifest {
  if (!value || typeof value !== "object") return false;
  const manifest = value as Partial<BackupManifest>;
  if (manifest.format !== "pennyats-backup-set-v1" ||
    typeof manifest.createdAt !== "string" || !Number.isFinite(Date.parse(manifest.createdAt)) ||
    typeof manifest.appRevision !== "string" || !manifest.appRevision ||
    typeof manifest.codeSchemaMigration !== "string" || !manifest.codeSchemaMigration ||
    !manifest.files || typeof manifest.files !== "object") return false;
  const files = manifest.files as Record<string, unknown>;
  if (Object.keys(files).sort().join(",") !== [...BACKUP_PARTS].sort().join(",")) return false;
  return BACKUP_PARTS.every((name) => {
    const entry = files[name] as { bytes?: unknown; sha256?: unknown } | undefined;
    return entry && typeof entry.bytes === "number" && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 &&
      typeof entry.sha256 === "string" && /^[a-f0-9]{64}$/.test(entry.sha256);
  });
}

/** Verifies completeness and bytes without needing database credentials or candidate data. */
export async function verifyBackupSet(directory: string): Promise<BackupManifest> {
  const names = (await readdir(directory)).sort();
  if (names.join(",") !== [...BACKUP_PARTS, "manifest.json"].sort().join(",")) {
    throw new Error("Backup set has missing or unexpected files.");
  }
  const manifestInfo = await lstat(path.join(directory, "manifest.json"));
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) {
    throw new Error("Backup manifest must be a regular file.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")); }
  catch { throw new Error("Backup manifest cannot be read."); }
  if (!isManifest(parsed)) throw new Error("Backup manifest is invalid.");
  for (const name of BACKUP_PARTS) {
    const actual = await digestFile(path.join(directory, name));
    const expected = parsed.files[name];
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      throw new Error(`Backup component ${name} failed integrity verification.`);
    }
  }
  return parsed;
}
