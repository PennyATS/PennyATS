/**
 * Talent pool rediscovery REST API (#251, #256): verifies GET /api/v1/jobs/{id}/rediscovery
 * against the OpenAPI response schema, 404 on inaccessible jobs, scorecard/note scope gating,
 * and the 50-result cap.
 */
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { applications, candidates, jobs, notes, scorecards, stages } from "@pennyats/db";
import { expect, test } from "./fixtures";
import { ALL_SCOPES, db, deleteKeys, makeKey, seededUsers } from "./api-helpers";
import { RediscoveryList } from "../../src/lib/api/schemas";

test.describe.configure({ mode: "serial" });

const tag = randomUUID().slice(0, 8);
const TOKEN = `rdapi${tag}`;
const created = { jobs: [] as string[], candidates: [] as string[], keys: [] as string[] };
let targetJobId = "";
let priorJobId = "";
let confidentialJobId = "";
let silverCandidateId = "";
let noteCandidateId = "";
let adminKey = "";
let adminNoScorecardsKey = "";
let adminNoNotesKey = "";
let recruiterKey = "";
let interviewerKey = "";

test.beforeAll(async () => {
  const { admin, recruiter, interviewer } = await seededUsers();
  const mkKey = async (userId: string, scopes: readonly string[]) => {
    const k = await makeKey(userId, scopes);
    created.keys.push(k.id);
    return k.key;
  };
  adminKey = await mkKey(admin.id, ALL_SCOPES);
  adminNoScorecardsKey = await mkKey(admin.id, ["jobs:read", "candidates:read", "applications:read", "notes:read"]);
  adminNoNotesKey = await mkKey(admin.id, ["jobs:read", "candidates:read", "applications:read", "scorecards:read"]);
  recruiterKey = await mkKey(recruiter.id, ALL_SCOPES);
  interviewerKey = await mkKey(interviewer.id, ["jobs:read", "candidates:read", "applications:read"]);

  const mkJob = async (title: string, description: string, confidential = false) => {
    const [row] = await db
      .insert(jobs)
      .values({
        slug: `rda-${tag}-${title.toLowerCase().replace(/\W+/g, "-")}`,
        title,
        description,
        status: "open",
        confidential,
      })
      .returning({ id: jobs.id });
    created.jobs.push(row.id);
    return row.id;
  };

  targetJobId = await mkJob(`RdApi ${tag} Platform`, `${TOKEN} kubernetes postgres`);
  priorJobId = await mkJob(`RdApi Prior ${tag}`, "Platform role");
  confidentialJobId = await mkJob(`RdApi Secret ${tag}`, `${TOKEN} confidential`, true);

  const [interviewStage] = await db
    .insert(stages)
    .values({ jobId: priorJobId, name: "Final interview", position: 1 })
    .returning({ id: stages.id });

  const [silver] = await db
    .insert(candidates)
    .values({
      fullName: `Api Silver ${tag}`,
      email: `rda-silver-${tag}@example.com`,
      resumeText: `${TOKEN} kubernetes postgres`,
      tags: ["postgres"],
      location: "Seattle, WA",
      consentedAt: new Date(),
    })
    .returning({ id: candidates.id });
  silverCandidateId = silver.id;
  created.candidates.push(silver.id);

  const [silverApp] = await db
    .insert(applications)
    .values({
      candidateId: silver.id,
      jobId: priorJobId,
      stageId: interviewStage.id,
      status: "rejected",
      rejectionReason: "Position filled",
    })
    .returning({ id: applications.id });
  await db.insert(scorecards).values({
    applicationId: silverApp.id,
    authorId: admin.id,
    stageName: "Final interview",
    recommendation: "strong_yes",
  });

  const [noteCand] = await db
    .insert(candidates)
    .values({
      fullName: "Api Note Candidate",
      email: `rda-note-${randomUUID().slice(0, 8)}@example.com`,
      resumeText: "generalist background",
      consentedAt: new Date(),
    })
    .returning({ id: candidates.id });
  noteCandidateId = noteCand.id;
  created.candidates.push(noteCand.id);
  await db.insert(applications).values({ candidateId: noteCand.id, jobId: priorJobId, status: "rejected" });
  await db.insert(notes).values({ candidateId: noteCand.id, authorId: admin.id, body: `Deep ${TOKEN} expertise.` });
});

test.afterAll(async () => {
  await deleteKeys(created.keys);
  await db.delete(candidates).where(inArray(candidates.id, created.candidates));
  await db.delete(jobs).where(inArray(jobs.id, created.jobs));
});

test("returns 404 (not an empty list) when the token cannot access the job", async ({ request }) => {
  const secretRes = await request.get(`/api/v1/jobs/${confidentialJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${recruiterKey}` },
  });
  expect(secretRes.status()).toBe(404);

  const interviewerRes = await request.get(`/api/v1/jobs/${targetJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${interviewerKey}` },
  });
  expect(interviewerRes.status()).toBe(404);
});

test("matches the OpenAPI RediscoveryList schema, honors scopes, and caps limit at 50", async ({ request }) => {
  const res = await request.get(`/api/v1/jobs/${targetJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    params: { silver_medalists_only: "true", limit: "10" },
  });
  expect(res.status()).toBe(200);
  const body = await res.json();
  const parsed = RediscoveryList.safeParse(body);
  expect(parsed.success, JSON.stringify(parsed)).toBe(true);
  expect(body.data.map((r: { candidate_id: string }) => r.candidate_id)).toEqual([silverCandidateId]);
  expect(body.data[0].reasons.some((r: { kind: string }) => r.kind === "scorecard")).toBe(true);
  expect(JSON.stringify(body)).not.toMatch(/"score"|"rank"|\d+(\.\d+)?\s*%/i);

  // Without scorecards:read, scorecard reasons are omitted.
  const noCards = await request.get(`/api/v1/jobs/${targetJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${adminNoScorecardsKey}` },
    params: { silver_medalists_only: "true" },
  });
  expect(noCards.status()).toBe(200);
  const noCardsBody = await noCards.json();
  expect(noCardsBody.data[0].candidate_id).toBe(silverCandidateId);
  expect(noCardsBody.data[0].reasons.some((r: { kind: string }) => r.kind === "scorecard")).toBe(false);

  // Without notes:read, note-only candidates are omitted.
  const withNotes = await request.get(`/api/v1/jobs/${targetJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${adminKey}` },
  });
  expect((await withNotes.json()).data.some((r: { candidate_id: string }) => r.candidate_id === noteCandidateId)).toBe(true);
  const withoutNotes = await request.get(`/api/v1/jobs/${targetJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${adminNoNotesKey}` },
  });
  expect((await withoutNotes.json()).data.some((r: { candidate_id: string }) => r.candidate_id === noteCandidateId)).toBe(false);

  // Cap of 50 is enforced by query validation.
  const tooMany = await request.get(`/api/v1/jobs/${targetJobId}/rediscovery`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    params: { limit: "51" },
  });
  expect(tooMany.status()).toBe(400);
});
