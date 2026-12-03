import assert from "node:assert/strict";
import { test } from "node:test";
import { runRules } from "./engine";
import {
  estimateSimilarity,
  MAX_TEXT_CHARS,
  minhashSignature,
  MIN_TEXT_WORDS,
  normalizeText,
  passageHashes,
  PASSAGE_MIN_WORDS,
  signatureBands,
  textFingerprints,
  textHash,
} from "./text";
import { resumeTextIdentical, resumeTextSharedPassage, resumeTextSimilar } from "./text-rules";
import { fakeLookup, type FakeRow } from "./test-support";
import type { IntegritySubject } from "./types";

/* All text here is synthetic. */

const VOCAB =
  "design build ship maintain service platform team customer data pipeline cloud migrate scale reduce latency improve reliability lead mentor review code test deploy monitor alert incident postgres kafka react typescript python billing search ranking mobile payments security audit compliance onboarding analytics dashboard forecast inventory logistics hiring roadmap budget vendor contract".split(
    " ",
  );

/** A deterministic pseudo-random resume of `n` words, different for each seed. */
function resume(seed: number, n = 160): string {
  let x = seed * 2654435761;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + i) >>> 0;
    out.push(VOCAB[x % VOCAB.length]);
    if (i % 12 === 11) out.push("\n");
  }
  return out.join(" ").replace(/ \n /g, "\n");
}

function subject(id: string, fullName: string, resumeText: string | null, extra: Partial<IntegritySubject> = {}): IntegritySubject {
  return { candidateId: id, fullName, email: null, phone: null, profileUrl: null, resumeText, ...extra };
}

const RULES = [resumeTextIdentical, resumeTextSimilar, resumeTextSharedPassage];
async function observe(s: IntegritySubject, rows: FakeRow[], config = {}) {
  const result = await runRules(s, fakeLookup(rows), config, RULES);
  assert.deepEqual(result.errors, []);
  return result.findings;
}

test("normalizing ignores case, accents, punctuation, spacing, and zero-width characters", () => {
  assert.equal(normalizeText("  Led the TEAM,\tbuilt   Café-ordering!  "), "led the team built cafe ordering");
  assert.equal(normalizeText("Zero​width space"), normalizeText("Zero width space"));
  assert.equal(normalizeText(null), "");
  assert.equal(textHash("a b c", MIN_TEXT_WORDS), null, "short text is never hashed");
});

test("the same words in another format hash the same; one changed word does not", () => {
  const text = resume(1);
  const reformatted = text.toUpperCase().replace(/\n/g, " • ").replace(/ /g, "   ");
  assert.equal(textHash(text, MIN_TEXT_WORDS), textHash(reformatted, MIN_TEXT_WORDS));
  assert.notEqual(textHash(text, MIN_TEXT_WORDS), textHash(text.replace(/\w+$/, "zzz"), MIN_TEXT_WORDS));
});

test("MinHash: identical text is 1, a small edit stays high, unrelated text is low, and it is deterministic", () => {
  const a = minhashSignature(resume(1), MIN_TEXT_WORDS)!;
  assert.deepEqual(minhashSignature(resume(1), MIN_TEXT_WORDS), a);
  assert.equal(estimateSimilarity(a, a), 1);
  const words = resume(1).split(/\s+/);
  words.splice(80, 3, "quantum", "gardening", "sailing");
  assert.ok(estimateSimilarity(a, minhashSignature(words.join(" "), MIN_TEXT_WORDS)!) > 0.8);
  assert.ok(estimateSimilarity(a, minhashSignature(resume(2), MIN_TEXT_WORDS)!) < 0.3);
  assert.equal(signatureBands(a).length, 16);
});

test("passages: only lines of at least 25 words, split on lines and bullets", () => {
  const long = Array.from({ length: PASSAGE_MIN_WORDS }, (_, i) => VOCAB[i]).join(" ");
  assert.equal(passageHashes(`Short line\n${long}\n${long.toUpperCase()}`, PASSAGE_MIN_WORDS).length, 1);
  assert.equal(passageHashes(`• ${long} • another short bullet`, PASSAGE_MIN_WORDS).length, 1);
  assert.deepEqual(passageHashes("Skills: python, react, postgres", PASSAGE_MIN_WORDS), []);
});

test("identical text under another name needs review; under the same name it is info", async () => {
  const text = resume(3);
  const rows: FakeRow[] = [
    { candidateId: "b", fullName: "Riley Park", resumeText: text.replace(/\n/g, "\n\n") },
    { candidateId: "c", fullName: "Avery Quinn", resumeText: text.toUpperCase() },
  ];
  const findings = await observe(subject("a", "Avery Quinn", text), rows);
  const identical = findings.filter((f) => f.ruleId === "resume_text.identical");
  assert.deepEqual(identical.map((f) => [f.severity, f.evidence[0].relatedCandidateIds]).sort(), [["info", ["c"]], ["needs_review", ["b"]]]);
  // Identical text is not also reported as similar or as shared passages.
  assert.equal(findings.filter((f) => f.ruleId !== "resume_text.identical").length, 0);
});

