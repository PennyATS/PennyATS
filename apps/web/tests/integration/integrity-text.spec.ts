/**
 * Resume text checks (#217) against a live Postgres with the migration applied and the seed run.
 * All text is synthetic and random per run, so leftovers from other runs never match.
 */
import { randomInt, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { candidates, candidateTextFingerprints, createDb, integrityFindingEvidence, integrityFindings } from "@pennyats/db";
import { expect, test } from "@playwright/test";
import { runIntegrityCheck } from "../../src/lib/integrity";
import { backfillTextFingerprints } from "../../src/lib/integrity/text-fingerprints";
import { deleteCandidates, exportCandidate } from "../../src/lib/privacy";

test.describe.configure({ mode: "serial" });

const db = createDb(process.env.TEST_DATABASE_URL);
const created: string[] = [];

const VOCAB =
  "design build ship maintain service platform team customer data pipeline cloud migrate scale reduce latency improve reliability lead mentor review code test deploy monitor alert incident postgres kafka react typescript python billing search ranking mobile payments security audit compliance onboarding analytics dashboard forecast inventory logistics hiring roadmap budget vendor contract".split(
    " ",
  );
/** A random resume: lines of 12 words, plus a unique token so no other run's text matches. */
function resume(words = 180): string {
  const tag = `ref${randomUUID().replace(/-/g, "")}`;
  const out: string[] = [tag];
  for (let i = 0; i < words; i++) out.push(VOCAB[randomInt(VOCAB.length)] + (i % 12 === 11 ? "\n" : ""));
  return out.join(" ");
}

async function makeCandidate(name: string, resumeText: string | null) {
  const [c] = await db
    .insert(candidates)
    .values({ fullName: name, email: `integrity-text-${randomUUID()}@example.com`, resumeText })
    .returning({ id: candidates.id });
  created.push(c.id);
  return c.id;
}

const findingsFor = (id: string) => db.select().from(integrityFindings).where(eq(integrityFindings.candidateId, id));
/** Current observations only: when a related record is added, the earlier one becomes not_observed. */
const ruleFindings = async (id: string, rule: string) => (await findingsFor(id)).filter((f) => f.ruleId === rule && f.status !== "not_observed");
const printsFor = (id: string) => db.select().from(candidateTextFingerprints).where(eq(candidateTextFingerprints.candidateId, id));

test.afterAll(async () => {
  if (created.length) await db.delete(candidates).where(inArray(candidates.id, created));
});

test("a check stores hashes of the text, never the text, and replaces them when the text changes", async () => {
  const text = resume();
  const id = await makeCandidate(`Text Store ${randomUUID().slice(0, 6)}`, text);
  expect(await runIntegrityCheck(id, "manual")).toMatchObject({ status: "completed" });
  const prints = await printsFor(id);
  expect(prints.filter((p) => p.kind === "text")).toHaveLength(1);
  expect(prints.filter((p) => p.kind === "band")).toHaveLength(16);
  expect(prints.every((p) => /^[0-9a-f]{16}$/.test(p.value))).toBe(true);
  for (const word of text.split(/\s+/).slice(0, 5)) expect(JSON.stringify(prints)).not.toContain(word);

  await db.update(candidates).set({ resumeText: resume() }).where(eq(candidates.id, id));
  await runIntegrityCheck(id, "manual");
  const after = await printsFor(id);
  expect(after.find((p) => p.kind === "text")!.value).not.toBe(prints.find((p) => p.kind === "text")!.value);
  // Text removed: nothing is stored.
  await db.update(candidates).set({ resumeText: null }).where(eq(candidates.id, id));
  await runIntegrityCheck(id, "manual");
  expect(await printsFor(id)).toHaveLength(0);
});

test("the same text in another format under a different name needs review on both records; the same name is info", async () => {
  const text = resume();
  const n = randomUUID().slice(0, 6);
  const original = await makeCandidate(`Riley Original ${n}`, text);
  const other = await makeCandidate(`Jordan Other ${n}`, text.toUpperCase().replace(/\n/g, "\n• "));
  const again = await makeCandidate(`Riley Original ${n}`, text.replace(/ /g, "  "));
  await runIntegrityCheck(original, "manual");
  await runIntegrityCheck(other, "manual");
  await runIntegrityCheck(again, "manual");

  const onOther = await ruleFindings(other, "resume_text.identical");
  expect(onOther.map((f) => f.severity)).toEqual(["needs_review"]);
  const onOriginal = (await ruleFindings(original, "resume_text.identical")).map((f) => f.severity).sort();
  expect(onOriginal).toEqual(["info", "needs_review"]);
  // Identical text is not reported again as similar or as shared passages.
  for (const id of [original, other, again]) {
    expect(await ruleFindings(id, "resume_text.similar")).toHaveLength(0);
    expect(await ruleFindings(id, "resume_text.shared_passage")).toHaveLength(0);
  }
  const evidence = await db.select().from(integrityFindingEvidence).where(eq(integrityFindingEvidence.findingId, onOther[0].id));
  expect(evidence.map((e) => e.relatedCandidateId).sort()).toEqual([original, again].sort());
});

test("very similar text and a shared long passage under different names are only info", async () => {
  const n = randomUUID().slice(0, 6);
  const words = resume(240).split(" ");
  const edited = [...words];
  edited.splice(120, 2, "orchestration", "observability");
  const a = await makeCandidate(`Sam Similar ${n}`, words.join(" "));
  const b = await makeCandidate(`Alex Similar ${n}`, edited.join(" "));
  await runIntegrityCheck(a, "manual");
  await runIntegrityCheck(b, "manual");
  const similar = await ruleFindings(b, "resume_text.similar");
  expect(similar).toHaveLength(1);
  expect(similar[0].severity).toBe("info");
  expect(similar[0].explanation).toMatch(/About \d+%/);

  const passage = Array.from({ length: 30 }, () => VOCAB[randomInt(VOCAB.length)]).join(" ") + ` ${randomUUID().slice(0, 8)}`;
  const c = await makeCandidate(`Morgan Passage ${n}`, `${resume()}\n${passage}`);
  const d = await makeCandidate(`Taylor Passage ${n}`, `${resume()}\n${passage}`);
  await runIntegrityCheck(c, "manual");
  await runIntegrityCheck(d, "manual");
  const shared = await ruleFindings(d, "resume_text.shared_passage");
  expect(shared).toHaveLength(1);
  expect(shared[0].severity).toBe("info");
  expect(await ruleFindings(d, "resume_text.similar")).toHaveLength(0);
});

test("false positives: template resumes like the seed's and the same person reapplying are never observed", async () => {
  const n = randomUUID().slice(0, 6);
  const template = (i: number) =>
    [`Senior software engineer, ${5 + i} years of experience.`, `Currently at Company ${n}${i}.`, `Education: bachelors computer science.`, `Skills: python, react, postgres.`].join("\n");
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push(await makeCandidate(`Template Person ${n} ${i}`, template(i)));
  for (const id of ids) await runIntegrityCheck(id, "manual");
  for (const id of ids) expect((await findingsFor(id)).filter((f) => f.ruleId.startsWith("resume_text"))).toHaveLength(0);
  // Template text is too short to be indexed at all.
  expect(await printsFor(ids[0])).toHaveLength(0);

  const words = resume(200);
  const first = await makeCandidate(`Casey Return ${n}`, words);
  const later = await makeCandidate(`Casey Return ${n}`, `${words} recently promoted to staff engineer`);
  await runIntegrityCheck(first, "manual");
  await runIntegrityCheck(later, "manual");
  expect((await findingsFor(later)).filter((f) => f.ruleId.startsWith("resume_text"))).toHaveLength(0);
});

test("hostile text is checked quickly and stored as bounded hashes", async () => {
  const n = randomUUID().slice(0, 6);
  // Lone surrogates are left out: Postgres rejects them on insert, before any check could run.
  const unicode = [
    Array.from({ length: 200_000 }, (_, i) => String.fromCharCode(32 + (i % 0xd000))).join(""),
    "‮مرحبا بالعالم́ ".repeat(20_000),
  ];
  const [{ server_encoding: encoding }] = await db.execute<{ server_encoding: string }>(sql`show server_encoding`);
  const cases = [
    "word ".repeat(400_000),
    `${"x".repeat(30)} `.repeat(30_000),
    "!@#$%^&*()".repeat(50_000),
    // A database created with a non-UTF8 encoding cannot store these at all, so they only run on UTF8.
    ...(encoding === "UTF8" ? unicode : []),
  ];
  for (const [i, text] of cases.entries()) {
    const id = await makeCandidate(`Hostile ${n} ${i}`, text);
    const started = performance.now();
    expect(await runIntegrityCheck(id, "manual")).toMatchObject({ status: "completed" });
    expect(performance.now() - started).toBeLessThan(5_000);
    const prints = await printsFor(id);
    expect(prints.length).toBeLessThanOrEqual(1 + 16 + 200);
  }
});

test("backfill indexes records that have never been checked, skips indexed ones, and lets a check find them", async () => {
  const n = randomUUID().slice(0, 6);
  const text = resume();
  const old = await makeCandidate(`Backfill Old ${n}`, text);
  expect(await printsFor(old)).toHaveLength(0);
  const first = await backfillTextFingerprints();
  expect(first.ids).toContain(old);
  expect((await printsFor(old)).length).toBeGreaterThan(0);
  expect((await backfillTextFingerprints()).ids).not.toContain(old);

  const fresh = await makeCandidate(`Backfill New ${n}`, text);
  await runIntegrityCheck(fresh, "manual");
  expect((await ruleFindings(fresh, "resume_text.identical")).map((f) => f.severity)).toEqual(["needs_review"]);
});

test("text fingerprints are in the candidate's data export and go when the candidate is deleted", async () => {
  const id = await makeCandidate(`Text Export ${randomUUID().slice(0, 6)}`, resume());
  await runIntegrityCheck(id, "manual");
  const exported = (await exportCandidate(id)) as { integrity?: { resumeTextFingerprints?: { kind: string }[] } };
  expect(exported.integrity?.resumeTextFingerprints?.length).toBe((await printsFor(id)).length);
  await deleteCandidates([id], { actorId: null, reason: "integrity text test", action: "candidate_deleted" });
  expect(await printsFor(id)).toHaveLength(0);
});
