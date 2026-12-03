import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readIntegrityConfig } from "./config";

/*
 * Product rule (#214): integrity modules only observe. They never change an application's status,
 * stage, or rejection, never send candidate email, and never need an AI key. These tests read the
 * source of every module in this folder, so adding a forbidden import or write fails CI.
 */

const dir = fileURLToPath(new URL(".", import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

/** Source with line and block comments removed, so prose can say "rejection" without tripping a check. */
function code(file: string): string {
  const source = readFileSync(join(dir, file), "utf8");
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ""))
    .join("\n");
}

const FORBIDDEN_MODULES = [
  "../pipeline",
  "../candidate-email",
  "../interview-ops",
  "../webhooks",
  "../webhook-events",
  "../notifications",
  "../scheduling-delivery",
  "../smtp",
  "../email-verification",
  "../google-calendar",
  "../ai",
  "../ai-rules",
  "@pennyats/ai",
  "@pennyats/redact",
];

/** Only these tables may be written. Everything about applications, email, and the pipeline is read-only or absent. */
const WRITABLE_TABLES = new Set([
  "integrityCheckRuns",
  "integrityFindings",
  "integrityFindingEvidence",
  "integrityReviews",
  "candidateDocumentFingerprints",
  "integritySubmissionEvents",
  "candidateTextFingerprints",
  "auditLog",
  "settings",
]);

test("integrity modules import no pipeline, email, webhook, notification, or AI module", () => {
  assert.ok(files.length >= 8, "the integrity folder should have its modules");
  for (const file of files) {
    const imports = [...code(file).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(!FORBIDDEN_MODULES.includes(spec), `${file} imports ${spec}`);
      assert.ok(!spec.startsWith("next"), `${file} imports ${spec}: integrity code must not depend on Next.js`);
    }
  }
});

test("hiring.ts is imported only for read-only visibility helpers", () => {
  const allowed = new Set(["canSeeCandidate", "canSeeJob", "visibleJobIds"]);
  for (const file of files) {
    for (const match of code(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*["']\.\.\/hiring["']/g)) {
      for (const name of match[1].split(",").map((n) => n.trim()).filter(Boolean)) {
        assert.ok(allowed.has(name), `${file} imports ${name} from ../hiring`);
      }
    }
  }
});

test("integrity modules write only integrity tables, the audit log, and the settings row", () => {
  let writes = 0;
  for (const file of files) {
    // Only database chains count (`tx.insert(table)`, `db().delete(table)`), not Set or Map methods.
    for (const match of code(file).matchAll(/(?:\btx|\bdb\(\))\s*\.(insert|update|delete)\(\s*([A-Za-z_]+)/g)) {
      writes++;
      assert.ok(WRITABLE_TABLES.has(match[2]), `${file} writes ${match[2]}`);
    }
  }
  assert.ok(writes > 5, "the guard should actually see the writes it is guarding");
});

test("no integrity module touches status, stage, rejection, or sends email", () => {
  const forbidden = /rejection|rejectReason|setApplicationStatus|moveApplication|moveStage|stageChangedAt|sendStageEntryEmail|prepareTemplateEmail|sendMail|nodemailer|getAiFor|allowAiCall|"use server"|'use server'/;
  for (const file of files) assert.doesNotMatch(code(file), forbidden, file);
});

test("no integrity module reads or writes a score, probability, or ranking", () => {
  for (const file of files) assert.doesNotMatch(code(file), /\b(score|probability|likelihood|fraudulent|fake)\b/i, file);
});

test("rule settings keep only known rules and valid values", () => {
  assert.deepEqual(readIntegrityConfig(null), {});
  assert.deepEqual(readIntegrityConfig([]), {});
  assert.deepEqual(readIntegrityConfig({ "phone.shared": { enabled: false, severityCeiling: "info" }, "nope": { enabled: true } }), {
    "phone.shared": { enabled: false, severityCeiling: "info" },
  });
  assert.deepEqual(readIntegrityConfig({ "phone.shared": { enabled: "yes", severityCeiling: "critical" } }), {});
  assert.deepEqual(readIntegrityConfig({ "profile_url.shared": { severityCeiling: "needs_review" } }), { "profile_url.shared": { severityCeiling: "needs_review" } });
});
