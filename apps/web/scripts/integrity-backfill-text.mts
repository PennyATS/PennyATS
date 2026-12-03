/**
 * Build resume text fingerprints (#217) for candidates that have resume text but none stored yet,
 * so the text checks can find records added before this feature. New checks keep them current on
 * their own, so this is a one-off after upgrading. Safe to rerun: records already indexed are
 * skipped unless `--all` is passed. Runs no checks and creates no observations; with `--check` it
 * also runs an integrity check for each candidate it indexed.
 *
 *   pnpm integrity:backfill-text [--all] [--check]
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { backfillTextFingerprints } from "../src/lib/integrity/text-fingerprints";
import { runIntegrityCheck } from "../src/lib/integrity/run";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const all = process.argv.includes("--all");
const check = process.argv.includes("--check");

const started = performance.now();
const result = await backfillTextFingerprints({ all });
const indexedMs = performance.now() - started;
console.log(
  `Indexed resume text for ${result.candidates} candidate${result.candidates === 1 ? "" : "s"} (${result.fingerprints} fingerprints) in ${(indexedMs / 1000).toFixed(1)}s.`,
);

if (check && result.ids.length) {
  const checkStarted = performance.now();
  let failed = 0;
  for (const id of result.ids) {
    const run = await runIntegrityCheck(id, "manual", { actorId: null, refreshRelated: false });
    if (!run || run.status !== "completed") failed++;
  }
  const ms = performance.now() - checkStarted;
  console.log(
    `Checked ${result.ids.length} candidates in ${(ms / 1000).toFixed(1)}s (${(ms / result.ids.length).toFixed(0)}ms each)${failed ? `; ${failed} did not complete` : ""}.`,
  );
}
process.exit(0);
