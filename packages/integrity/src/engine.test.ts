import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runRules } from "./engine";
import { normalizePhone, normalizeProfileUrl } from "./normalize";
import { phoneShared, profileUrlShared } from "./rules";
import type { IntegrityLookup, IntegritySubject, RelatedCandidate, Rule } from "./types";

// All data here is synthetic.
interface Row extends RelatedCandidate {
  phone?: string | null;
  profileUrl?: string | null;
}

function lookupFor(rows: Row[]): IntegrityLookup {
  return {
    async findByPhoneKey(key, exclude) {
      return rows.filter((r) => r.candidateId !== exclude && normalizePhone(r.phone) === key);
    },
    async findByProfileUrlKey(key, exclude) {
      return rows.filter((r) => r.candidateId !== exclude && normalizeProfileUrl(r.profileUrl) === key);
    },
  };
}

const sam: IntegritySubject = {
  candidateId: "c-sam",
  fullName: "Sam Rivera",
  email: "sam@example.com",
  phone: "(555) 010-0199",
  profileUrl: "https://www.linkedin.com/in/sam-rivera/",
};

test("a shared phone is an info observation with evidence and no accusation", async () => {
  const rows: Row[] = [{ candidateId: "c-lee", fullName: "Lee Rivera", phone: "555.010.0199" }];
  const result = await runRules(sam, lookupFor(rows));
  assert.equal(result.errors.length, 0);
  const f = result.findings.find((x) => x.ruleId === "phone.shared")!;
  assert.ok(f);
  assert.equal(f.severity, "info");
  assert.deepEqual(f.evidence[0]!.relatedCandidateIds, ["c-lee"]);
  assert.equal(f.evidence[0]!.field, "phone");
  assert.doesNotMatch(f.explanation, /fraud|fake|lie|liar|suspicious/i);
});

test("household case: same surname and phone is still only info, never needs_review", async () => {
  const rows: Row[] = [{ candidateId: "c-parent", fullName: "Pat Rivera", phone: "5550100199" }];
  const result = await runRules(sam, lookupFor(rows));
  assert.ok(result.findings.every((f) => f.severity === "info"));
});

test("a shared profile link asks for review", async () => {
  const rows: Row[] = [{ candidateId: "c-sam2", fullName: "Samuel Rivera", profileUrl: "linkedin.com/in/SAM-RIVERA?utm=x" }];
  const result = await runRules(sam, lookupFor(rows));
  const f = result.findings.find((x) => x.ruleId === "profile_url.shared")!;
  assert.equal(f.severity, "needs_review");
});

test("no match, no finding; reapplying as the same candidate is not a finding", async () => {
  const none = await runRules(sam, lookupFor([{ candidateId: "c-x", fullName: "Alex Kim", phone: "555-010-0000", profileUrl: "linkedin.com/in/alex" }]));
  assert.equal(none.findings.length, 0);
  // The lookup returns the subject itself (for example a reapplication to another job).
  const self = await runRules(sam, {
    async findByPhoneKey() {
      return [{ candidateId: "c-sam", fullName: "Sam Rivera" }];
    },
    async findByProfileUrlKey() {
      return [{ candidateId: "c-sam", fullName: "Sam Rivera" }];
    },
  });
  assert.equal(self.findings.length, 0);
});

test("placeholder phone numbers never produce findings", async () => {
  const subject = { ...sam, phone: "000-000-0000", profileUrl: null };
  const rows: Row[] = [{ candidateId: "c-a", fullName: "A", phone: "0000000000" }];
  assert.equal((await runRules(subject, lookupFor(rows))).findings.length, 0);
});

test("running twice yields identical findings, so persistence can be idempotent", async () => {
  const rows: Row[] = [
    { candidateId: "c-lee", fullName: "Lee Rivera", phone: "5550100199" },
    { candidateId: "c-pat", fullName: "Pat Rivera", phone: "5550100199", profileUrl: "linkedin.com/in/sam-rivera" },
  ];
  const a = await runRules(sam, lookupFor(rows));
  const b = await runRules(sam, lookupFor([...rows].reverse()));
  assert.deepEqual(a.findings, b.findings);
  assert.equal(new Set(a.findings.map((f) => f.key)).size, a.findings.length);
});

test("a different related record gives a different key", async () => {
  const a = await runRules(sam, lookupFor([{ candidateId: "c-1", fullName: "One", phone: "5550100199" }]));
  const b = await runRules(sam, lookupFor([{ candidateId: "c-2", fullName: "Two", phone: "5550100199" }]));
  assert.notEqual(a.findings[0]!.key, b.findings[0]!.key);
});

test("organization config can disable a rule or cap its severity", async () => {
  const rows: Row[] = [{ candidateId: "c-sam2", fullName: "Samuel", profileUrl: "linkedin.com/in/sam-rivera", phone: "5550100199" }];
  const off = await runRules(sam, lookupFor(rows), { "phone.shared": { enabled: false } });
  assert.deepEqual(off.ranRuleIds, ["profile_url.shared"]);
  const capped = await runRules(sam, lookupFor(rows), { "profile_url.shared": { severityCeiling: "info" } });
  assert.ok(capped.findings.every((f) => f.severity === "info"));
});

test("a rule that throws is reported, not treated as clean, and other rules still run", async () => {
  const broken: Rule = { meta: { ...phoneShared.meta, id: "broken.rule" }, evaluate: async () => { throw new Error("secret detail sam@example.com"); } };
  const rows: Row[] = [{ candidateId: "c-sam2", fullName: "Samuel", profileUrl: "linkedin.com/in/sam-rivera" }];
  const result = await runRules(sam, lookupFor(rows), {}, [broken, profileUrlShared]);
  assert.deepEqual(result.errors, [{ ruleId: "broken.rule", code: "rule_failed" }]);
  assert.equal(result.findings.length, 1);
  assert.ok(!JSON.stringify(result).includes("secret detail"));
});

test("findings carry no score, probability, rank, or decision fields", async () => {
  const rows: Row[] = [{ candidateId: "c-lee", fullName: "Lee", phone: "5550100199" }];
  const [f] = (await runRules(sam, lookupFor(rows))).findings;
  const allowed = ["key", "ruleId", "ruleVersion", "severity", "subjectCandidateId", "title", "explanation", "evidence"];
  assert.deepEqual(Object.keys(f!).sort(), [...allowed].sort());
  assert.ok(["info", "needs_review"].includes(f!.severity));
});

test("every rule documents what it can and cannot establish", () => {
  for (const rule of [phoneShared, profileUrlShared]) {
    assert.ok(rule.meta.canEstablish.length > 20, rule.meta.id);
    assert.ok(rule.meta.cannotEstablish.length > 20, rule.meta.id);
  }
});

test("the package stays decoupled: no database, framework, AI, or pipeline imports", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const forbidden = /from\s+["'](?:@pennyats\/(?:db|ai|redact|mcp|schema)|next|react|drizzle-orm|postgres)(?:\/[^"']*)?["']|pipeline|candidate-email|sendStageEntryEmail|rejection/i;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const source = readFileSync(join(dir, file), "utf8");
    // Comments may mention these words; check code lines only.
    const code = source.split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*")).join("\n");
    assert.doesNotMatch(code, forbidden, file);
  }
});
