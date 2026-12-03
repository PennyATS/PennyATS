import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/** Operator-visible backup state. Counts and timestamps only: no paths, names, or candidate data. */
export type BackupStatus = {
  lastSuccessAt?: string;
  lastFailureAt?: string;
  /** Short stable code such as "dump_failed", never an exception message. */
  lastFailureCode?: string;
  lastVerifiedRestoreAt?: string;
  lastArchiveBytes?: number;
  lastDurationMs?: number;
};

const ISO = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** Reads the JSON status, or a legacy file holding one ISO timestamp (treated as last success). */
export function parseBackupStatus(raw: string): BackupStatus {
  const text = raw.trim();
  if (text.startsWith("{")) {
    const v = JSON.parse(text) as Record<string, unknown>;
    const out: BackupStatus = {};
    if (ISO(v.lastSuccessAt)) out.lastSuccessAt = v.lastSuccessAt;
    if (ISO(v.lastFailureAt)) out.lastFailureAt = v.lastFailureAt;
    if (typeof v.lastFailureCode === "string" && /^[a-z_]{1,40}$/.test(v.lastFailureCode)) out.lastFailureCode = v.lastFailureCode;
    if (ISO(v.lastVerifiedRestoreAt)) out.lastVerifiedRestoreAt = v.lastVerifiedRestoreAt;
    if (typeof v.lastArchiveBytes === "number" && v.lastArchiveBytes >= 0) out.lastArchiveBytes = v.lastArchiveBytes;
    if (typeof v.lastDurationMs === "number" && v.lastDurationMs >= 0) out.lastDurationMs = v.lastDurationMs;
    return out;
  }
  if (!ISO(text)) throw new Error("backup status invalid");
  return { lastSuccessAt: text };
}

export async function readBackupStatus(file: string): Promise<BackupStatus> {
  return parseBackupStatus(await readFile(file, "utf8"));
}

export async function updateBackupStatus(file: string, patch: BackupStatus): Promise<BackupStatus> {
  let current: BackupStatus = {};
  try { current = await readBackupStatus(file); } catch { /* first run or unreadable: start fresh */ }
  const next = { ...current, ...patch };
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  await rename(tmp, file);
  return next;
}
