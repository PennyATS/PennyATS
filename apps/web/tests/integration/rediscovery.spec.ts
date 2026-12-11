/**
 * Talent pool rediscovery (#251, #259): who is suggested for a job, who is left out, and what a
 * viewer without scorecard access does not see. Builds its own jobs and candidates in the test
 * database and removes them afterward.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { applicationNotes, applications, candidateEeoResponses, candidates, jobs, notes, scorecards, stages } from "@pennyats/db";
import { expect, test } from "./fixtures";
import { db, seededUsers } from "./api-helpers";
import type { SessionUser } from "../../src/lib/auth";
import { withActor } from "../../src/lib/db-context";
import { permissionsForRole } from "../../src/lib/permissions";
import { buildRediscoveryPoolQuery, dismissCandidate, findRediscoveryCandidates, undismissCandidate } from "../../src/lib/rediscovery-query";
import { jobTerms, toWebSearchQuery } from "../../src/lib/rediscovery";

test.describe.configure({ mode: "serial" });

const tag = randomUUID().slice(0, 8);
const created = { jobs: [] as string[], candidates: [] as string[] };
const ids: Record<string, string> = {};
let targetJob: { id: string; title: string; description: string };
let priorJob = "";
let admin: SessionUser;

// Unique wording so the seeded demo candidates never match this job.
const TOKEN = `rdskill${tag}`;
const FAR_PAST = new Date("2019-01-01T00:00:00Z");

const viewPermissions = ["jobs.view_all", "candidates.view", "applications.view"] as const;
function viewer(permissions: SessionUser["permissions"]): SessionUser {
  return { ...admin, role: "custom_test", permissions };
}

async function candidate(key: string, resumeText: string, extra: Partial<typeof candidates.$inferInsert> = {}) {
  const [row] = await db
    .insert(candidates)
    .values({ fullName: `Rediscovery ${key}`, email: `rd-${tag}-${key}@example.com`, resumeText, consentedAt: new Date(), ...extra })
    .returning({ id: candidates.id });
  created.candidates.push(row.id);
  ids[key] = row.id;
  return row.id;
}

async function apply(candidateId: string, jobId: string, values: Partial<typeof applications.$inferInsert> = {}) {
  const [row] = await db.insert(applications).values({ candidateId, jobId, ...values }).returning({ id: applications.id });
  return row.id;
}

async function suggestions(user: SessionUser, filters = {}) {
  return withActor(user, () => findRediscoveryCandidates({ user, job: targetJob, filters, limit: 50 }));
}

test.beforeAll(async () => {
  const seeded = (await seededUsers()).admin;
  admin = { ...seeded, roleName: "Admin", avatarColor: "", timeZone: null, permissions: permissionsForRole("admin"), jobPermissions: {} };
  const mkJob = async (title: string, description: string, confidential = false) => {
    const [row] = await db
      .insert(jobs)
      .values({ slug: `rd-${tag}-${title.toLowerCase().replace(/\W+/g, "-")}`, title, description, status: "open", confidential })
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
  const a = await candidate("silver", skills, { location: "Portland, OR" });
  const silverApp = await apply(a, priorJob, { status: "rejected", stageId: interview.id, rejectionReason: "Position filled" });
  await db.insert(scorecards).values({ applicationId: silverApp, authorId: admin.id, stageName: "Technical interview", recommendation: "strong_yes" });
  // Earlier-stage rejection for a skills gap: shown, but not a silver medalist.
  await apply(await candidate("screened", skills, { location: "Denver, CO" }), priorJob, { status: "rejected", stageId: applied.id, rejectionReason: "Technical skills gap" });
  // Matches only via a candidate note or phone screen note (#97 permissions).
  const noteCandidate = await candidate("noteOnly", "generalist operations background");
  await apply(noteCandidate, priorJob, { stageId: applied.id });
  await db.insert(notes).values({ candidateId: noteCandidate, authorId: admin.id, body: `Strong ${TOKEN} work in prior role.` });
  const phoneCandidate = await candidate("phoneOnly", "generalist operations background");
  const phoneApp = await apply(phoneCandidate, priorJob, { stageId: applied.id });
  await db.insert(applicationNotes).values({ applicationId: phoneApp, authorId: admin.id, kind: "phone_screen", body: `Discussed ${TOKEN} architecture on screen.` });
  // Matches only in EEO self-identification: must never be read or returned.
  const eeoCandidate = await candidate("eeoOnly", "pastry chef and baker");
  await apply(eeoCandidate, priorJob, { stageId: applied.id });
  await db.insert(candidateEeoResponses).values({ candidateId: eeoCandidate, gender: TOKEN });
  // Left out for different reasons:
  await apply(await candidate("hired", skills), priorJob, { status: "rejected", stageId: applied.id });
  const confidential = (await mkJob("Hired Elsewhere", "x", true)).id;
  await apply(ids.hired, confidential, { status: "hired" });
  await apply(await candidate("hiddenprior", skills), confidential);
  await apply(await candidate("onjob", skills), priorJob, { stageId: applied.id });
  await apply(ids.onjob, targetJob.id);
  await apply(await candidate("dismissed", skills), priorJob, { stageId: applied.id });
  await apply(await candidate("old", skills), priorJob, { stageId: applied.id, appliedAt: FAR_PAST });
  await apply(await candidate("nomatch", "pastry chef and baker"), priorJob, { stageId: applied.id });
  await apply(await candidate("noConsent", skills, { consentedAt: null }), priorJob, { stageId: applied.id });
  await apply(await candidate("purged", skills), priorJob, { stageId: applied.id });
  await db.delete(candidates).where(eq(candidates.id, ids.purged));
  await candidate("noprior", skills); // never applied anywhere
  await withActor(admin, () => dismissCandidate(admin, targetJob.id, ids.dismissed));
});

test.afterAll(async () => {
  await db.delete(candidates).where(inArray(candidates.id, created.candidates));
  await db.delete(jobs).where(inArray(jobs.id, created.jobs));
});

test("suggests past applicants who match, and leaves out the people it should", async () => {
  const found = (await suggestions(viewer([...viewPermissions, "scorecards.view_all"]))).map((r) => r.candidateId);
  expect(found).toContain(ids.silver);
  expect(found).toContain(ids.screened);
  for (const left of ["hired", "onjob", "dismissed", "old", "nomatch", "noprior", "noConsent", "purged", "hiddenprior", "eeoOnly", "noteOnly", "phoneOnly"]) {
    expect(found, left).not.toContain(ids[left]);
  }
});

test("notes and phone screens contribute only when the viewer holds the matching permission", async () => {
  const withNotes = await suggestions(viewer([...viewPermissions, "notes.view"]));
  const noteRow = withNotes.find((r) => r.candidateId === ids.noteOnly);
  expect(noteRow).toBeTruthy();
  expect(noteRow!.reasons.some((r) => r.text.includes(TOKEN))).toBe(true);
  expect(withNotes.some((r) => r.candidateId === ids.phoneOnly)).toBe(false);

  const withPhone = await suggestions(viewer([...viewPermissions, "notes.phone_screen.read"]));
  const phoneRow = withPhone.find((r) => r.candidateId === ids.phoneOnly);
  expect(phoneRow).toBeTruthy();
  expect(phoneRow!.reasons.some((r) => r.text.includes(TOKEN))).toBe(true);
  expect(withPhone.some((r) => r.candidateId === ids.noteOnly)).toBe(false);

  const adminRows = await suggestions(admin);
  expect(adminRows.some((r) => r.candidateId === ids.eeoOnly)).toBe(false);
});

test("filters by location", async () => {
  const portland = await suggestions(admin, { location: "portland" });
  expect(portland.map((r) => r.candidateId)).toEqual([ids.silver]);
});

test("EXPLAIN uses the shared GIN search_vector index", async () => {
  const terms = jobTerms(targetJob);
  const query = toWebSearchQuery(terms);
  const planRows = await db.execute<{ "QUERY PLAN": unknown }>(sql`
    explain (format text) ${buildRediscoveryPoolQuery({
      jobId: targetJob.id,
      query,
      terms,
      visible: null,
      since: new Date(Date.now() - 24 * 30 * 24 * 60 * 60 * 1000),
      filters: {},
      canReadNotes: false,
      phoneScreenJobs: [],
    })}
  `);
  const plan = planRows.map((r) => String(r["QUERY PLAN"])).join("\n");
  expect(plan).toContain("candidates_search_vector_idx");
});

test("marks silver medalists and can filter to them", async () => {
  const all = await suggestions(admin);
  expect(all.find((r) => r.candidateId === ids.silver)?.silverMedalist).toBe(true);
  expect(all.find((r) => r.candidateId === ids.screened)?.silverMedalist).toBe(false);
  const silver = await suggestions(admin, { silverMedalistsOnly: true });
  expect(silver.map((r) => r.candidateId)).toEqual([ids.silver]);
});

test("filters by prior job, stage reached, and look-back window", async () => {
  expect((await suggestions(admin, { priorJobId: priorJob })).length).toBeGreaterThan(0);
  expect(await suggestions(admin, { priorJobId: randomUUID() })).toEqual([]);
  const interview = await suggestions(admin, { stage: "technical interview" });
  expect(interview.map((r) => r.candidateId)).toEqual([ids.silver]);
  // A very long window brings the old applicant back.
  const wide = await suggestions(admin, { windowMonths: 120 });
  expect(wide.map((r) => r.candidateId)).toContain(ids.old);
});

test("reasons are plain, carry no score, and hide scorecards without scorecards.view_all", async () => {
  const withCards = (await suggestions(admin)).find((r) => r.candidateId === ids.silver)!;
  const without = (await suggestions(viewer(viewPermissions))).find((r) => r.candidateId === ids.silver)!;
  expect(withCards.reasons.some((r) => r.kind === "scorecard")).toBe(true);
  expect(without.reasons.some((r) => r.kind === "scorecard")).toBe(false);
  for (const row of [withCards, without]) {
    expect(JSON.stringify(row)).not.toMatch(/score"|"rank"|\d+(\.\d+)?\s*%/i);
  }
});

test("a viewer who can see no jobs gets nothing", async () => {
  expect(await suggestions(viewer(["candidates.view", "applications.view"]))).toEqual([]);
});

test("a job with no usable text gets nothing rather than everyone", async () => {
  expect(await withActor(admin, () => findRediscoveryCandidates({ user: admin, job: { id: targetJob.id, title: "", description: "" } }))).toEqual([]);
});

test("dismissing is idempotent and can be undone", async () => {
  const readOnly = viewer(viewPermissions);
  expect(await withActor(readOnly, () => dismissCandidate(readOnly, targetJob.id, ids.silver))).toBe(false);
  expect(await withActor(admin, () => dismissCandidate(admin, targetJob.id, ids.silver))).toBe(true);
  expect(await withActor(admin, () => dismissCandidate(admin, targetJob.id, ids.silver))).toBe(true);
  expect((await suggestions(admin)).map((r) => r.candidateId)).not.toContain(ids.silver);
  expect(await withActor(admin, () => undismissCandidate(admin, targetJob.id, ids.silver))).toBe(true);
  expect(await withActor(admin, () => undismissCandidate(admin, targetJob.id, ids.silver))).toBe(true);
  expect((await suggestions(admin)).map((r) => r.candidateId)).toContain(ids.silver);
});
