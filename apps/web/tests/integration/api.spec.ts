/**
 * Public API integration tests against a seeded database. Every endpoint is called with an
 * allowed key and with a key that lacks its scope (403 missing_scope); role limits are checked
 * with an over-scoped interviewer key (403 forbidden). Every successful response is parsed with
 * the route's published schema.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { activity, agencies, agencyRecruiters, applicationNotes, applications, auditLog, candidates, emailTemplates, hires, jobTeam, jobs, notes, roles, settings, stages, users, webhookDeliveries, webhooks, workflowRules } from "@pennyats/db";
import { newWebhookSecret, sealWebhookSecret } from "../../src/lib/webhooks";
import { expect, test } from "./fixtures";
import { exportCandidate } from "../../src/lib/privacy";
import { routes, type RouteName } from "../../src/lib/api/routes";
import { REJECTION_REASONS } from "../../src/lib/candidate-review";
import { ALL_SCOPES, allBut, apiClient, db, deleteKeys, makeKey, scopesForRole, seededUsers } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const coverage = new Map<string, Set<"allowed" | "denied">>(Object.keys(routes).map((n) => [n, new Set()]));
const keyIds: string[] = [];
const suffix = randomUUID().slice(0, 8);

let people: Awaited<ReturnType<typeof seededUsers>>;
let admin: string; // every scope, acts as the admin
let recruiter: string; // every scope a recruiter can use
let interviewer: string; // every scope an interviewer can use
let overscoped: string; // an interviewer key holding every scope, to prove the role still limits it
let noScopes: string; // a valid key with no scopes at all
let adminKeyId = "";

async function key(userId: string, scopes: readonly string[], opts: Parameters<typeof makeKey>[2] = {}) {
  const made = await makeKey(userId, scopes, opts);
  keyIds.push(made.id);
  return made;
}

test.beforeAll(async () => {
  people = await seededUsers();
  const a = await key(people.admin.id, ALL_SCOPES);
  admin = a.key;
  adminKeyId = a.id;
  recruiter = (await key(people.recruiter.id, scopesForRole("recruiter"))).key;
  interviewer = (await key(people.interviewer.id, scopesForRole("interviewer"))).key;
  overscoped = (await key(people.interviewer.id, ALL_SCOPES)).key;
  noScopes = (await key(people.admin.id, [])).key;
});

test.afterAll(async () => {
  await deleteKeys(keyIds);
});

test("public API: keys, scopes, visibility, privacy, and audit", async ({ request }) => {
  const call = apiClient(request, coverage);
  /** A key that has every scope except the route's own. */
  const denied = async (name: RouteName, opts: Parameters<typeof call>[2] = {}) => {
    const route = routes[name];
    const k = (await key(people.admin.id, route.scope ? allBut(route.scope) : [])).key;
    const res = await call(k, name, opts);
    expect(res.status, `${name} without ${route.scope}`).toBe(403);
    expect(res.body.error.code).toBe("missing_scope");
  };

  await test.step("authentication", async () => {
    const me = await call(admin, "me");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("admin@example.com");
    expect(me.body.key.scopes).toContain("candidates:delete");
    expect((await call(noScopes, "me")).status).toBe(200);

    expect((await call(null, "me")).body.error.code).toBe("unauthorized");
    expect((await call("pats_nope", "me")).status).toBe(401);
    expect((await call(`${admin.slice(0, -2)}xx`, "me")).status).toBe(401);
    const expired = await key(people.admin.id, ALL_SCOPES, { expiresAt: new Date(Date.now() - 60_000) });
    expect((await call(expired.key, "me")).body.error.message).toContain("expired");
    const revoked = await key(people.admin.id, ALL_SCOPES, { revokedAt: new Date() });
    expect((await call(revoked.key, "me")).body.error.message).toContain("revoked");

    const unknown = await request.get("/api/v1/nothing-here", { headers: { Authorization: `Bearer ${admin}` } });
    expect(unknown.status()).toBe(404);
    expect((await unknown.json()).error.code).toBe("not_found");
  });

  await test.step("OpenAPI document is served and matches docs/", async () => {
    const res = await request.get("/api/v1/openapi.json");
    expect(res.ok()).toBe(true);
    const committed = readFileSync(join(__dirname, "../../../../docs/api/openapi.json"), "utf8").replace(/\r\n/g, "\n");
    expect(await res.text()).toBe(committed);
  });

  let jobId = "";
  let jobStages: { id: string; name: string }[] = [];
  await test.step("jobs and stages", async () => {
    const created = await call(admin, "createJob", {
      body: { title: `API Engineer ${suffix}`, status: "open", location: "Remote", workplace_type: "remote", headcount: 2 },
    });
    expect(created.status).toBe(201);
    jobId = created.body.id;
    expect(created.body.stages.length).toBeGreaterThan(2);
    jobStages = created.body.stages;
    expect((await call(recruiter, "createJob", { body: { title: `Recruiter job ${suffix}` } })).status).toBe(201);
    expect((await call(overscoped, "createJob", { body: { title: "Nope" } })).body.error.code).toBe("forbidden");
    expect((await call(admin, "createJob", { body: { title: "" } })).body.error.code).toBe("invalid_request");
    expect((await call(admin, "createJob", { body: { title: "x", surprise: 1 } })).status).toBe(400);
    await denied("createJob", { body: { title: "Denied" } });

    const list = await call(admin, "listJobs", { query: { limit: "2" } });
    expect(list.body.data).toHaveLength(2);
    expect(list.body.next_cursor).toBeTruthy();
    const next = await call(admin, "listJobs", { query: { limit: "2", cursor: list.body.next_cursor } });
    expect(next.body.data[0].id).not.toBe(list.body.data[0].id);
    expect((await call(admin, "listJobs", { query: { cursor: "garbage" } })).body.error.code).toBe("invalid_request");
    await denied("listJobs");

    // Interviewers only see jobs they are on the hiring team for.
    const theirs = await call(interviewer, "listJobs", { query: { limit: "100" } });
    expect(theirs.body.data.map((j: { id: string }) => j.id).sort()).toEqual([...people.interviewerJobIds].sort());
    expect((await call(interviewer, "getJob", { params: { id: jobId } })).status).toBe(404);

    expect((await call(admin, "getJob", { params: { id: jobId } })).body.title).toBe(`API Engineer ${suffix}`);
    expect((await call(admin, "getJob", { params: { id: "not-a-uuid" } })).status).toBe(404);
    await denied("getJob", { params: { id: jobId } });

    const patched = await call(recruiter, "updateJob", { params: { id: jobId }, body: { department: "Platform" } });
    expect(patched.body.department).toBe("Platform");
    expect(patched.body.location).toBe("Remote");
    expect((await call(overscoped, "updateJob", { params: { id: jobId }, body: { title: "x" } })).body.error.code).toBe("forbidden");
    await denied("updateJob", { params: { id: jobId }, body: { title: "x" } });

    expect((await call(admin, "listStages", { params: { id: jobId } })).body.data).toHaveLength(jobStages.length);
    await denied("listStages", { params: { id: jobId } });
    const stage = await call(admin, "createStage", { params: { id: jobId }, body: { name: "Reference check" } });
    expect(stage.status).toBe(201);
    expect(stage.body.position).toBe(jobStages.length);
    await denied("createStage", { params: { id: jobId }, body: { name: "x" } });
  });

  // Put the test interviewer on the new job's hiring team for the visibility and blind-scorecard checks.
  await db.insert(jobTeam).values({ jobId, userId: people.interviewer.id }).onConflictDoNothing();

  let candidateId = "";
  let applicationId = "";
  const email = `api-${suffix}@example.com`;
  await test.step("candidates", async () => {
    const created = await call(recruiter, "createCandidate", {
      body: { job_id: jobId, full_name: `API Candidate ${suffix}`, email: email.toUpperCase(), tags: ["#Backend", "remote"] },
    });
    expect(created.status).toBe(201);
    candidateId = created.body.candidate.id;
    applicationId = created.body.application_id;
    expect(created.body.candidate.email).toBe(email);
    expect(created.body.candidate.source).toBe("API");
    expect(created.body.candidate.tags).toEqual(["backend", "remote"]);
    expect(created.body.candidate.applications[0].stage_id).toBe(jobStages[0].id);
    const again = await call(recruiter, "createCandidate", { body: { job_id: jobId, full_name: "Same person", email } });
    expect(again.status).toBe(409);
    expect(again.body.error.details.candidate_id).toBe(candidateId);
    expect((await call(recruiter, "createCandidate", { body: { job_id: jobId, full_name: "Bad", email: "not-an-email" } })).status).toBe(400);
    expect((await call(overscoped, "createCandidate", { body: { job_id: jobId, full_name: "x" } })).body.error.code).toBe("forbidden");
    await denied("createCandidate", { body: { job_id: jobId, full_name: "x" } });

    // Stage history is logged, as the reports need.
    const [log] = await db.select().from(activity).where(eq(activity.applicationId, applicationId));
    expect(log.type).toBe("added");

    const found = await call(admin, "listCandidates", { query: { q: `"${email}"` } });
    expect(found.body.data.map((c: { id: string }) => c.id)).toEqual([candidateId]);
    const evidenceTerm = `evidence${suffix.replace(/-/g, "")}`;
    const [searchNote] = await db.insert(notes).values({ candidateId, authorId: people.admin.id, body: `Handled ${evidenceTerm} safely.` }).returning({ id: notes.id });
    try {
      const fullAccess = await call(admin, "listCandidates", { query: { q: evidenceTerm } });
      expect(fullAccess.body.data.map((c: { id: string }) => c.id)).toContain(candidateId);
      expect(fullAccess.body.data.find((c: { id: string }) => c.id === candidateId).match_reasons)
        .toContainEqual(expect.objectContaining({ field: "Note", snippet: expect.stringContaining(evidenceTerm) }));
      const candidatesOnly = (await key(people.admin.id, ["candidates:read"])).key;
      const scoped = await call(candidatesOnly, "listCandidates", { query: { q: evidenceTerm } });
      expect(scoped.body.data.map((c: { id: string }) => c.id)).not.toContain(candidateId);
    } finally {
      await db.delete(notes).where(eq(notes.id, searchNote.id));
    }
    const screenTerm = `screen${suffix.replace(/-/g, "")}`;
    const [screenNote] = await db.insert(applicationNotes).values({ applicationId, body: `Discussed ${screenTerm}.` }).returning({ id: applicationNotes.id });
    try {
      const fullAccess = await call(admin, "listCandidates", { query: { q: screenTerm } });
      expect(fullAccess.body.data.find((c: { id: string }) => c.id === candidateId).match_reasons)
        .toContainEqual(expect.objectContaining({ field: "Phone screen" }));
      const noteOnly = (await key(people.admin.id, ["candidates:read", "notes:read"])).key;
      const appOnly = (await key(people.admin.id, ["candidates:read", "applications:read"])).key;
      for (const scopedKey of [noteOnly, appOnly]) {
        const scoped = await call(scopedKey, "listCandidates", { query: { q: screenTerm } });
        expect(scoped.body.data.map((c: { id: string }) => c.id)).not.toContain(candidateId);
      }
    } finally {
      await db.delete(applicationNotes).where(eq(applicationNotes.id, screenNote.id));
    }
    const historyTerm = `history${suffix.replace(/-/g, "")}`;
    const [searchEvent] = await db.insert(activity).values({ applicationId, actorId: people.admin.id, type: "search_test", data: { detail: historyTerm } }).returning({ id: activity.id });
    try {
      const history = await call(admin, "listCandidates", { query: { q: historyTerm } });
      expect(history.body.data.find((c: { id: string }) => c.id === candidateId).match_reasons)
        .toContainEqual(expect.objectContaining({ field: "Application history" }));
      const candidatesOnly = (await key(people.admin.id, ["candidates:read"])).key;
      expect((await call(candidatesOnly, "listCandidates", { query: { q: historyTerm } })).body.data).toHaveLength(0);
    } finally {
      await db.delete(activity).where(eq(activity.id, searchEvent.id));
    }
    const prefix = `search${suffix.replace(/-/g, "")}`;
    const searchRows = await db.insert(candidates).values([
      { fullName: "Synthetic Search A", tags: [prefix], resumeText: `${prefix} engineer` },
      { fullName: "Synthetic Search B", resumeText: `${prefix} developer` },
      { fullName: "Synthetic Search C", resumeText: `${prefix} intern` },
    ]).returning({ id: candidates.id });
    try {
      const searchApps = await db.insert(applications).values(searchRows.map((candidate) => ({ candidateId: candidate.id, jobId }))).returning({ id: applications.id, candidateId: applications.candidateId });
      const boolean = await call(admin, "listCandidates", { query: { q: `${prefix} AND (engineer OR developer) -intern` } });
      expect(boolean.body.data.map((candidate: { id: string }) => candidate.id).sort())
        .toEqual(searchRows.slice(0, 2).map((candidate) => candidate.id).sort());
      const partial = await call(admin, "listCandidates", { query: { q: prefix.slice(0, -3) } });
      expect(searchRows.every((candidate) => partial.body.data.some((row: { id: string }) => row.id === candidate.id))).toBe(true);
      const rankedIds: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await call(admin, "listCandidates", { query: { q: prefix, limit: "1", ...(cursor ? { cursor } : {}) } });
        expect(page.status).toBe(200);
        rankedIds.push(...page.body.data.map((candidate: { id: string }) => candidate.id));
        cursor = page.body.next_cursor ?? undefined;
      } while (cursor && rankedIds.length < 4);
      expect(rankedIds).toHaveLength(3);
      expect(new Set(rankedIds).size).toBe(3);
      expect(rankedIds[0]).toBe(searchRows[0].id);
      const rejectionTerm = `rejected${suffix.replace(/-/g, "")}`;
      await db.update(applications).set({ rejectionReason: rejectionTerm })
        .where(eq(applications.id, searchApps.find((app) => app.candidateId === searchRows[1].id)!.id));
      const rejection = await call(admin, "listCandidates", { query: { q: rejectionTerm } });
      expect(rejection.body.data.find((candidate: { id: string }) => candidate.id === searchRows[1].id).match_reasons)
        .toContainEqual(expect.objectContaining({ field: "Rejection reason" }));
    } finally {
      await db.delete(candidates).where(eq(candidates.id, searchRows[0].id));
      await db.delete(candidates).where(eq(candidates.id, searchRows[1].id));
      await db.delete(candidates).where(eq(candidates.id, searchRows[2].id));
    }
    expect((await call(admin, "listCandidates", { query: { tag: "backend", job_id: jobId } })).body.data).toHaveLength(1);
    expect((await call(interviewer, "listCandidates", { query: { q: `"${email}"` } })).body.data).toHaveLength(1);
    await denied("listCandidates");

    const one = await call(interviewer, "getCandidate", { params: { id: candidateId } });
    expect(one.body.applications).toHaveLength(1);
    await denied("getCandidate", { params: { id: candidateId } });
  });

  await test.step("tags and notes", async () => {
    expect((await call(interviewer, "listTags", { params: { id: candidateId } })).body.data).toEqual(["backend", "remote"]);
    await denied("listTags", { params: { id: candidateId } });
    const added = await call(recruiter, "addTags", { params: { id: candidateId }, body: { tags: ["Bay Area", "backend"] } });
    expect(added.body.data).toEqual(["backend", "remote", "bay-area"]);
    expect((await call(overscoped, "addTags", { params: { id: candidateId }, body: { tags: ["x"] } })).body.error.code).toBe("forbidden");
    await denied("addTags", { params: { id: candidateId }, body: { tags: ["x"] } });
    const removed = await call(recruiter, "removeTag", { params: { id: candidateId, tag: "remote" } });
    expect(removed.body.data).toEqual(["backend", "bay-area"]);
    await denied("removeTag", { params: { id: candidateId, tag: "backend" } });

    const note = await call(interviewer, "createNote", {
      params: { id: candidateId },
      body: { body: "Strong systems background." },
      headers: { "X-PennyATS-Agent": "integration-agent" },
    });
    expect(note.status).toBe(201);
    expect(note.body.author_id).toBe(people.interviewer.id);
    await denied("createNote", { params: { id: candidateId }, body: { body: "x" } });
    const listed = await call(admin, "listNotes", { params: { id: candidateId }, query: { limit: "1" } });
    expect(listed.body.data[0].body).toBe("Strong systems background.");
    await denied("listNotes", { params: { id: candidateId } });

    // Agent writes are audited as agent activity, with the key, and as the key's user.
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, "api_write")).orderBy(desc(auditLog.createdAt)).limit(1);
    expect(entry.actorType).toBe("agent");
    expect(entry.actorId).toBe(people.interviewer.id);
    expect(entry.apiKeyId).toBeTruthy();
    expect(entry.data).toMatchObject({ method: "POST", route: "/candidates/{id}/notes", resource_id: candidateId, agent: "integration-agent" });
  });

  await test.step("integrity (#215)", async () => {
    // Adding a candidate through the API runs the same integrity check as the add-candidate form.
    const view = await call(admin, "getCandidateIntegrity", { params: { id: candidateId } });
    expect(view.status).toBe(200);
    expect(view.body.never_checked).toBe(false);
    expect(view.body.runs[0]).toMatchObject({ trigger: "add", status: "completed" });
    expect(view.body.email_verification).toEqual({ status: "unverified", verified_at: null });
    expect(JSON.stringify(view.body)).not.toMatch(/score|probability|fraud/i);
    expect((await call(recruiter, "getCandidateIntegrity", { params: { id: candidateId } })).status).toBe(200);
    // Interviewers have no integrity permission, whatever scopes their key holds.
    expect((await call(overscoped, "getCandidateIntegrity", { params: { id: candidateId } })).body.error.code).toBe("forbidden");
    expect(scopesForRole("interviewer")).not.toContain("integrity:read");
    expect((await call(admin, "getCandidateIntegrity", { params: { id: randomUUID() } })).status).toBe(404);
    await denied("getCandidateIntegrity", { params: { id: candidateId } });
  });

  let secondJobId = "";
  await test.step("applications", async () => {
    const list = await call(admin, "listApplications", { query: { candidate_id: candidateId } });
    expect(list.body.data.map((a: { id: string }) => a.id)).toEqual([applicationId]);
    await denied("listApplications");
    expect((await call(interviewer, "getApplication", { params: { id: applicationId } })).body.job_id).toBe(jobId);
    await denied("getApplication", { params: { id: applicationId } });

    secondJobId = (await call(admin, "createJob", { body: { title: `Second ${suffix}`, status: "open" } })).body.id;
    const second = await call(recruiter, "createApplication", { body: { candidate_id: candidateId, job_id: secondJobId } });
    expect(second.status).toBe(201);
    expect((await call(recruiter, "createApplication", { body: { candidate_id: candidateId, job_id: secondJobId } })).status).toBe(409);
    expect((await call(recruiter, "createApplication", { body: { candidate_id: candidateId, job_id: randomUUID() } })).status).toBe(404);
    expect((await call(overscoped, "createApplication", { body: { candidate_id: candidateId, job_id: secondJobId } })).body.error.code).toBe("forbidden");
    await denied("createApplication", { body: { candidate_id: candidateId, job_id: secondJobId } });
    // The interviewer isn't on the second job, so they still see only one application.
    expect((await call(interviewer, "getCandidate", { params: { id: candidateId } })).body.applications).toHaveLength(1);
    // A candidate only on a job outside the interviewer's team is invisible to them.
    const outsider = await call(recruiter, "createCandidate", { body: { job_id: secondJobId, full_name: `Outsider ${suffix}` } });
    const outsiderId = outsider.body.candidate.id;
    expect((await call(interviewer, "getCandidate", { params: { id: outsiderId } })).status).toBe(404);
    expect((await call(interviewer, "listNotes", { params: { id: outsiderId } })).status).toBe(404);
    expect((await call(interviewer, "createNote", { params: { id: outsiderId }, body: { body: "x" } })).status).toBe(404);
    expect((await call(interviewer, "listCandidates", { query: { q: `"Outsider ${suffix}"` } })).body.data).toHaveLength(0);
    expect((await call(interviewer, "getApplication", { params: { id: outsider.body.application_id } })).status).toBe(404);

    const moved = await call(recruiter, "moveApplication", { params: { id: applicationId }, body: { stage_id: jobStages[1].id } });
    expect(moved.body.stage_id).toBe(jobStages[1].id);
    expect((await call(recruiter, "moveApplication", { params: { id: applicationId }, body: { stage_id: jobStages[1].id } })).status).toBe(409);
    const [otherJobStage] = await db.select().from(stages).where(eq(stages.jobId, secondJobId)).orderBy(asc(stages.position)).limit(1);
    expect((await call(recruiter, "moveApplication", { params: { id: applicationId }, body: { stage_id: otherJobStage.id } })).status).toBe(422);
    expect((await call(overscoped, "moveApplication", { params: { id: applicationId }, body: { stage_id: jobStages[2].id } })).body.error.code).toBe("forbidden");
    await denied("moveApplication", { params: { id: applicationId }, body: { stage_id: jobStages[2].id } });
    const history = await db.select().from(activity).where(and(eq(activity.applicationId, applicationId), eq(activity.type, "stage_changed")));
    expect(history).toHaveLength(1);
    expect(history[0].data).toMatchObject({ from: jobStages[0].id, to: jobStages[1].id });

    const noReason = await call(recruiter, "setApplicationStatus", { params: { id: second.body.id }, body: { status: "rejected" } });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.details.allowed_reasons).toContain(REJECTION_REASONS[0]);
    const rejected = await call(recruiter, "setApplicationStatus", {
      params: { id: second.body.id },
      body: { status: "rejected", reason: REJECTION_REASONS[0], note: "Prefers the first role" },
    });
    expect(rejected.body.status).toBe("rejected");
    expect(rejected.body.rejection_reason).toContain(REJECTION_REASONS[0]);
    expect((await call(recruiter, "moveApplication", { params: { id: second.body.id }, body: { stage_id: otherJobStage.id } })).status).toBe(422);
    const reopened = await call(recruiter, "setApplicationStatus", { params: { id: second.body.id }, body: { status: "active" } });
    expect(reopened.body.status).toBe("active");

    // Workspace rejection reasons (#100) replace the built-in list for the API too.
    const workspaceReason = `Workspace reason ${randomUUID().slice(0, 6)}`;
    await db.insert(settings).values({ key: "org_rejection_reasons", value: [{ label: "Ours", reasons: [workspaceReason] }] })
      .onConflictDoUpdate({ target: settings.key, set: { value: [{ label: "Ours", reasons: [workspaceReason] }] } });
    try {
      const builtIn = await call(recruiter, "setApplicationStatus", { params: { id: second.body.id }, body: { status: "rejected", reason: REJECTION_REASONS[0] } });
      expect(builtIn.status).toBe(400);
      expect(builtIn.body.error.details.allowed_reasons).toEqual([workspaceReason]);
      const custom = await call(recruiter, "setApplicationStatus", { params: { id: second.body.id }, body: { status: "rejected", reason: workspaceReason } });
      expect(custom.body.rejection_reason).toContain(workspaceReason);
      expect((await call(recruiter, "setApplicationStatus", { params: { id: second.body.id }, body: { status: "active" } })).body.status).toBe("active");
    } finally {
      await db.delete(settings).where(eq(settings.key, "org_rejection_reasons"));
    }
    expect(reopened.body.rejection_reason).toBeNull();
    await denied("setApplicationStatus", { params: { id: second.body.id }, body: { status: "withdrawn" } });
  });

  await test.step("scorecards stay blind until you submit yours", async () => {
    const adminCard = await call(admin, "submitScorecard", {
      params: { id: applicationId },
      body: { recommendation: "strong_yes", ratings: { Communication: 4 }, summary: "Clear and direct." },
    });
    expect(adminCard.status).toBe(201);
    expect(adminCard.body.ratings).toEqual({ Communication: 4 });
    const bad = await call(admin, "submitScorecard", { params: { id: applicationId }, body: { recommendation: "yes", ratings: { Charisma: 3 } } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.unknown).toEqual(["Charisma"]);
    await denied("submitScorecard", { params: { id: applicationId }, body: { recommendation: "yes" } });

    const before = await call(interviewer, "listScorecards", { params: { id: applicationId } });
    expect(before.body.data).toHaveLength(0);
    expect(before.body.hidden_count).toBe(1);
    const mine = await call(interviewer, "submitScorecard", { params: { id: applicationId }, body: { recommendation: "yes" } });
    expect(mine.body.author_id).toBe(people.interviewer.id);
    const after = await call(interviewer, "listScorecards", { params: { id: applicationId } });
    expect(after.body.data).toHaveLength(2);
    expect(after.body.hidden_count).toBe(0);
    // Submitting again edits the earlier scorecard.
    await call(interviewer, "submitScorecard", { params: { id: applicationId }, body: { recommendation: "no", summary: "Changed my mind." } });
    const edited = await call(admin, "listScorecards", { params: { id: applicationId } });
    expect(edited.body.data).toHaveLength(2);
    expect(edited.body.data.find((c: { author_id: string }) => c.author_id === people.interviewer.id).recommendation).toBe("no");
    await denied("listScorecards", { params: { id: applicationId } });
  });

  await test.step("interviews", async () => {
    const created = await call(recruiter, "createInterview", {
      params: { id: applicationId },
      body: { name: "Architecture deep dive", duration_minutes: 60, interviewer_ids: [people.interviewer.id] },
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("to_schedule");
    expect(created.body.interviewer_ids).toEqual([people.interviewer.id]);
    expect((await call(overscoped, "createInterview", { params: { id: applicationId }, body: { name: "x" } })).body.error.code).toBe("forbidden");
    await denied("createInterview", { params: { id: applicationId }, body: { name: "x" } });

    const listed = await call(interviewer, "listInterviews", { params: { id: applicationId } });
    expect(listed.body.data.some((i: { id: string }) => i.id === created.body.id)).toBe(true);
    await denied("listInterviews", { params: { id: applicationId } });

    // Scheduling, the way a scheduling tool would.
    const waiting = await call(recruiter, "listAllInterviews", { query: { status: "to_schedule", job_id: jobId } });
    expect(waiting.body.data.map((i: { id: string }) => i.id)).toContain(created.body.id);
    expect(waiting.body.data.every((i: { status: string }) => i.status === "to_schedule")).toBe(true);
    await denied("listAllInterviews");
    expect((await call(interviewer, "getInterview", { params: { id: created.body.id } })).body.job_id).toBe(jobId);
    await denied("getInterview", { params: { id: created.body.id } });

    const at = new Date(Date.now() + 9 * 24 * 60 * 60 * 1000);
    at.setUTCHours(17, 0, 0, 0);
    const booked = await call(recruiter, "updateInterview", {
      params: { id: created.body.id },
      body: { scheduled_at: at.toISOString(), time_zone: "America/New_York", meeting_location: "https://meet.example.com/abc" },
    });
    expect(booked.body.status).toBe("scheduled");
    expect(booked.body.scheduled_at).toBe(at.toISOString());
    // The same interviewer can't be double-booked.
    const other = await call(recruiter, "createInterview", {
      params: { id: applicationId },
      body: { name: "Second panel", interviewer_ids: [people.interviewer.id] },
    });
    const clash = await call(recruiter, "updateInterview", {
      params: { id: other.body.id },
      body: { scheduled_at: new Date(at.getTime() + 15 * 60_000).toISOString(), time_zone: "America/New_York" },
    });
    expect(clash.status).toBe(409);
    expect((await call(recruiter, "updateInterview", { params: { id: other.body.id }, body: { scheduled_at: "2020-01-01T00:00:00Z", time_zone: "UTC" } })).status).toBe(400);
    expect((await call(recruiter, "updateInterview", { params: { id: other.body.id }, body: { scheduled_at: at.toISOString() } })).status).toBe(400);
    expect((await call(recruiter, "updateInterview", { params: { id: other.body.id }, body: { scheduled_at: at.toISOString(), time_zone: "Mars/Olympus" } })).status).toBe(400);
    const cancelled = await call(recruiter, "updateInterview", { params: { id: other.body.id }, body: { state: "cancel" } });
    expect(cancelled.body.status).toBe("cancelled");
    expect((await call(overscoped, "updateInterview", { params: { id: other.body.id }, body: { state: "restore" } })).body.error.code).toBe("forbidden");
    await denied("updateInterview", { params: { id: other.body.id }, body: { state: "restore" } });
    const scheduledLog = await db.select().from(activity).where(and(eq(activity.applicationId, applicationId), eq(activity.type, "interview_scheduled")));
    expect(scheduledLog).toHaveLength(1);

    const card = await call(interviewer, "submitScorecard", {
      params: { id: applicationId },
      body: { interview_id: created.body.id, recommendation: "strong_yes" },
    });
    expect(card.body.interview_id).toBe(created.body.id);
    const done = await call(admin, "listInterviews", { params: { id: applicationId } });
    expect(done.body.data.find((i: { id: string }) => i.id === created.body.id).status).toBe("complete");
  });

  await test.step("email templates, drafts, and sending", async () => {
    const templates = await call(recruiter, "listEmailTemplates");
    expect(templates.body.data.length).toBeGreaterThan(0);
    await denied("listEmailTemplates");
    const templateId = templates.body.data[0].id;

    const draft = await call(recruiter, "draftEmail", { params: { id: applicationId }, body: { template_id: templateId } });
    expect(draft.body.to).toBe(email);
    expect(draft.body.text).not.toContain("{{");
    expect((await call(recruiter, "draftEmail", { params: { id: applicationId }, body: { template_id: randomUUID() } })).status).toBe(404);
    expect((await call(overscoped, "draftEmail", { params: { id: applicationId }, body: { template_id: templateId } })).body.error.code).toBe("forbidden");
    await denied("draftEmail", { params: { id: applicationId }, body: { template_id: templateId } });

    // The test server has no SMTP, so sending is refused clearly rather than silently dropped.
    const sent = await call(recruiter, "sendEmail", { params: { id: applicationId }, body: { template_id: templateId } });
    expect(sent.status).toBe(422);
    expect(sent.body.error.message).toContain("SMTP");
    coverage.get("sendEmail")!.add("allowed");
    expect((await call(overscoped, "sendEmail", { params: { id: applicationId }, body: { template_id: templateId } })).body.error.code).toBe("forbidden");
    await denied("sendEmail", { params: { id: applicationId }, body: { template_id: templateId } });
  });

  await test.step("reports", async () => {
    const funnel = await call(recruiter, "getReport", { params: { table: "funnel" }, query: { job_id: jobId, period: "all" } });
    expect(funnel.body.head.length).toBeGreaterThan(0);
    expect(funnel.body.rows.length).toBeGreaterThan(0);
    expect((await call(recruiter, "getReport", { params: { table: "sources" } })).status).toBe(200);
    expect((await call(recruiter, "getReport", { params: { table: "bogus" } })).status).toBe(404);
    expect((await call(overscoped, "getReport", { params: { table: "funnel" } })).body.error.code).toBe("forbidden");
    await denied("getReport", { params: { table: "funnel" } });
  });

  await test.step("merging duplicate candidates keeps everything and old ids resolve (#311)", async () => {
    const keep = await call(admin, "createCandidate", { body: { job_id: jobId, full_name: `Merge Keep ${suffix}`, email: `merge-keep-${suffix}@example.com`, tags: ["keep-tag"] } });
    const dupe = await call(admin, "createCandidate", { body: { job_id: jobId, full_name: `Merge Dupe ${suffix}`, email: `merge-dupe-${suffix}@example.com`, phone: "555-0142", tags: ["dupe-tag"] } });
    expect(keep.status).toBe(201);
    expect(dupe.status).toBe(201);
    const keepId = keep.body.candidate.id as string;
    const dupeId = dupe.body.candidate.id as string;
    const body = { merge_candidate_id: dupeId };

    // Denied: a key without the scope, a user without the permission, and a merge into itself.
    await denied("mergeCandidates", { params: { id: keepId }, body });
    expect((await call(overscoped, "mergeCandidates", { params: { id: keepId }, body })).body.error.code).toBe("forbidden");
    expect((await call(admin, "mergeCandidates", { params: { id: keepId }, body: { merge_candidate_id: keepId } })).status).toBe(400);

    // A dry run changes nothing; both applied to the same job, so one application is combined.
    const dry = await call(admin, "mergeCandidates", { params: { id: keepId }, body: { ...body, dry_run: true } });
    expect(dry.body).toMatchObject({ dry_run: true, combined_applications: 1, moved_applications: 0, blockers: [] });
    expect((await call(admin, "getCandidate", { params: { id: dupeId } })).body.id).toBe(dupeId);

    const merged = await call(admin, "mergeCandidates", { params: { id: keepId }, body: { ...body, fields: { phone: "merge" } } });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({ candidate_id: keepId, merged_candidate_id: dupeId, dry_run: false, combined_applications: 1 });

    // One person now: the union of tags, the chosen phone, one application; the old id still resolves.
    const survivor = await call(admin, "getCandidate", { params: { id: keepId } });
    expect(survivor.body.tags).toEqual(expect.arrayContaining(["keep-tag", "dupe-tag"]));
    expect(survivor.body.phone).toBe("555-0142");
    expect(survivor.body.applications.filter((x: { job_id: string }) => x.job_id === jobId)).toHaveLength(1);
    const viaOldId = await call(admin, "getCandidate", { params: { id: dupeId } });
    expect(viaOldId.status).toBe(200);
    expect(viaOldId.body.id).toBe(keepId);
    expect(await db.select().from(candidates).where(eq(candidates.id, dupeId))).toHaveLength(0);

    const audit = (await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(6)).find((r) => r.action === "candidate_merged");
    expect(audit?.actorType).toBe("api_key");
    expect(audit?.data).toMatchObject({ survivorId: keepId, mergedId: dupeId });

    await call(admin, "deleteCandidate", { params: { id: keepId } });
  });

  await test.step("privacy: API data is exported and deleted like any other", async () => {
    const exported = await exportCandidate(candidateId);
    expect(exported?.profile.email).toBe(email);
    expect(exported?.profile).not.toHaveProperty("searchVector");
    expect(exported?.notes.map((n) => n.body)).toContain("Strong systems background.");
    expect(exported?.applications.length).toBe(2);
    expect(exported?.applications.flatMap((a) => a.scorecards).length).toBe(3);

    expect((await call(recruiter, "deleteCandidate", { params: { id: candidateId } })).status).toBe(403);
    await denied("deleteCandidate", { params: { id: candidateId } });
    const gone = await call(admin, "deleteCandidate", { params: { id: candidateId } });
    expect(gone.body).toEqual({ deleted: true });
    expect((await call(admin, "getCandidate", { params: { id: candidateId } })).status).toBe(404);
    expect((await call(admin, "deleteCandidate", { params: { id: candidateId } })).status).toBe(404);
    expect(await db.select().from(candidates).where(eq(candidates.id, candidateId))).toHaveLength(0);
    expect(await db.select().from(notes).where(eq(notes.candidateId, candidateId))).toHaveLength(0);
    expect(await db.select().from(applications).where(eq(applications.candidateId, candidateId))).toHaveLength(0);

    // The audit log shows a deletion through the key, but nothing about who was deleted.
    const recent = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(5);
    const deletion = recent.find((r) => r.action === "candidate_deleted");
    expect(deletion?.actorType).toBe("api_key");
    expect(deletion?.apiKeyId).toBe(adminKeyId);
    const write = recent.find((r) => r.action === "api_write" && r.data.operation === "deleteCandidate");
    expect(write).toBeTruthy();
    for (const row of recent) {
      const text = JSON.stringify(row.data);
      expect(text).not.toContain(candidateId);
      expect(text).not.toContain(email);
      expect(text).not.toContain(`API Candidate ${suffix}`);
    }
  });

  await test.step("integration attribution: the key's source and the key in the history", async () => {
    const sourcer = await key(people.recruiter.id, ["candidates:write", "candidates:read"], { name: "Example sourcer", source: "Example Sourcing Tool" });
    const added = await call(sourcer.key, "createCandidate", { body: { job_id: jobId, full_name: `Sourced ${suffix}` } });
    expect(added.body.candidate.source).toBe("Example Sourcing Tool");
    const [entry] = await db.select().from(activity).where(eq(activity.applicationId, added.body.application_id));
    expect(entry.data).toMatchObject({ source: "Example Sourcing Tool", via: "api", integration: "Example sourcer" });
    expect(String(entry.data.key)).toMatch(/^pats_[0-9a-f]{8}_/);
    const own = await call(sourcer.key, "createCandidate", { body: { job_id: jobId, full_name: `Referred ${suffix}`, source: "Referral" } });
    expect(own.body.candidate.source).toBe("Referral");
    const me = await call(sourcer.key, "me");
    expect(me.body.key.source).toBe("Example Sourcing Tool");
    const sources = await call(admin, "getReport", { params: { table: "sources" }, query: { job_id: jobId, period: "all" } });
    expect(sources.body.rows.map((r: unknown[]) => r[0])).toContain("Example Sourcing Tool");
  });

  await test.step("paging never skips rows that share a timestamp", async () => {
    // One statement, so all three get the same now() to the microsecond, as rows from one
    // transaction (a bulk insert or an import) do. The cursor only carries milliseconds.
    const tag = `tie-${suffix}`;
    const tied = await db
      .insert(candidates)
      .values([1, 2, 3].map((n) => ({ fullName: `Tie ${n} ${suffix}`, tags: [tag] })))
      .returning({ id: candidates.id, createdAt: candidates.createdAt });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await call(admin, "listCandidates", { query: { tag, limit: "1", ...(cursor ? { cursor } : {}) } });
      seen.push(...page.body.data.map((c: { id: string }) => c.id));
      cursor = page.body.next_cursor ?? undefined;
    } while (cursor && seen.length < 10);
    expect(seen.sort()).toEqual(tied.map((t) => t.id).sort());
  });

  await test.step("hires: created once when an application is hired, flagged when details are skipped, events, audit, visibility (#268)", async () => {
    const hireJob = await call(admin, "createJob", { body: { title: `Hire Job ${suffix}`, status: "open", department: "Platform", location: "Austin" } });
    const hireJobId: string = hireJob.body.id;
    const [hook] = await db
      .insert(webhooks)
      .values({ url: "http://127.0.0.1:9/hires", events: ["hire.created", "hire.updated", "hire.started", "hire.completed", "hire.no_show", "hire.cancelled"], secretEncrypted: sealWebhookSecret(newWebhookSecret()) })
      .returning();
    const deliveries = async (event: string, hireId: string) =>
      (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, hook.id))).filter((d) => d.event === event && d.payload.hire_id === hireId);
    const apply = async (label: string) => {
      const c = await call(admin, "createCandidate", { body: { job_id: hireJobId, full_name: `Hire ${label} ${suffix}`, email: `hire-${label}-${suffix}@example.com` } });
      return { applicationId: c.body.application_id as string, candidateId: c.body.candidate.id as string };
    };
    const hiredCount = async () => {
      const report = await call(admin, "getReport", { params: { table: "jobs" }, query: { period: "all" } });
      const row = report.body.rows.find((r: unknown[]) => JSON.stringify(r[0]).includes(`Hire Job ${suffix}`));
      expect(row, `jobs report lists Hire Job ${suffix}: ${JSON.stringify(report.body.rows).slice(0, 300)}`).toBeTruthy();
      return row[report.body.head.indexOf("Hired")] as number;
    };
    const setStatus = (applicationId: string, status: string) => call(admin, "setApplicationStatus", { params: { id: applicationId }, body: { status } });
    try {
      // 1. Hiring with no details: one hire, pending, prefilled from the job, missing fields flagged.
      const skipped = await apply("skipped");
      expect((await call(admin, "listHires", { query: { job_id: hireJobId } })).body.data).toHaveLength(0);
      expect((await setStatus(skipped.applicationId, "hired")).body.status).toBe("hired");
      const listed = await call(admin, "listHires", { query: { job_id: hireJobId } });
      expect(listed.body.data).toHaveLength(1);
      const first = listed.body.data[0];
      expect(first).toMatchObject({
        application_id: skipped.applicationId, status: "pending", department: "Platform", location: "Austin", start_date: null,
        full_name: `Hire skipped ${suffix}`, contact_email: `hire-skipped-${suffix}@example.com`, job_title: `Hire Job ${suffix}`,
      });
      expect(first.missing_fields).toEqual(expect.arrayContaining(["start_date", "manager_user_id", "hire_type"]));
      const created = await deliveries("hire.created", first.id);
      expect(created.length).toBe(1);
      // The payload is exactly the design doc's list: ids, enums, dates, and the department label.
      expect(Object.keys(created[0].payload).sort()).toEqual(["application_id", "candidate_id", "department", "hire_id", "hire_type", "job_id", "manager_user_id", "start_date", "status", "work_arrangement"]);
      expect(JSON.stringify(created[0].payload)).not.toContain("@example.com");
      const incomplete = await call(admin, "listHires", { query: { job_id: hireJobId, incomplete: "true" } });
      expect(incomplete.body.data.map((h: { id: string }) => h.id)).toEqual([first.id]);

      // 2. Repeating it changes nothing. Un-hiring is refused while the hire is open; once it is cancelled the
      //    application can be reopened, and hiring it again returns the same record with no new event.
      expect((await setStatus(skipped.applicationId, "hired")).status).toBe(409);
      const refused = await setStatus(skipped.applicationId, "active");
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain("Cancel the hire first");
      expect((await call(admin, "setApplicationStatus", { params: { id: skipped.applicationId }, body: { status: "withdrawn", reason: "Changed their mind" } })).status).toBe(409);
      expect((await call(admin, "getApplication", { params: { id: skipped.applicationId } })).body.status).toBe("hired");
      expect((await call(admin, "cancelHire", { params: { id: first.id }, body: {} })).status).toBe(400);
      expect((await call(admin, "cancelHire", { params: { id: first.id }, body: { reason_code: "because" } })).status).toBe(400);
      const hiredBefore = await hiredCount();
      const note = "Private staff note about why";
      const cancelled = await call(admin, "cancelHire", { params: { id: first.id }, body: { reason_code: "withdrew", note } });
      expect(cancelled.body).toMatchObject({ status: "cancelled", cancel_reason_code: "withdrew", cancel_note: note });
      expect(cancelled.body.cancelled_at).toBeTruthy();
      await denied("cancelHire", { params: { id: first.id }, body: { reason_code: "other" } });
      const cancelEvent = await deliveries("hire.cancelled", first.id);
      expect(cancelEvent.length).toBe(1);
      expect(cancelEvent[0].payload).toEqual({ hire_id: first.id, application_id: skipped.applicationId, candidate_id: skipped.candidateId, job_id: hireJobId, reason_code: "withdrew" });
      expect(JSON.stringify(cancelEvent[0].payload)).not.toContain(note);
      // Cancelling a hire never un-hires: the application is still hired and the reports count it the same.
      expect((await call(admin, "getApplication", { params: { id: skipped.applicationId } })).body.status).toBe("hired");
      expect(await hiredCount()).toBe(hiredBefore);
      expect((await call(admin, "cancelHire", { params: { id: first.id }, body: { reason_code: "other" } })).status).toBe(409);
      expect((await setStatus(skipped.applicationId, "active")).status).toBe(200);
      expect((await setStatus(skipped.applicationId, "hired")).status).toBe(200);
      expect(await db.select().from(hires).where(eq(hires.applicationId, skipped.applicationId))).toHaveLength(1);
      expect((await call(admin, "getHire", { params: { id: first.id } })).body.status).toBe("cancelled");
      expect((await deliveries("hire.created", first.id)).length).toBe(1);

      // 3. Hiring with details creates a complete hire.
      const full = await apply("full");
      const withDetails = await call(admin, "setApplicationStatus", {
        params: { id: full.applicationId },
        body: { status: "hired", hire: { start_date: "2031-01-06", manager_user_id: people.recruiter.id, hire_type: "full_time", department: "Operations", location: "Remote" } },
      });
      expect(withDetails.status).toBe(200);
      const [secondHire] = (await call(admin, "listHires", { query: { job_id: hireJobId, status: "pending", limit: "1" } })).body.data;
      expect(secondHire).toMatchObject({ application_id: full.applicationId, start_date: "2031-01-06", manager_user_id: people.recruiter.id, hire_type: "full_time", department: "Operations", missing_fields: [] });
      expect((await call(admin, "setApplicationStatus", { params: { id: (await apply("bad")).applicationId }, body: { status: "hired", hire: { start_date: "2031-02-30" } } })).status).toBe(400);
      expect((await call(admin, "setApplicationStatus", { params: { id: (await apply("badtype")).applicationId }, body: { status: "hired", hire: { hire_type: "contractor" } } })).status).toBe(400);

      // 3b. Hiring never blocks: an unknown or deactivated manager is dropped and flagged, not a 500.
      const [recruiterRow] = await db.select({ roleId: users.roleId }).from(users).where(eq(users.id, people.recruiter.id));
      const [gone] = await db.insert(users).values({ email: `hire-gone-${suffix}@example.com`, name: `Gone Manager ${suffix}`, roleId: recruiterRow.roleId, active: false }).returning({ id: users.id });
      try {
        for (const [label, managerId] of [["unknown", randomUUID()], ["inactive", gone.id]] as const) {
          const applied = await apply(`mgr-${label}`);
          const res = await call(admin, "setApplicationStatus", { params: { id: applied.applicationId }, body: { status: "hired", hire: { manager_user_id: managerId, start_date: "2031-05-05" } } });
          expect(res.status, label).toBe(200);
          const [row] = await db.select().from(hires).where(eq(hires.applicationId, applied.applicationId));
          expect(row, label).toMatchObject({ managerUserId: null, startDate: "2031-05-05", status: "pending" });
          const view = await call(admin, "getHire", { params: { id: row.id } });
          expect(view.body.missing_fields, label).toContain("manager_user_id");
        }
      } finally {
        await db.delete(users).where(eq(users.id, gone.id)).catch(() => undefined);
      }

      // 4. Creating by hand: only for an application that is hired and has no hire.
      const active = await apply("active");
      expect((await call(admin, "createHire", { body: { application_id: active.applicationId } })).status).toBe(409);
      expect((await call(admin, "createHire", { body: { application_id: skipped.applicationId } })).status).toBe(409);
      await db.delete(hires).where(eq(hires.applicationId, full.applicationId));
      const recreated = await call(admin, "createHire", { body: { application_id: full.applicationId, start_date: "2031-03-03" } });
      expect(recreated.status).toBe(201);
      expect(recreated.body).toMatchObject({ start_date: "2031-03-03", department: "Platform" });
      await denied("createHire", { body: { application_id: full.applicationId } });

      // 5. Reading, updating, Day 1, and the timeline.
      expect((await call(admin, "getHire", { params: { id: first.id } })).body.id).toBe(first.id);
      expect((await call(admin, "getHire", { params: { id: "not-a-uuid" } })).status).toBe(404);
      await denied("getHire", { params: { id: first.id } });
      await denied("listHires");
      const target = recreated.body.id as string;
      const patched = await call(recruiter, "updateHire", { params: { id: target }, body: { start_date: "2031-02-03", hire_type: "contract", preferred_name: "Pat" } });
      expect(patched.body).toMatchObject({ start_date: "2031-02-03", hire_type: "contract", preferred_name: "Pat" });
      expect((await call(admin, "updateHire", { params: { id: target }, body: { start_date: "2031-13-01" } })).status).toBe(400);
      expect((await call(admin, "updateHire", { params: { id: target }, body: { surprise: 1 } })).status).toBe(400);
      expect((await call(admin, "updateHire", { params: { id: target }, body: { manager_user_id: randomUUID() } })).status).toBe(400);
      await denied("updateHire", { params: { id: target }, body: { department: "x" } });
      const updates = await deliveries("hire.updated", target);
      expect(updates.length).toBe(1);
      expect(updates[0].payload).toMatchObject({ hire_id: target, changed: ["start_date", "hire_type", "preferred_name"], start_date: "2031-02-03", previous_start_date: "2031-03-03" });
      expect(JSON.stringify(updates[0].payload)).not.toContain("Pat");

      expect((await call(admin, "startHire", { params: { id: target } })).body).toMatchObject({ status: "active" });
      await denied("startHire", { params: { id: target } });
      const started = await deliveries("hire.started", target);
      expect(started.length).toBe(1);
      expect(started[0].payload).toMatchObject({ hire_id: target, application_id: full.applicationId, start_date: "2031-02-03", via: "api" });
      expect((await call(admin, "getHire", { params: { id: target } })).body.started_at).toBeTruthy();
      expect((await call(admin, "startHire", { params: { id: target } })).status).toBe(409);
      expect((await call(admin, "cancelHire", { params: { id: target }, body: { reason_code: "other" } })).status).toBe(409);
      const timeline = await call(admin, "listHireEvents", { params: { id: target } });
      expect(timeline.body.data.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(["hire.created", "hire.updated", "hire.started"]));
      expect(JSON.stringify(timeline.body.data)).not.toContain("Pat");
      await denied("listHireEvents", { params: { id: target } });

      // 5b. A completed hire can no longer be edited.
      await db.update(hires).set({ status: "completed", completedAt: new Date() }).where(eq(hires.id, target));
      expect((await call(admin, "updateHire", { params: { id: target }, body: { department: "Late edit" } })).status).toBe(409);
      expect((await db.select().from(hires).where(eq(hires.id, target)))[0].department).not.toBe("Late edit");

      const audit = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(80);
      const actions = audit.filter((a) => a.data.hire_id === first.id || a.data.hire_id === target).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(["hire_created", "hire_updated", "hire_status_changed", "hire_cancelled"]));
      expect(JSON.stringify(audit.filter((a) => a.action.startsWith("hire_")).map((a) => a.data))).not.toContain("@example.com");
      expect(JSON.stringify(audit.filter((a) => a.action.startsWith("hire_")).map((a) => a.data))).not.toContain(note);

      // 6. Roles: an interviewer key (even with every scope) can't use hires, and the role limit holds.
      for (const name of ["listHires", "getHire", "startHire", "cancelHire", "updateHire", "createHire", "listHireEvents"] as const) {
        const body = name === "cancelHire" ? { reason_code: "other" } : name === "createHire" ? { application_id: first.application_id } : name === "updateHire" ? { department: "x" } : undefined;
        const res = await call(overscoped, name, body ? { params: { id: first.id }, body } : { params: { id: first.id } });
        expect(res.status, name).toBe(403);
        expect(res.body.error.code).toBe("forbidden");
      }
      expect((await call(interviewer, "listHires")).body.error.code).toBe("missing_scope");

      // 7. Confidential jobs: a hire is visible only to people who can see the job.
      const secret = await call(admin, "createJob", { body: { title: `Secret Hire Job ${suffix}`, status: "open" } });
      await db.update(jobs).set({ confidential: true }).where(eq(jobs.id, secret.body.id));
      const secretCandidate = await call(admin, "createCandidate", { body: { job_id: secret.body.id, full_name: `Secret Hire ${suffix}`, email: `secret-hire-${suffix}@example.com` } });
      await call(admin, "setApplicationStatus", { params: { id: secretCandidate.body.application_id }, body: { status: "hired" } });
      const secretHire = (await call(admin, "listHires", { query: { job_id: secret.body.id } })).body.data[0];
      expect(secretHire).toBeTruthy();
      expect((await call(recruiter, "listHires", { query: { limit: "100" } })).body.data.map((h: { id: string }) => h.id)).not.toContain(secretHire.id);
      expect((await call(recruiter, "getHire", { params: { id: secretHire.id } })).status).toBe(404);
      expect((await call(recruiter, "updateHire", { params: { id: secretHire.id }, body: { department: "x" } })).status).toBe(404);
      expect((await call(recruiter, "startHire", { params: { id: secretHire.id } })).status).toBe(404);
      expect((await call(recruiter, "listHireEvents", { params: { id: secretHire.id } })).status).toBe(404);
      await db.insert(jobTeam).values({ jobId: secret.body.id, userId: people.recruiter.id, teamRole: "recruiter" });
      expect((await call(recruiter, "getHire", { params: { id: secretHire.id } })).status).toBe(200);
      await db.delete(jobTeam).where(and(eq(jobTeam.jobId, secret.body.id), eq(jobTeam.userId, people.recruiter.id)));
      expect((await call(recruiter, "getHire", { params: { id: secretHire.id } })).status).toBe(404);
    } finally {
      await db.delete(webhooks).where(eq(webhooks.id, hook.id));
    }
  });

  await test.step("agencies: admin-only CRUD, settings, job grants, invites, and keys (#359)", async () => {
    const createdAgency = await call(admin, "createAgency", {
      body: { name: `API Coverage Agency ${suffix}`, fee_basis: "percentage", fee_rate: 18 },
    });
    expect(createdAgency.status).toBe(201);
    const agencyId: string = createdAgency.body.id;
    try {
      await denied("createAgency", { body: { name: "Denied Agency" } });

      expect((await call(admin, "listAgencies")).status).toBe(200);
      await denied("listAgencies");

      expect((await call(admin, "getAgency", { params: { id: agencyId } })).status).toBe(200);
      await denied("getAgency", { params: { id: agencyId } });

      expect((await call(admin, "updateAgency", { params: { id: agencyId }, body: { fee_rate: 20 } })).status).toBe(200);
      await denied("updateAgency", { params: { id: agencyId }, body: { fee_rate: 20 } });

      expect((await call(admin, "getAgencySettings")).status).toBe(200);
      await denied("getAgencySettings");

      expect((await call(admin, "updateAgencySettings", { body: { ownership_days: 90 } })).status).toBe(200);
      await denied("updateAgencySettings", { body: { ownership_days: 90 } });

      expect((await call(admin, "assignAgencyJob", { params: { id: agencyId }, body: { job_id: jobId } })).status).toBe(201);
      await denied("assignAgencyJob", { params: { id: agencyId }, body: { job_id: jobId } });

      expect((await call(admin, "revokeAgencyJob", { params: { id: agencyId, jobId } })).status).toBe(200);
      await denied("revokeAgencyJob", { params: { id: agencyId, jobId } });

      expect(
        (await call(admin, "inviteAgencyRecruiter", {
          params: { id: agencyId },
          body: { email: `api-cov-${suffix}@agency.example.test`, name: "Cov Recruiter" },
        })).status,
      ).toBe(201);
      await denied("inviteAgencyRecruiter", {
        params: { id: agencyId },
        body: { email: `api-cov-denied-${suffix}@agency.example.test` },
      });

      const [rec] = await db
        .insert(agencyRecruiters)
        .values({ agencyId, email: `api-cov-active-${suffix}@agency.example.test`, active: true })
        .returning({ id: agencyRecruiters.id });

      expect(
        (await call(admin, "updateAgencyRecruiter", {
          params: { id: agencyId, recruiterId: rec.id },
          body: { active: true },
        })).status,
      ).toBe(200);
      await denied("updateAgencyRecruiter", {
        params: { id: agencyId, recruiterId: rec.id },
        body: { active: false },
      });

      const createdKey = await call(admin, "createAgencyApiKey", {
        params: { id: agencyId, recruiterId: rec.id },
        body: { name: "Coverage Key" },
      });
      expect(createdKey.status).toBe(201);
      await denied("createAgencyApiKey", {
        params: { id: agencyId, recruiterId: rec.id },
        body: { name: "Denied Key" },
      });

      expect(
        (await call(admin, "revokeAgencyApiKey", {
          params: { id: agencyId, recruiterId: rec.id, keyId: createdKey.body.id },
        })).status,
      ).toBe(200);
      await denied("revokeAgencyApiKey", {
        params: { id: agencyId, recruiterId: rec.id, keyId: createdKey.body.id },
      });
    } finally {
      await db.delete(agencies).where(eq(agencies.id, agencyId));
    }
  });

  await test.step("workflow rules are listed read-only, without secrets, and hide confidential jobs", async () => {
    const secretUrl = `https://hooks.example/${suffix}?key=supersecret`;
    const secretEmail = `leak-${suffix}@secret.example`;
    const templateBody = `BODY_SECRET_${suffix}`;
    const webhookId = randomUUID();
    const [template] = await db.insert(emailTemplates).values({
      name: `WF template ${suffix}`, subject: "Hello", body: templateBody, bodyHtml: `<p>${templateBody}</p>`,
    }).returning();
    const [confJob] = await db.insert(jobs).values({
      slug: `wf-conf-${suffix}`, title: `Confidential WF ${suffix}`, status: "open", confidential: true, createdBy: people.admin.id,
    }).returning();
    const [role] = await db.insert(roles).values({
      key: `custom_wfapi_${suffix}`,
      name: `WF API ${suffix}`,
      description: "Settings without confidential jobs",
      permissions: ["settings.manage", "jobs.view", "jobs.view_all"],
      isSystem: false,
    }).returning();
    const [limited] = await db.insert(users).values({
      email: `wf-limited-${suffix}@example.com`, name: `WF Limited ${suffix}`, roleId: role.id, passwordHash: "x",
    }).returning();
    const limitedKey = (await key(limited.id, ["workflow:read"])).key;
    const ruleIds: string[] = [];
    try {
      const insertRule = async (values: { name: string; jobId: string; enabled: boolean; definition: unknown }) => {
        const [rule] = await db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('pennyats.actor_id', ${people.admin.id}, true)`);
          return tx.insert(workflowRules).values(values).returning();
        });
        ruleIds.push(rule.id);
        return rule;
      };
      const open = await insertRule({
        name: `WF A ${suffix}`,
        jobId,
        enabled: true,
        definition: {
          trigger: "stage.entered",
          conditions: { source: secretEmail, tag: `onsite-${suffix}` },
          actions: [
            { type: "tag", tag: "onsite-ready" },
            { type: "email", templateId: template.id, recipient: "hiring_manager", allowRejected: false },
            { type: "webhook", webhookId },
            { type: "assign_interviewer", userId: people.admin.id },
          ],
        },
      });
      await insertRule({
        name: `WF B ${suffix}`,
        jobId,
        enabled: false,
        definition: { trigger: "application.received", conditions: {}, actions: [{ type: "tag", tag: "second" }] },
      });
      await insertRule({
        name: `WF C ${suffix}`,
        jobId,
        enabled: false,
        definition: { trigger: "application.hired", conditions: {}, actions: [{ type: "tag", tag: "third" }] },
      });
      const poisoned = await insertRule({
        name: `WF poison ${suffix}`,
        jobId,
        enabled: false,
        definition: { trigger: "stage.entered", conditions: {}, actions: [{ type: "webhook", webhookId, url: secretUrl, body: templateBody }] },
      });
      const secret = await insertRule({
        name: `WF secret ${suffix}`,
        jobId: confJob.id,
        enabled: true,
        definition: { trigger: "stage.entered", conditions: {}, actions: [{ type: "tag", tag: "exec" }] },
      });

      const listed = await call(admin, "listWorkflowRules", { query: { limit: "100" } });
      expect(listed.status).toBe(200);
      const dumped = JSON.stringify(listed.body);
      for (const hidden of [secretUrl, secretEmail, templateBody, webhookId, "admin@example.com"]) {
        expect(dumped, hidden).not.toContain(hidden);
      }
      const openRow = listed.body.data.find((rule: { id: string }) => rule.id === open.id);
      expect(openRow).toMatchObject({ enabled: true, scope: "job", job_id: jobId, trigger: "stage.entered", confidential: false });
      expect(openRow.conditions.source).toBeNull();
      expect(openRow.conditions.tag).toBe(`onsite-${suffix}`);
      expect(openRow.actions.map((action: { type: string }) => action.type)).toEqual(["tag", "email", "webhook", "assign_interviewer"]);
      expect(openRow.actions[1].summary).toContain(`WF template ${suffix}`);
      expect(openRow.actions[2].summary).toBe("Call a configured webhook");
      expect(openRow.actions[3].summary.startsWith("Assign ")).toBe(true);
      const poisonRow = listed.body.data.find((rule: { id: string }) => rule.id === poisoned.id);
      expect(poisonRow.trigger).toBe("unavailable");
      expect(poisonRow.actions).toEqual([]);
      const secretRow = listed.body.data.find((rule: { id: string }) => rule.id === secret.id);
      expect(secretRow.job_title).toBe(`Confidential WF ${suffix}`);
      expect(secretRow.confidential).toBe(true);

      const narrowed = await call(limitedKey, "listWorkflowRules", { query: { limit: "100" } });
      expect(narrowed.status).toBe(200);
      const narrowedIds = narrowed.body.data.map((rule: { id: string }) => rule.id);
      expect(narrowedIds).toContain(open.id);
      expect(narrowedIds).not.toContain(secret.id);
      expect(JSON.stringify(narrowed.body)).not.toContain(`Confidential WF ${suffix}`);

      expect((await call(overscoped, "listWorkflowRules")).body.error.code).toBe("forbidden");
      await denied("listWorkflowRules");

      const names = ["WF A", "WF B", "WF C"];
      const ordered = names.map((name) => listed.body.data.find((rule: { name: string }) => rule.name.startsWith(`${name} `))?.name);
      expect(ordered).toEqual(names.map((name) => `${name} ${suffix}`));
      const seen = new Set<string>();
      let cursor: string | null = null;
      for (let i = 0; i < 100 && (cursor || i === 0); i++) {
        const next = await call(admin, "listWorkflowRules", { query: { limit: "1", ...(cursor ? { cursor } : {}) } });
        expect(next.body.data.length).toBeLessThanOrEqual(1);
        if (next.body.data[0]) {
          expect(seen.has(next.body.data[0].id)).toBe(false);
          seen.add(next.body.data[0].id);
        }
        cursor = next.body.next_cursor;
        if (!cursor) break;
      }
      expect(seen.has(open.id)).toBe(true);
      expect(seen.has(secret.id)).toBe(true);
    } finally {
      if (ruleIds.length) await db.delete(workflowRules).where(inArray(workflowRules.id, ruleIds));
      await db.delete(emailTemplates).where(eq(emailTemplates.id, template.id));
      await db.delete(jobs).where(eq(jobs.id, confJob.id));
      await db.delete(users).where(eq(users.id, limited.id));
      await db.delete(roles).where(eq(roles.id, role.id));
    }
  });

  await test.step("job rediscovery endpoint coverage", async () => {
    expect((await call(admin, "listJobRediscovery", { params: { id: jobId } })).status).toBe(200);
    await denied("listJobRediscovery", { params: { id: jobId } });
  });

  await test.step("every endpoint was called with an allowed and a denied key", async () => {
    const missing = [...coverage].filter(([name, seen]) => name !== "me" && (!seen.has("allowed") || !seen.has("denied")));
    expect(missing.map(([name, seen]) => `${name}: ${[...seen].join("+") || "none"}`)).toEqual([]);
  });
});

test("confidential jobs: only the hiring team sees them, and team changes apply on the next request (#96)", async ({ request }) => {
  const call = apiClient(request, coverage);
  const title = `Confidential ${suffix}`;
  const created = await call(admin, "createJob", { body: { title, status: "open" } });
  expect(created.status).toBe(201);
  const jobId: string = created.body.id;
  await db.update(jobs).set({ confidential: true }).where(eq(jobs.id, jobId));
  const candidate = await call(admin, "createCandidate", {
    body: { job_id: jobId, full_name: `Confidential Candidate ${suffix}`, email: `confidential-${suffix}@example.com` },
  });
  expect(candidate.status).toBe(201);
  const candidateId: string = candidate.body.candidate.id;
  const jobsReport = async (k: string) => JSON.stringify((await call(k, "getReport", { params: { table: "jobs" }, query: { period: "all" } })).body.rows);

  await test.step("a recruiter who is not on the team can't load it, its candidate, or see it in lists and reports", async () => {
    expect((await call(recruiter, "getJob", { params: { id: jobId } })).status).toBe(404);
    expect((await call(recruiter, "updateJob", { params: { id: jobId }, body: { department: "x" } })).status).toBe(404);
    const list = await call(recruiter, "listJobs", { query: { limit: "100" } });
    expect(list.body.data.map((j: { id: string }) => j.id)).not.toContain(jobId);
    expect((await call(recruiter, "getCandidate", { params: { id: candidateId } })).status).toBe(404);
    const search = await call(recruiter, "listCandidates", { query: { q: `"confidential-${suffix}@example.com"` } });
    expect(search.body.data).toHaveLength(0);
    expect(await jobsReport(recruiter)).not.toContain(title);
  });

  await test.step("admins (jobs.view_confidential) see it", async () => {
    expect((await call(admin, "getJob", { params: { id: jobId } })).status).toBe(200);
    expect(await jobsReport(admin)).toContain(title);
  });

  await test.step("joining the hiring team takes effect on the next request, and leaving it does too", async () => {
    await db.insert(jobTeam).values({ jobId, userId: people.recruiter.id, teamRole: "viewer" });
    expect((await call(recruiter, "getJob", { params: { id: jobId } })).status).toBe(200);
    expect((await call(recruiter, "getCandidate", { params: { id: candidateId } })).status).toBe(200);
    await db.delete(jobTeam).where(and(eq(jobTeam.jobId, jobId), eq(jobTeam.userId, people.recruiter.id)));
    expect((await call(recruiter, "getJob", { params: { id: jobId } })).status).toBe(404);
  });
});

test("API output carries no pay or phone screen notes (#97)", async ({ request }) => {
  const call = apiClient(request, coverage);
  const list = await call(admin, "listJobs", { query: { limit: "5" } });
  const job = await call(admin, "getJob", { params: { id: list.body.data[0].id } });
  const keys = JSON.stringify(Object.keys(job.body));
  expect(keys).not.toMatch(/comp|equity|salary/i);
  const app = await call(admin, "listApplications", { query: { job_id: list.body.data[0].id, limit: "1" } });
  if (app.body.data?.[0]) {
    const one = await call(admin, "getApplication", { params: { id: app.body.data[0].id } });
    expect(JSON.stringify(one.body)).not.toMatch(/phone_screen/i);
  }
});
