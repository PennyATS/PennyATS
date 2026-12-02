import assert from "node:assert/strict";
import { test } from "node:test";
import { runRules } from "./engine";
import { DEFAULT_RULES } from "./rules";
import { fakeLookup, type FakeRow } from "./test-support";
import { paramOf } from "./finding";
import { SUBMISSION_RATE } from "./submission-rules";
import type { Finding, IntegritySubject } from "./types";

// All data here is synthetic.
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

const ana: IntegritySubject = {
  candidateId: "c-ana",
  fullName: "Ana Ortega",
  email: "ana.ortega@gmail.com",
  phone: "(555) 010-0142",
  profileUrl: "https://www.linkedin.com/in/ana-ortega/",
  documentHashes: [SHA_A],
};

const ids = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);

test("every shipped rule documents what it can and cannot establish, without accusing anyone", () => {
  assert.ok(DEFAULT_RULES.length >= 6);
  const seen = new Set<string>();
  for (const { meta } of DEFAULT_RULES) {
    assert.ok(!seen.has(meta.id), `duplicate rule id ${meta.id}`);
    seen.add(meta.id);
    assert.ok(meta.canEstablish.length > 20, meta.id);
    assert.ok(meta.cannotEstablish.length > 20, meta.id);
    assert.ok(["info", "needs_review"].includes(meta.defaultSeverity), meta.id);
    assert.doesNotMatch(`${meta.title} ${meta.canEstablish}`, /fraud|fake|liar|lied|cheat|scam/i, meta.id);
  }
});

// ---- document.identical and document.identical_other_identity ----

test("the same file on a record with the same name is info, not an identity concern", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-ana-old", fullName: "ana ortega", documentHashes: [SHA_A] }];
  const { findings, errors } = await runRules(ana, fakeLookup(rows));
  assert.equal(errors.length, 0);
  const same = ids(findings, "document.identical");
  assert.equal(same.length, 1);
  assert.equal(same[0]!.severity, "info");
  assert.deepEqual(same[0]!.evidence[0]!.relatedCandidateIds, ["c-ana-old"]);
  assert.equal(ids(findings, "document.identical_other_identity").length, 0);
});

test("name order and accents do not hide a same-name match", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-1", fullName: "Ortega, Ana", documentHashes: [SHA_A] }];
  const { findings } = await runRules({ ...ana, fullName: "Aña Ortega" }, fakeLookup(rows));
  assert.equal(ids(findings, "document.identical").length, 1);
});

test("the same file under a different name asks for review, and states it cannot show intent", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-other", fullName: "Marcus Bell", documentHashes: [SHA_A] }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  const other = ids(findings, "document.identical_other_identity");
  assert.equal(other.length, 1);
  assert.equal(other[0]!.severity, "needs_review");
  assert.equal(ids(findings, "document.identical").length, 0);
  assert.doesNotMatch(other[0]!.explanation, /fraud|fake|lie|liar|cheat/i);
  const rule = DEFAULT_RULES.find((r) => r.meta.id === "document.identical_other_identity")!;
  assert.match(rule.meta.cannotEstablish, /intent/i);
});

test("false-positive fixture: two resumes from a common template have different bytes and never match", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-template", fullName: "Ana Ortega", documentHashes: [SHA_B] }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  assert.equal(ids(findings, "document.identical").length, 0);
  assert.equal(ids(findings, "document.identical_other_identity").length, 0);
});

test("false-positive fixture: reapplying with the same file on the same record is not a finding", async () => {
  // The lookup excludes the subject, and the subject's own hash appearing twice is deduplicated.
  const { findings } = await runRules({ ...ana, documentHashes: [SHA_A, SHA_A] }, fakeLookup([]));
  assert.equal(ids(findings, "document.identical").length, 0);
});

test("a candidate with no stored file produces no document findings", async () => {
  const { findings } = await runRules({ ...ana, documentHashes: undefined }, fakeLookup([{ candidateId: "c-x", fullName: "Ana Ortega", documentHashes: [SHA_A] }]));
  assert.equal(ids(findings, "document.identical").length, 0);
});

test("document evidence stores a short hash, never the full file digest", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-other", fullName: "Marcus Bell", documentHashes: [SHA_A] }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  const json = JSON.stringify(findings);
  assert.ok(!json.includes(SHA_A));
});

// ---- candidate.possible_duplicate ----

test("same name and the same phone is a possible duplicate that asks for review", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-dup", fullName: "Ortega Ana", phone: "555-010-0142", email: "ana@example.org" }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  const dup = ids(findings, "candidate.possible_duplicate");
  assert.equal(dup.length, 1);
  assert.equal(dup[0]!.severity, "needs_review");
  assert.equal(dup[0]!.evidence[0]!.field, "name+contact");
  assert.match(dup[0]!.explanation, /phone number/);
});

test("same name and the same profile link is a possible duplicate", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-dup", fullName: "Ana Ortega", profileUrl: "linkedin.com/in/ana-ortega" }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  assert.equal(ids(findings, "candidate.possible_duplicate").length, 1);
});