test("very similar text under another name is info, with the share in the explanation; under the same name it is nothing", async () => {
  const words = resume(4).split(/\s+/);
  const edited = [...words];
  edited.splice(100, 2, "orchestration", "observability");
  const rows: FakeRow[] = [
    { candidateId: "b", fullName: "Jordan Lee", resumeText: edited.join(" ") },
    { candidateId: "c", fullName: "Sam Ortiz", resumeText: edited.join(" ") },
  ];
  const findings = await observe(subject("a", "Sam Ortiz", words.join(" ")), rows);
  const similar = findings.filter((f) => f.ruleId === "resume_text.similar");
  assert.equal(similar.length, 1);
  assert.equal(similar[0].severity, "info");
  assert.deepEqual(similar[0].evidence[0].relatedCandidateIds, ["b"]);
  assert.match(similar[0].explanation, /About \d+%/);
  // The threshold is configurable; at 99% the edit falls under it.
  const strict = await observe(subject("a", "Sam Ortiz", words.join(" ")), rows, { "resume_text.similar": { params: { similarityPercent: 99 } } });
  assert.equal(strict.filter((f) => f.ruleId === "resume_text.similar").length, 0);
});

test("a shared long passage under another name is info; a shared short line or a common template is nothing", async () => {
  const passage = Array.from({ length: 30 }, (_, i) => VOCAB[(i * 7) % VOCAB.length]).join(" ");
  const findings = await observe(subject("a", "Morgan Diaz", `${resume(5)}\n${passage}`), [
    { candidateId: "b", fullName: "Taylor Kim", resumeText: `${resume(6)}\n${passage}` },
  ]);
  const shared = findings.filter((f) => f.ruleId === "resume_text.shared_passage");
  assert.equal(shared.length, 1);
  assert.equal(shared[0].severity, "info");
  assert.equal(findings.filter((f) => f.ruleId === "resume_text.similar").length, 0);
});

test("false positives: template resumes like the seed's, short text, and reapplication with edits are never observed", async () => {
  // The synthetic seed writes every resume from the same four-line template with different values.
  const template = (i: number) =>
    [
      `Senior software engineer ${i}, ${5 + (i % 10)} years of experience.`,
      `Currently at Company ${i}; previously at Company ${i + 1}.`,
      `Education: bachelors computer science.`,
      `Skills: python, react, postgres, kubernetes.`,
    ].join("\n");
  const rows: FakeRow[] = Array.from({ length: 50 }, (_, i) => ({ candidateId: `t${i}`, fullName: `Person ${i}`, resumeText: template(i) }));
  assert.deepEqual(await observe(subject("t-new", "New Person", template(999)), rows), []);
  // The same person reapplying with an updated resume.
  const words = resume(7).split(/\s+/);
  const updated = [...words, "recently", "promoted", "to", "staff", "engineer"].join(" ");
  assert.deepEqual(await observe(subject("a", "Casey Fox", updated), [{ candidateId: "b", fullName: "Casey Fox", resumeText: words.join(" ") }]), []);
  // No text at all.
  assert.deepEqual(await observe(subject("a", "Casey Fox", null), rows), []);
});

test("the same file is left to the document rules, not reported again as text", async () => {
  const text = resume(8);
  const findings = await observe(subject("a", "Drew Hall", text, { documentHashes: ["f".repeat(64)] }), [
    { candidateId: "b", fullName: "Blake Moss", resumeText: text, documentHashes: ["f".repeat(64)] },
  ]);
  assert.deepEqual(findings.filter((f) => f.ruleId.startsWith("resume_text")), []);
});

test("a host without text lookups observes nothing and does not error", async () => {
  const lookup = fakeLookup([{ candidateId: "b", fullName: "X", resumeText: resume(9) }]);
  delete lookup.findByTextHash;
  delete lookup.findByTextBands;
  delete lookup.findByPassageHashes;
  const result = await runRules(subject("a", "Y", resume(9)), lookup, {}, RULES);
  assert.deepEqual(result, { findings: [], errors: [], ranRuleIds: RULES.map((r) => r.meta.id) });
});

test("malformed and hostile text is handled quickly and safely", () => {
  const cases: [string, string][] = [
    ["huge", "word ".repeat(1_000_000)],
    ["binary", Array.from({ length: 300_000 }, (_, i) => String.fromCharCode(i % 65536)).join("")],
    ["null bytes", "\u0000".repeat(100_000)],
    ["only symbols", "!@#$%^&*()".repeat(50_000)],
    ["one repeated word", "lead ".repeat(5_000)],
    ["right to left and combining marks", "‮مرحبا بالعالم́ ".repeat(10_000)],
    ["no spaces", "a".repeat(MAX_TEXT_CHARS * 2)],
    ["many bullets", "• ".repeat(200_000)],
  ];
  for (const [name, text] of cases) {
    const started = performance.now();
    const fp = textFingerprints(text);
    const ms = performance.now() - started;
    assert.ok(ms < 2_000, `${name} took ${Math.round(ms)}ms`);
    assert.ok(fp.bands.length === 0 || fp.bands.length === 16, name);
    assert.ok(fp.passages.length <= 200, name);
    for (const h of [fp.text, ...fp.bands, ...fp.passages]) if (h) assert.match(h, /^[0-9a-f]{16}$/, name);
  }
});
