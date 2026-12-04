/**
 * Talent pool rediscovery (#251, #259): who is suggested for a job, who is left out, and what a
 * viewer without scorecard access does not see. Builds its own jobs and candidates in the test
 * database and removes them afterward.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { applications, candidates, jobs, scorecards, settings, stages } from "@pennyats/db";
import { expect, test } from "./fixtures";
import { db, seededUsers } from "./api-helpers";
import { dismissCandidate, findRediscoveryCandidates, undismissCandidate } from "../../src/lib/rediscovery-query";

test.describe.configure({ mode: "serial" });

const tag = randomUUID().slice(0, 8);
const created = { jobs: [] as string[], candidates: [] as string[] };
const ids: Record<string, string> = {};
let targetJob: { id: string; title: string; description: string };
let priorJob = "";
let adminId = "";

// Unique wording so the seeded demo candidates never match this job.
const TOKEN = `rdskill${tag}`;
const FAR_PAST = new Date("2019-01-01T00:00:00Z");

const viewer = (permissions: string[]) =>
  ({ id: randomUUID(), email: "v@example.com", name: "Viewer", role: "custom_test", roleName: "Test", permissions, jobPermissions: {} }) as never;
const SEES_ALL = viewer(["jobs.view_all", "jobs.view_confidential", "scorecards.view_all"]);
const NO_SCORECARDS = viewer(["jobs.view_all"]);
const NO_JOBS = viewer([]);

async function candidate(key: string, resumeText: string, extra: Partial<typeof candidates.$inferInsert> = {}) {
  const [row] = await db
    .insert(candidates)
    .values({ fullName: `Rediscovery ${key}`, email: `rd-${tag}-${key}@example.com`, resumeText, ...extra })
    .returning({ id: candidates.id });
  created.candidates.push(row.id);
  ids[key] = row.id;
  return row.id;
}

async function apply(candidateId: string, jobId: string, values: Partial<typeof applications.$inferInsert> = {}) {
  const [row] = await db.insert(applications).values({ candidateId, jobId, ...values }).returning({ id: applications.id });
  return row.id;
}

async function suggestions(user: never, filters = {}) {
  return findRediscoveryCandidates({ user, job: targetJob, filters, limit: 50 });
}

test.beforeAll(async () => {
  adminId = (await seededUsers()).admin.id;
  const mkJob = async (title: string, description: string) => {
    const [row] = await db
      .insert(jobs)
      .values({ slug: `rd-${tag}-${title.toLowerCase().replace(/\W+/g, "-")}`, title, description, status: "open", createdBy: adminId })
      .returning({ id: jobs.id, title: jobs.title, description: jobs.description });
    created.jobs.push(row.id);
    return row;
  };
  const target = await mkJob(`Rd${tag} Wrangler`, `${TOKEN} daily work.`);
  targetJob = { id: target.id, title: target.title, description: target.description ?? "" };
  priorJob = (await mkJob("Infrastructure Engineer", "Run production infrastructure.")).id;
  const [applied, interview] = await db
    .insert(stages)
    .values([
      { jobId: priorJob, name: "Applied", position: 0 },
      { jobId: priorJob, name: "Technical interview", position: 1 },
    ])
    .returning({ id: stages.id });

  const skills = `${TOKEN} wrangler`;
  // The silver medalist: got to an interview, then the position was filled. Has a scorecard.
  const a = await candidate("silver", skills);
  const silverApp = await apply(a, priorJob, { status: "rejected", stageId: interview.id, rejectionReason: "Position filled" });
  await db.insert(scorecards).values({ applicationId: silverApp, authorId: adminId, stageName: "Technical interview", recommendation: "strong_yes" });
  // Earlier-stage rejection for a skills gap: shown, but not a silver medalist.
  await apply(await candidate("screened", skills), priorJob, { status: "rejected", stageId: applied.id, rejectionReason: "Technical skills gap" });
  // Left out for different reasons:
  await apply(await candidate("hired", skills), priorJob, { status: "rejected", stageId: applied.id });
  await apply(ids.hired, (await mkJob("Hired Elsewhere", "x")).id, { status: "hired" });
  await apply(await candidate("onjob", skills), priorJob, { stageId: applied.id });
  await apply(ids.onjob, targetJob.id);
  await apply(await candidate("dismissed", skills), priorJob, { stageId: applied.id });
  await apply(await candidate("old", skills), priorJob, { stageId: applied.id, appliedAt: FAR_PAST });
  await apply(await candidate("nomatch", "pastry chef and baker"), priorJob, { stageId: applied.id });
  await candidate("noprior", skills); // never applied anywhere
  await dismissCandidate(targetJob.id, ids.dismissed, adminId);
});

test.afterAll(async () => {
  await db.delete(candidates).where(inArray(candidates.id, created.candidates));
  await db.delete(jobs).where(inArray(jobs.id, created.jobs));
});

test("suggests past applicants who match, and leaves out the people it should", async () => {
  const found = (await suggestions(SEES_ALL)).map((r) => r.candidateId);
  expect(found).toContain(ids.silver);
  expect(found).toContain(ids.screened);
  for (const left of ["hired", "onjob", "dismissed", "old", "nomatch", "noprior"]) {
    expect(found, left).not.toContain(ids[left]);
  }
});

test("marks silver medalists and can filter to them", async () => {
  const all = await suggestions(SEES_ALL);
  expect(all.find((r) => r.candidateId === ids.silver)?.silverMedalist).toBe(true);
  expect(all.find((r) => r.candidateId === ids.screened)?.silverMedalist).toBe(false);
  const silver = await suggestions(SEES_ALL, { silverMedalistsOnly: true });
  expect(silver.map((r) => r.candidateId)).toEqual([ids.silver]);
});

test("filters by prior job, stage reached, and look-back window", async () => {
  expect((await suggestions(SEES_ALL, { priorJobId: priorJob })).length).toBeGreaterThan(0);
  expect(await suggestions(SEES_ALL, { priorJobId: randomUUID() })).toEqual([]);
  const interview = await suggestions(SEES_ALL, { stage: "technical interview" });
  expect(interview.map((r) => r.candidateId)).toEqual([ids.silver]);
  // A very long window brings the old applicant back.
  const wide = await suggestions(SEES_ALL, { windowMonths: 120 });
  expect(wide.map((r) => r.candidateId)).toContain(ids.old);
});

test("reasons are plain, carry no score, and hide scorecards without scorecards.view_all", async () => {
  const withCards = (await suggestions(SEES_ALL)).find((r) => r.candidateId === ids.silver)!;
  const without = (await suggestions(NO_SCORECARDS)).find((r) => r.candidateId === ids.silver)!;
  expect(withCards.reasons.some((r) => r.kind === "scorecard")).toBe(true);
  expect(without.reasons.some((r) => r.kind === "scorecard")).toBe(false);
  for (const row of [withCards, without]) {
    expect(JSON.stringify(row)).not.toMatch(/score"|"rank"|\d+(\.\d+)?\s*%/i);
  }
});

test("a viewer who can see no jobs gets nothing", async () => {
  expect(await suggestions(NO_JOBS)).toEqual([]);
});

test("a job with no usable text gets nothing rather than everyone", async () => {
  expect(await findRediscoveryCandidates({ user: SEES_ALL, job: { id: targetJob.id, title: "", description: "" } })).toEqual([]);
});

test("dismissing is idempotent and can be undone", async () => {
  await dismissCandidate(targetJob.id, ids.silver, adminId);
  await dismissCandidate(targetJob.id, ids.silver, adminId);
  expect((await suggestions(SEES_ALL)).map((r) => r.candidateId)).not.toContain(ids.silver);
  await undismissCandidate(targetJob.id, ids.silver);
  await undismissCandidate(targetJob.id, ids.silver);
  expect((await suggestions(SEES_ALL)).map((r) => r.candidateId)).toContain(ids.silver);
});

test("when the workspace requires consent, only candidates who gave it appear", async () => {
  await db.update(candidates).set({ consentedAt: new Date() }).where(eq(candidates.id, ids.screened));
  const [before] = await db.select().from(settings).where(eq(settings.key, "privacy"));
  await db.insert(settings).values({ key: "privacy", value: { requireConsent: true } }).onConflictDoUpdate({ target: settings.key, set: { value: { requireConsent: true } } });
  try {
    expect((await suggestions(SEES_ALL)).map((r) => r.candidateId)).toEqual([ids.screened]);
  } finally {
    if (before) await db.update(settings).set({ value: before.value }).where(eq(settings.key, "privacy"));
    else await db.delete(settings).where(eq(settings.key, "privacy"));
  }
});