test("false-positive fixture: a household that shares a phone but has a different first name is not a duplicate", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-sibling", fullName: "Luis Ortega", phone: "555-010-0142" }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  assert.equal(ids(findings, "candidate.possible_duplicate").length, 0);
  // The shared number itself is still visible, as info.
  assert.equal(ids(findings, "phone.shared")[0]!.severity, "info");
});

test("false-positive fixture: the same name with no shared contact detail is not a duplicate", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-namesake", fullName: "Ana Ortega", phone: "555-010-9999", email: "someone@else.test" }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  assert.equal(ids(findings, "candidate.possible_duplicate").length, 0);
});

test("a single-word name never counts as a name match", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-1", fullName: "Ana", phone: "555-010-0142" }];
  const { findings } = await runRules({ ...ana, fullName: "Ana" }, fakeLookup(rows));
  assert.equal(ids(findings, "candidate.possible_duplicate").length, 0);
});

test("a Gmail dot or plus alias is info only, as a weak signal", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-alias", fullName: "Someone Else", email: "anaortega+jobs@gmail.com" }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  const dup = ids(findings, "candidate.possible_duplicate");
  assert.equal(dup.length, 1);
  assert.equal(dup[0]!.severity, "info");
  assert.equal(dup[0]!.evidence[0]!.field, "email_alias");
});

test("different email domains that look alike are not aliases", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-1", fullName: "Someone Else", email: "ana.ortega@example.com" }];
  const { findings } = await runRules(ana, fakeLookup(rows));
  assert.equal(ids(findings, "candidate.possible_duplicate").length, 0);
});

test("a duplicate with both signals and an alias is two separate observations", async () => {
  const rows: FakeRow[] = [
    { candidateId: "c-dup", fullName: "Ana Ortega", phone: "555-010-0142", email: "anaortega@gmail.com" },
  ];
  const { findings } = await runRules(ana, fakeLookup(rows));
  assert.equal(ids(findings, "candidate.possible_duplicate").length, 2);
});

// ---- submission.rate ----

test("under the limit, a person applying to several roles is not a finding", async () => {
  const { findings } = await runRules(ana, fakeLookup([], { byCandidate: 8, byNetwork: 20 }));
  assert.equal(ids(findings, "submission.rate").length, 0);
});

test("over the per-email limit is info and states the counts without accusing anyone", async () => {
  const { findings } = await runRules(ana, fakeLookup([], { byCandidate: 9, byNetwork: 1 }));
  const rate = ids(findings, "submission.rate");
  assert.equal(rate.length, 1);
  assert.equal(rate[0]!.severity, "info");
  assert.equal(rate[0]!.evidence[0]!.field, "submissions.email");
  assert.deepEqual(rate[0]!.evidence[0]!.relatedCandidateIds, []);
  assert.match(rate[0]!.explanation, /9 applications in 24 hours/);
  assert.doesNotMatch(rate[0]!.explanation, /bot|spam|fraud|fake/i);
});

test("a busy shared network is a separate observation that identifies no one", async () => {
  const { findings } = await runRules(ana, fakeLookup([], { byCandidate: 1, byNetwork: 21 }));
  const rate = ids(findings, "submission.rate");
  assert.equal(rate.length, 1);
  assert.equal(rate[0]!.evidence[0]!.field, "submissions.network");
});

test("thresholds are configurable and clamped to a safe range", async () => {
  const counts = { byCandidate: 3, byNetwork: 0 };
  const tight = await runRules(ana, fakeLookup([], counts), { "submission.rate": { params: { perEmailMax: 2 } } });
  assert.equal(ids(tight.findings, "submission.rate").length, 1);
  assert.equal(paramOf(SUBMISSION_RATE, { params: { perEmailMax: -5 } }, "perEmailMax"), 1);
  assert.equal(paramOf(SUBMISSION_RATE, { params: { windowHours: 99999 } }, "windowHours"), 168);
  assert.equal(paramOf(SUBMISSION_RATE, { params: { windowHours: Number.NaN } }, "windowHours"), 24);
  assert.equal(paramOf(SUBMISSION_RATE, undefined, "perNetworkMax"), 20);
});

test("a rate finding keeps one key as the count grows, so it stays one finding", async () => {
  const a = await runRules(ana, fakeLookup([], { byCandidate: 9, byNetwork: 0 }));
  const b = await runRules(ana, fakeLookup([], { byCandidate: 40, byNetwork: 0 }));
  assert.equal(ids(a.findings, "submission.rate")[0]!.key, ids(b.findings, "submission.rate")[0]!.key);
});

// ---- engine behaviour across the new rules ----

test("a full run is idempotent and capped by organization severity ceilings", async () => {
  const rows: FakeRow[] = [{ candidateId: "c-other", fullName: "Marcus Bell", documentHashes: [SHA_A], phone: "555-010-0142" }];
  const first = await runRules(ana, fakeLookup(rows));
  const second = await runRules(ana, fakeLookup(rows));
  assert.deepEqual(first.findings.map((f) => f.key), second.findings.map((f) => f.key));
  const capped = await runRules(ana, fakeLookup(rows), { "document.identical_other_identity": { severityCeiling: "info" } });
  assert.ok(capped.findings.every((f) => f.severity === "info"));
});
