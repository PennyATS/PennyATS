/**
 * Delete candidates and audit log entries past their configured retention periods.
 * Safe to run on a schedule (e.g. daily cron): `pnpm privacy:purge`.
 * Does nothing when no retention period is set.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  deleteCandidates,
  expiredCandidateIds,
  getAuditSettings,
  getPrivacySettings,
  purgeExpiredAuditEntries,
} from "../src/lib/privacy";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const [{ retentionMonths }, { retentionMonths: auditRetentionMonths }] = await Promise.all([
  getPrivacySettings(),
  getAuditSettings(),
]);

if (!retentionMonths && !auditRetentionMonths) {
  console.log("No retention period set. Nothing to do.");
  process.exit(0);
}

if (retentionMonths) {
  const ids = await expiredCandidateIds(retentionMonths);
  const count = await deleteCandidates(ids, {
    actorId: null,
    reason: `Retention: no activity for ${retentionMonths} months`,
    action: "retention_purge",
  });
  console.log(`Deleted ${count} candidate${count === 1 ? "" : "s"} past the ${retentionMonths}-month retention period.`);
}

if (auditRetentionMonths) {
  const purged = await purgeExpiredAuditEntries(auditRetentionMonths, null);
  console.log(`Deleted ${purged} audit entr${purged === 1 ? "y" : "ies"} past the ${auditRetentionMonths}-month retention period.`);
}

process.exit(0);
