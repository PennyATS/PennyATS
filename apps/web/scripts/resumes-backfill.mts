/**
 * Extract plain text locally for existing uploaded resumes (#315).
 *
 * Skips quarantined or failed-scan files (#180) and records already given a final parse status
 * unless `--all` is passed. Refreshes integrity text fingerprints when text is extracted; pass
 * `--check` to also run integrity checks for each candidate whose text was newly extracted.
 *
 *   pnpm resumes:backfill [--all] [--check] [--limit N]
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { backfillParsedResumes } from "../src/lib/resume-parsing";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const all = process.argv.includes("--all");
const check = process.argv.includes("--check");
const limitIdx = process.argv.indexOf("--limit");
let limit: number | undefined;
if (limitIdx >= 0) {
  const raw = process.argv[limitIdx + 1];
  const parsedLimit = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) {
    console.error("Invalid --limit value: expected a positive integer.");
    process.exit(1);
  }
  limit = parsedLimit;
}

const started = performance.now();
const result = await backfillParsedResumes({ all, check, limit });
const elapsedSec = ((performance.now() - started) / 1000).toFixed(1);

console.log(
  `Scanned ${result.scanned} upload${result.scanned === 1 ? "" : "s"} in ${elapsedSec}s: ` +
    `${result.parsed} parsed, ${result.unparsed} unparsed, ${result.failed} failed, ` +
    `${result.skipped} skipped (scan blocked), ${result.missing} missing from storage` +
    (result.errors > 0 ? `, ${result.errors} row error${result.errors === 1 ? "" : "s"}` : "") +
    ".",
);
process.exit(result.errors > 0 ? 1 : 0);
