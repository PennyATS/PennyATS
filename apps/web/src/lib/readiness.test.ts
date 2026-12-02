import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkReadiness,
  defaultBackupCheck,
  defaultJobsCheck,
  defaultScannerCheck,
} from "./readiness";

test("readiness reports component failure without exposing a thrown secret", async () => {
  const healthy = await checkReadiness({
    database: async () => 1,
    storage: async () => undefined,
    scanner: async () => undefined,
    backup: async () => undefined,
    jobs: async () => undefined,
  });
  assert.deepEqual(healthy, {
    ok: true,
    checks: { database: true, storage: true, scanner: true, backup: true, jobs: true },
  });

  const degraded = await checkReadiness({
    database: async () => { throw new Error("sensitive connection details"); },
    storage: async () => { throw new Error("private candidate path"); },
    scanner: async () => { throw new Error("clamscan /secret/path"); },
    backup: async () => { throw new Error("backup /var/lib/pennyats"); },
    jobs: async () => { throw new Error("webhook queue internals"); },
  });
  assert.deepEqual(degraded, {
    ok: false,
    checks: { database: false, storage: false, scanner: false, backup: false, jobs: false },
  });
  const payload = JSON.stringify(degraded);
  assert.equal(payload.includes("sensitive"), false);
  assert.equal(payload.includes("candidate"), false);
  assert.equal(payload.includes("clamscan"), false);
  assert.equal(payload.includes("pennyats"), false);
  assert.equal(payload.includes("webhook"), false);
});

test("optional scanner/backup/job checks pass when not configured", async () => {
  await defaultScannerCheck({ PENNYATS_MALWARE_SCANNER: "off" });
  await defaultScannerCheck({ PENNYATS_MALWARE_SCANNER: "builtin" });
  await defaultBackupCheck({});
  await defaultJobsCheck({});
});

test("backup and jobs freshness fail closed when age limits are set", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pennyats-ready-"));
  try {
    const status = path.join(dir, "status.txt");
    await writeFile(status, new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString());
    await assert.rejects(() => defaultBackupCheck({
      PENNYATS_BACKUP_MAX_AGE_HOURS: "24",
      PENNYATS_BACKUP_STATUS_FILE: status,
    }));
    await writeFile(status, new Date().toISOString());
    await defaultBackupCheck({
      PENNYATS_BACKUP_MAX_AGE_HOURS: "24",
      PENNYATS_BACKUP_STATUS_FILE: status,
    });
    await assert.rejects(() => defaultJobsCheck({
      PENNYATS_JOBS_MAX_AGE_HOURS: "1",
      PENNYATS_JOBS_STATUS_FILE: path.join(dir, "missing.txt"),
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
