import { access } from "node:fs/promises";
import { malwareScanMode, scanUnavailablePolicy } from "./malware-scan";

export type ReadinessChecks = {
  database: boolean;
  storage: boolean;
  scanner: boolean;
  backup: boolean;
  jobs: boolean;
};

export type Readiness = { ok: boolean; checks: ReadinessChecks };

const HOUR_MS = 60 * 60 * 1000;

/** Return only component availability, never errors, URLs, paths, or credentials. */
export async function checkReadiness(deps: {
  database: () => Promise<unknown>;
  storage: () => Promise<unknown>;
  scanner?: () => Promise<unknown>;
  backup?: () => Promise<unknown>;
  jobs?: () => Promise<unknown>;
}): Promise<Readiness> {
  const [database, storage, scanner, backup, jobs] = await Promise.allSettled([
    deps.database(),
    deps.storage(),
    (deps.scanner ?? defaultScannerCheck)(),
    (deps.backup ?? defaultBackupCheck)(),
    (deps.jobs ?? defaultJobsCheck)(),
  ]);
  const checks: ReadinessChecks = {
    database: database.status === "fulfilled",
    storage: storage.status === "fulfilled",
    scanner: scanner.status === "fulfilled",
    backup: backup.status === "fulfilled",
    jobs: jobs.status === "fulfilled",
  };
  return {
    ok: checks.database && checks.storage && checks.scanner && checks.backup && checks.jobs,
    checks,
  };
}

type EnvMap = Record<string, string | undefined>;

/** Scanner readiness: off/builtin are fine; command mode requires a resolvable binary. */
export async function defaultScannerCheck(env: EnvMap = process.env): Promise<void> {
  const mode = malwareScanMode(env);
  if (mode === "off" || mode === "builtin") return;
  const command = (env.PENNYATS_MALWARE_SCAN_COMMAND ?? "").trim().split(/\s+/)[0];
  if (!command) {
    if (scanUnavailablePolicy(env) === "fail-open") return;
    throw new Error("scanner command missing");
  }
  try {
    await access(command);
  } catch {
    // PATH binaries (e.g. clamscan) are still acceptable; try which-style lookup only for absolute fails.
    if (command.includes("/") || command.includes("\\")) {
      if (scanUnavailablePolicy(env) === "fail-open") return;
      throw new Error("scanner binary missing");
    }
  }
}

/**
 * Backup freshness. With PENNYATS_BACKUP_MAX_AGE_HOURS set, PENNYATS_BACKUP_STATUS_FILE must show a recent
 * success (JSON from `pnpm backup:capture`, or one ISO timestamp), and the latest attempt must not have failed.
 * With PENNYATS_BACKUP_VERIFY_MAX_AGE_HOURS also set, a restore verification must be that recent too.
 */
export async function defaultBackupCheck(env: EnvMap = process.env): Promise<void> {
  const maxAgeHours = Number(env.PENNYATS_BACKUP_MAX_AGE_HOURS ?? "");
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) return;
  const path = (env.PENNYATS_BACKUP_STATUS_FILE ?? "").trim();
  if (!path) throw new Error("backup status file unset");
  const { readBackupStatus } = await import("./backup-status");
  const status = await readBackupStatus(path);
  const success = Date.parse(status.lastSuccessAt ?? "");
  if (!Number.isFinite(success)) throw new Error("backup never succeeded");
  if (Date.now() - success > maxAgeHours * HOUR_MS) throw new Error("backup stale");
  const failure = Date.parse(status.lastFailureAt ?? "");
  if (Number.isFinite(failure) && failure > success) throw new Error("backup last run failed");
  const verifyHours = Number(env.PENNYATS_BACKUP_VERIFY_MAX_AGE_HOURS ?? "");
  if (Number.isFinite(verifyHours) && verifyHours > 0) {
    const verified = Date.parse(status.lastVerifiedRestoreAt ?? "");
    if (!Number.isFinite(verified)) throw new Error("backup restore never verified");
    if (Date.now() - verified > verifyHours * HOUR_MS) throw new Error("backup restore verification stale");
  }
}

/** Background job heartbeat: optional status file age vs PENNYATS_JOBS_MAX_AGE_HOURS. */
export async function defaultJobsCheck(env: EnvMap = process.env): Promise<void> {
  const maxAgeHours = Number(env.PENNYATS_JOBS_MAX_AGE_HOURS ?? "");
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) return;
  const path = (env.PENNYATS_JOBS_STATUS_FILE ?? "").trim();
  if (!path) throw new Error("jobs status file unset");
  const { readFile } = await import("node:fs/promises");
  const raw = (await readFile(path, "utf8")).trim();
  const stamp = Date.parse(raw);
  if (!Number.isFinite(stamp)) throw new Error("jobs status invalid");
  if (Date.now() - stamp > maxAgeHours * HOUR_MS) throw new Error("jobs stale");
}

/** Write an ISO timestamp operators can point readiness at. Never logs the path contents elsewhere. */
export async function touchStatusFile(filePath: string | undefined): Promise<void> {
  const target = filePath?.trim();
  if (!target) return;
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${new Date().toISOString()}\n`, "utf8");
}
