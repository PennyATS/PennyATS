/**
 * Candidate integrity (#215), against a live Postgres with the migration applied and the seed run.
 * All data is synthetic. The data-layer tests call the adapter directly; the hook tests drive the
 * real apply form, the CSV import, and the add-candidate form in a browser.
 */
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, getTableColumns, inArray } from "drizzle-orm";
import {
  activity,
  applications,
  auditLog,
  candidateDocumentFingerprints,
  candidateEmailVerifications,
  candidates,
  createDb,
  emails,
  integrityCheckRuns,
  integrityFindingEvidence,
  integrityFindings,
  integrityReviews,
  integritySubmissionEvents,
  jobs,
  settings,
  stages,
  users,
} from "@pennyats/db";
import { runRules, type EngineResult } from "@pennyats/integrity";
import { expect, test, type Page } from "@playwright/test";
import {
  loadCandidateIntegrity,
  purgeExpiredSubmissionEvents,
  recheckIntegrity,
  recordResumeFingerprint,
  recordSubmissionEvent,
  reviewFinding,
  runIntegrityCheck,
  saveIntegrityConfig,
  INTEGRITY_SETTINGS_KEY,
} from "../../src/lib/integrity";
import { persistRun, recordFailedRun } from "../../src/lib/integrity/persist";
import { createLookup } from "../../src/lib/integrity/lookup";
import { loadSubject } from "../../src/lib/integrity/subject";
import { asSystem } from "../../src/lib/db-context";
import {
  confirmEmailVerification,
  EMAIL_VERIFICATION_SETTINGS_KEY,
  hashVerificationToken,
  requestEmailVerification,
  sendEmailVerification,
} from "../../src/lib/email-verification";
import { permissionsForRole, type Permission, type Role } from "../../src/lib/permissions";
import { deleteCandidates, exportCandidate } from "../../src/lib/privacy";

test.describe.configure({ mode: "serial" });

const db = createDb(process.env.TEST_DATABASE_URL);
const suffix = randomUUID().slice(0, 8);
const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join("");

/** Synthetic phone numbers in two spellings that normalize to the same key. */
// Fresh numbers for every test, so records left over from one test never match another.
let local = "";
let phoneA = "";
let phoneB = "";
test.beforeEach(() => {
  local = `9${digits(9)}`;
  phoneA = `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
  phoneB = `+1 ${local.slice(0, 3)}.${local.slice(3, 6)}.${local.slice(6)} ext. 12`;
});

const createdCandidates: string[] = [];
const createdJobs: string[] = [];

type Viewer = { id: string; role: Role; permissions: readonly Permission[]; jobPermissions: Record<string, never> };
const viewer = (role: Role): Viewer => ({ id: randomUUID(), role, permissions: permissionsForRole(role), jobPermissions: {} });

async function makeJob(opts: { confidential?: boolean } = {}) {
  const [job] = await db
    .insert(jobs)
    .values({ title: `Integrity ${suffix}`, slug: `integrity-${randomUUID()}`, status: "open", confidential: opts.confidential ?? false })
    .returning({ id: jobs.id });
  const [stage] = await db.insert(stages).values({ jobId: job.id, name: "Applied", position: 0 }).returning({ id: stages.id });
  createdJobs.push(job.id);
  return { id: job.id, stageId: stage.id };
}

async function makeCandidate(fields: { name?: string; phone?: string | null; linkedinUrl?: string | null; job?: { id: string; stageId: string } }) {
  const [c] = await db
    .insert(candidates)
    .values({
      fullName: fields.name ?? `Synthetic Person ${randomUUID().slice(0, 6)}`,
      email: `integrity-${randomUUID()}@example.com`,
      phone: fields.phone ?? null,
      linkedinUrl: fields.linkedinUrl ?? null,
    })
    .returning({ id: candidates.id, fullName: candidates.fullName });
  createdCandidates.push(c.id);
  let applicationId: string | null = null;
  if (fields.job) {
    const [a] = await db
      .insert(applications)
      .values({ candidateId: c.id, jobId: fields.job.id, stageId: fields.job.stageId })
      .returning({ id: applications.id });
    applicationId = a.id;
  }
  return { id: c.id, name: c.fullName, applicationId };
}

const findingsFor = (candidateId: string) => db.select().from(integrityFindings).where(eq(integrityFindings.candidateId, candidateId));
const runsFor = (candidateId: string) => db.select().from(integrityCheckRuns).where(eq(integrityCheckRuns.candidateId, candidateId));
const evidenceFor = async (candidateId: string) => {
  const f = await findingsFor(candidateId);
  return f.length ? db.select().from(integrityFindingEvidence).where(inArray(integrityFindingEvidence.findingId, f.map((x) => x.id))) : [];
};

test.afterAll(async () => {
  if (createdCandidates.length) await db.delete(candidates).where(inArray(candidates.id, createdCandidates));
  if (createdJobs.length) await db.delete(jobs).where(inArray(jobs.id, createdJobs));
  await db.delete(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
});

test("rerunning a check is idempotent: same findings, same evidence, last_seen_at moves", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ phone: phoneA, linkedinUrl: `https://www.linkedin.com/in/shared-${suffix}`, job });
  const b = await makeCandidate({ phone: phoneB, linkedinUrl: `linkedin.com/in/Shared-${suffix}/?utm=1`, job });

  const first = await runIntegrityCheck(b.id, "apply", { applicationId: b.applicationId });
  expect(first).toMatchObject({ status: "completed", findings: 2, newFindings: 2 });
  const afterFirst = await findingsFor(b.id);
  expect(afterFirst.map((f) => f.ruleId).sort()).toEqual(["phone.shared", "profile_url.shared"]);
  // The phone match is context only; the shared profile asks for a look. Never anything stronger.
  expect(afterFirst.find((f) => f.ruleId === "phone.shared")?.severity).toBe("info");
  expect(afterFirst.find((f) => f.ruleId === "profile_url.shared")?.severity).toBe("needs_review");
  expect(afterFirst.every((f) => f.status === "open" && f.applicationId === b.applicationId)).toBe(true);
  // The other record is refreshed so the observation shows on both sides.
  expect((await findingsFor(a.id)).map((f) => f.ruleId).sort()).toEqual(["phone.shared", "profile_url.shared"]);
  const evidence = await evidenceFor(b.id);
  expect(evidence).toHaveLength(2);
  expect(evidence.every((e) => e.relatedCandidateId === a.id)).toBe(true);
  // The matched value is stored only as a short hash.
  expect(evidence.every((e) => /^[0-9a-f]{16}$/.test(e.valueHash))).toBe(true);
  expect(JSON.stringify(evidence)).not.toContain(local);

  const ids = afterFirst.map((f) => f.id).sort();
  const seen = afterFirst[0].lastSeenAt.getTime();
  await new Promise((r) => setTimeout(r, 15));
  for (let i = 0; i < 2; i++) {
    expect(await runIntegrityCheck(b.id, "manual", { actorId: null })).toMatchObject({ status: "completed", findings: 2, newFindings: 0 });
  }
  const afterRerun = await findingsFor(b.id);
  expect(afterRerun.map((f) => f.id).sort()).toEqual(ids);
  expect(afterRerun.every((f) => f.lastSeenAt.getTime() > seen)).toBe(true);
  expect(await evidenceFor(b.id)).toHaveLength(2);
  // Every run is recorded, including the repeats.
  expect((await runsFor(b.id)).length).toBe(3);
});

test("a finding no longer observed becomes not_observed, and a person's review is never overwritten", async () => {
  const job = await makeJob();
  const shared = `(9${digits(2)}) ${digits(3)}-${digits(4)}`;
  const a = await makeCandidate({ phone: shared, job });
  const b = await makeCandidate({ phone: shared, job });
  await runIntegrityCheck(b.id, "apply", { applicationId: b.applicationId });
  const [open] = await findingsFor(b.id);
  expect(open.status).toBe("open");

  // The number changes; the next check no longer observes the match.
  await db.update(candidates).set({ phone: null }).where(eq(candidates.id, b.id));
  await runIntegrityCheck(b.id, "manual");
  expect((await findingsFor(b.id))[0].status).toBe("not_observed");
  expect((await findingsFor(a.id))[0].status).toBe("not_observed");

  // Put it back: seen again, so it reopens (same key, same row).
  await db.update(candidates).set({ phone: shared }).where(eq(candidates.id, b.id));
  await runIntegrityCheck(b.id, "manual");
  const [reopened] = await findingsFor(b.id);
  expect(reopened.id).toBe(open.id);
  expect(reopened.status).toBe("open");

  // A reviewed finding that stops being observed keeps the person's decision.
  const [reviewerUser] = await db.select({ id: users.id }).from(users).limit(1);
  expect(await reviewFinding({ ...viewer("recruiter"), id: reviewerUser.id }, open.id, { action: "dismissed", note: "Same household", rememberPair: true })).toEqual({ ok: true });
  await db.update(candidates).set({ phone: null }).where(eq(candidates.id, b.id));
  await runIntegrityCheck(b.id, "manual");
  expect((await findingsFor(b.id))[0].status).toBe("dismissed");
});

test("a rule that errors is recorded as a partial or failed run, never clean, and its findings are left alone", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ phone: phoneA, job });
  const b = await makeCandidate({ phone: phoneB, job });
  await runIntegrityCheck(b.id, "apply", { applicationId: b.applicationId });
  const before = await findingsFor(b.id);
  expect(before).toHaveLength(1);
  const subject = (await asSystem(() => loadSubject(b.id)))!;
  const ranRules = [{ id: "phone.shared", version: 1 }, { id: "profile_url.shared", version: 1 }];

  const partial: EngineResult = { findings: [], errors: [{ ruleId: "phone.shared", code: "rule_failed" }], ranRuleIds: ["phone.shared", "profile_url.shared"] };
  const p = await asSystem(() => persistRun({ subject, trigger: "manual", result: partial, ranRules, startedAt: new Date(), actorId: null }));
  expect(p).toMatchObject({ status: "partial", errorCode: "rule_failed" });
  // The phone rule could not run, so its finding must not be marked "not observed".
  expect((await findingsFor(b.id))[0].status).toBe("open");

  const failed: EngineResult = { findings: [], errors: ranRules.map((r) => ({ ruleId: r.id, code: "rule_failed" as const })), ranRuleIds: ranRules.map((r) => r.id) };
  expect(await asSystem(() => persistRun({ subject, trigger: "manual", result: failed, ranRules, startedAt: new Date(), actorId: null }))).toMatchObject({ status: "failed" });

  await asSystem(() => recordFailedRun({ candidateId: b.id, trigger: "apply", ruleSet: "phone.shared@1", startedAt: new Date(), actorId: null }));
  const runs = await runsFor(b.id);
  expect(runs.filter((r) => r.status !== "completed").map((r) => `${r.status}:${r.errorCode}`).sort()).toEqual(["failed:rule_failed", "failed:run_failed", "partial:rule_failed"]);
  // Error text is never stored, only the code.
  expect(JSON.stringify(runs)).not.toMatch(/Error|stack|at /);

  // The viewer-facing state says the check did not fully run.
  const view = await loadCandidateIntegrity(viewer("admin"), b.id);
  expect(view).toMatchObject({ ok: true, lastRunIncomplete: true });
  void a;
});

test("a check never throws into its caller, even when the candidate is gone", async () => {
  await expect(runIntegrityCheck(randomUUID(), "apply")).resolves.toBeNull();
  // A rule that throws is reported by the engine rather than propagated.
  const result = await runRules(
    { candidateId: "x", fullName: "X", email: null, phone: "2065550142", profileUrl: null },
    {
      findByPhoneKey: async () => { throw new Error("boom"); },
      findByProfileUrlKey: async () => [],
      findByDocumentHash: async () => [],
      findByNameKey: async () => [],
      findByEmailAliasKey: async () => [],
      countSubmissions: async () => ({ byCandidate: 0, byNetwork: 0 }),
    },
  );
  expect(result.errors).toEqual([{ ruleId: "phone.shared", code: "rule_failed" }]);
});

test("permissions: view, review, recheck, and configure are denied to roles without them", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ phone: phoneA, job });
  const b = await makeCandidate({ phone: phoneB, job });
  await runIntegrityCheck(b.id, "apply", { applicationId: b.applicationId });
  const [finding] = await findingsFor(b.id);

  for (const role of ["interviewer", "executive", "coordinator", "hiring_manager"] as const) {
    const v = viewer(role);
    // Hiring managers can see observations by default (#216), but only on their own jobs' candidates.
    expect(await loadCandidateIntegrity(v, b.id), `${role} view`).toEqual({ ok: false, reason: role === "hiring_manager" ? "not_found" : "forbidden" });
    expect(await reviewFinding(v, finding.id, { action: "reviewed" }), `${role} review`).toEqual({ ok: false, reason: "forbidden" });
    expect(await recheckIntegrity(v, b.id), `${role} recheck`).toEqual({ ok: false, reason: "forbidden" });
  }
  for (const role of ["recruiter", "ta_manager"] as const) {
    expect(await saveIntegrityConfig({ ...viewer(role) }, {}), `${role} configure`).toMatchObject({ ok: false });
  }
  expect(await loadCandidateIntegrity(viewer("recruiter"), b.id)).toMatchObject({ ok: true });
  // A real user id, so the audit entry for the manual run can be written; the run must really complete.
  const [staff] = await db.select({ id: users.id }).from(users).limit(1);
  expect(await recheckIntegrity({ ...viewer("recruiter"), id: staff.id }, b.id)).toMatchObject({ ok: true, result: { status: "completed", findings: 1 } });
  // Review state was not changed by the denied attempts.
  expect((await findingsFor(b.id))[0].status).toBe("open");
  expect(await db.select().from(integrityReviews).where(eq(integrityReviews.findingId, finding.id))).toHaveLength(0);
  void a;
});

test("related candidate identity is shown only to someone who can see that candidate", async () => {
  const open = await makeJob();
  const hidden = await makeJob({ confidential: true });
  const visibleOne = await makeCandidate({ name: `Visible Person ${suffix}`, phone: phoneA, job: open });
  const hiddenOne = await makeCandidate({ name: `Confidential Person ${suffix}`, phone: phoneB, job: hidden });
  await runIntegrityCheck(hiddenOne.id, "apply", { applicationId: hiddenOne.applicationId });

  // A recruiter sees the open job's candidate, not the confidential one.
  const recruiterView = await loadCandidateIntegrity(viewer("recruiter"), visibleOne.id);
  expect(recruiterView).toMatchObject({ ok: true });
  if (!recruiterView.ok) throw new Error("unreachable");
  expect(recruiterView.findings).toHaveLength(1);
  expect(recruiterView.findings[0].related).toEqual([{ visible: false }]);
  expect(JSON.stringify(recruiterView)).not.toContain(hiddenOne.id);
  expect(JSON.stringify(recruiterView)).not.toContain(hiddenOne.name);
  expect(await loadCandidateIntegrity(viewer("recruiter"), hiddenOne.id)).toEqual({ ok: false, reason: "not_found" });
  expect(await recheckIntegrity(viewer("recruiter"), hiddenOne.id)).toEqual({ ok: false, reason: "not_found" });

  // An admin can see both, so the name is shown.
  const adminView = await loadCandidateIntegrity(viewer("admin"), visibleOne.id);
  if (!adminView.ok) throw new Error("unreachable");
  expect(adminView.findings[0].related).toEqual([{ visible: true, candidateId: hiddenOne.id, name: hiddenOne.name }]);
});

test("reviews record the decision and audit it without the note; checks and config are audited without personal data", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ phone: phoneA, job });
  const b = await makeCandidate({ phone: phoneB, job });
  const [reviewerUser] = await db.select({ id: users.id }).from(users).limit(1);
  const reviewer = { ...viewer("recruiter"), id: reviewerUser.id };

  await recheckIntegrity(reviewer, b.id);
  const [finding] = await findingsFor(b.id);
  const note = `Same household confirmed ${suffix}`;
  expect(await reviewFinding(reviewer, finding.id, { action: "reviewed", note })).toEqual({ ok: true });
  expect((await findingsFor(b.id))[0].status).toBe("reviewed");
  expect(await reviewFinding(reviewer, finding.id, { action: "reopened" })).toEqual({ ok: true });
  expect((await findingsFor(b.id))[0].status).toBe("open");
  const reviews = await db.select().from(integrityReviews).where(eq(integrityReviews.findingId, finding.id));
  expect(reviews.map((r) => r.action).sort()).toEqual(["reopened", "reviewed"]);
  expect(reviews.find((r) => r.action === "reviewed")?.note).toBe(note);

  const entries = await db.select().from(auditLog).where(eq(auditLog.actorId, reviewerUser.id));
  const checks = entries.filter((e) => e.action === "integrity_check_run" && (e.data as { candidateId?: string }).candidateId === b.id);
  expect(checks.length).toBeGreaterThan(0);
  expect(entries.filter((e) => e.action === "integrity_finding_reviewed" && (e.data as { findingId?: string }).findingId === finding.id)).toHaveLength(2);
  // No name, phone, or note text ever reaches the audit log.
  const text = JSON.stringify(entries.filter((e) => e.action.startsWith("integrity_")));
  for (const secret of [note, a.name, b.name, local, `${suffix}@`]) expect(text).not.toContain(secret);

  const admin = { ...viewer("admin"), id: reviewerUser.id };
  expect(await saveIntegrityConfig(admin, { "phone.shared": { enabled: false }, "not.a.rule": { enabled: true } })).toEqual({ ok: true });
  const [saved] = await db.select().from(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
  expect(saved.value).toEqual({ "phone.shared": { enabled: false } });
  const [changed] = await db.select().from(auditLog).where(and(eq(auditLog.action, "integrity_config_changed"), eq(auditLog.actorId, reviewerUser.id)));
  expect(changed).toBeTruthy();
  // With the rule off, the next check does not run it.
  const run = await runIntegrityCheck(b.id, "manual");
  expect(run?.status).toBe("completed");
  const latest = (await runsFor(b.id)).sort((x, y) => y.startedAt.getTime() - x.startedAt.getTime())[0];
  expect(latest.ruleSet).toContain("profile_url.shared@1");
  expect(latest.ruleSet).not.toContain("phone.shared");
  await db.delete(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
});

test("database constraints allow only info or needs_review and known statuses; there is no score column", async () => {
  const c = await makeCandidate({});
  const base = { key: `k-${randomUUID()}`, ruleId: "phone.shared", ruleVersion: 1, candidateId: c.id, title: "t", explanation: "e" };
  await expect(db.insert(integrityFindings).values({ ...base, severity: "critical" })).rejects.toThrow();
  await expect(db.insert(integrityFindings).values({ ...base, severity: "info", status: "rejected" })).rejects.toThrow();
  await expect(db.insert(integrityFindings).values({ ...base, severity: "info" })).resolves.toBeDefined();
  // The key is unique.
  await expect(db.insert(integrityFindings).values({ ...base, severity: "info" })).rejects.toThrow();
  const columns = [integrityFindings, integrityCheckRuns, integrityReviews, integrityFindingEvidence].flatMap((t) => Object.keys(getTableColumns(t)));
  expect(columns.join(" ")).not.toMatch(/score|probab|rank|fraud|confidence/i);
});

test("deleting a candidate removes every integrity row, and the other side's evidence link with it", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ phone: phoneA, job });
  const b = await makeCandidate({ phone: phoneB, job });
  await runIntegrityCheck(b.id, "apply", { applicationId: b.applicationId });
  const [finding] = await findingsFor(a.id);
  await db.insert(integrityReviews).values({ findingId: finding.id, action: "reviewed", note: "n" });
  await db.insert(candidateDocumentFingerprints).values({ candidateId: a.id, sha256: "a".repeat(64), sizeBytes: 10 });
  await db.insert(integritySubmissionEvents).values({ candidateId: a.id, jobId: job.id, ipHash: "h" });
  const bFinding = (await findingsFor(b.id))[0];

  expect(await deleteCandidates([a.id], { actorId: null, reason: "test", action: "candidate_deleted" })).toBe(1);

  expect(await findingsFor(a.id)).toHaveLength(0);
  expect(await runsFor(a.id)).toHaveLength(0);
  expect(await db.select().from(integrityReviews).where(eq(integrityReviews.findingId, finding.id))).toHaveLength(0);
  expect(await db.select().from(integrityFindingEvidence).where(eq(integrityFindingEvidence.findingId, finding.id))).toHaveLength(0);
  expect(await db.select().from(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, a.id))).toHaveLength(0);
  expect(await db.select().from(integritySubmissionEvents).where(eq(integritySubmissionEvents.candidateId, a.id))).toHaveLength(0);
  // B's finding survives but no longer points at the deleted person; no id is left behind.
  expect(await db.select().from(integrityFindingEvidence).where(eq(integrityFindingEvidence.findingId, bFinding.id))).toHaveLength(0);
  // The next check sees there is nothing left to observe.
  await runIntegrityCheck(b.id, "manual");
  expect((await findingsFor(b.id))[0].status).toBe("not_observed");
  // The deletion's audit entry holds a count and reason only.
  const deleted = await db.select().from(auditLog).where(eq(auditLog.action, "candidate_deleted"));
  expect(JSON.stringify(deleted)).not.toContain(a.id);
});

test("submission events are purged after 90 days and not before", async () => {
  const job = await makeJob();
  const c = await makeCandidate({ job });
  const day = 24 * 60 * 60 * 1000;
  const now = new Date();
  await db.insert(integritySubmissionEvents).values([
    { candidateId: c.id, jobId: job.id, ipHash: "old", createdAt: new Date(now.getTime() - 91 * day) },
    { candidateId: c.id, jobId: job.id, ipHash: "edge", createdAt: new Date(now.getTime() - 89 * day) },
    { candidateId: c.id, jobId: job.id, ipHash: "new", createdAt: new Date(now.getTime() - day) },
  ]);
  expect(await purgeExpiredSubmissionEvents(now)).toBeGreaterThanOrEqual(1);
  const left = await db.select({ ipHash: integritySubmissionEvents.ipHash }).from(integritySubmissionEvents).where(eq(integritySubmissionEvents.candidateId, c.id));
  expect(left.map((r) => r.ipHash).sort()).toEqual(["edge", "new"]);
  const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, "integrity_events_purged")).limit(1);
  expect(entry.actorType).toBe("system");
  expect(Object.keys(entry.data).sort()).toEqual(["count", "retentionDays"]);
});

test("the candidate data export includes integrity data without exposing other people", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ name: `Export Other ${suffix}`, phone: phoneA, job });
  const b = await makeCandidate({ phone: phoneB, job });
  await runIntegrityCheck(b.id, "apply", { applicationId: b.applicationId });
  const [finding] = await findingsFor(b.id);
  await db.insert(integrityReviews).values({ findingId: finding.id, action: "dismissed", note: "export note" });
  await db.insert(candidateDocumentFingerprints).values({ candidateId: b.id, sha256: "b".repeat(64), sizeBytes: 2048 });
  await db.insert(integritySubmissionEvents).values({ candidateId: b.id, jobId: job.id, ipHash: "iphash" });

  const exported = await exportCandidate(b.id);
  expect(exported?.integrity).toBeTruthy();
  const integrity = exported!.integrity;
  expect(integrity.checkRuns.length).toBeGreaterThan(0);
  expect(integrity.findings).toHaveLength(1);
  expect(integrity.findings[0]).toMatchObject({ ruleId: "phone.shared", severity: "info", relatedRecords: 1 });
  expect(integrity.findings[0].reviews[0]).toMatchObject({ action: "dismissed", note: "export note" });
  expect(integrity.documentFingerprints).toMatchObject([{ sha256: "b".repeat(64), sizeBytes: 2048 }]);
  expect(integrity.submissionEvents).toHaveLength(1);
  const text = JSON.stringify(exported);
  expect(text).not.toContain(a.id);
  expect(text).not.toContain(a.name);
});

test("integrity checks never change an application, its stage, its rejection, or send email", async () => {
  const job = await makeJob();
  const a = await makeCandidate({ phone: phoneA, linkedinUrl: `https://github.com/same-${suffix}`, job });
  const b = await makeCandidate({ phone: phoneB, linkedinUrl: `https://github.com/same-${suffix}`, job });
  const snapshot = async () => ({
    apps: await db.select().from(applications).where(inArray(applications.candidateId, [a.id, b.id])).orderBy(asc(applications.id)),
    mail: (await db.select({ n: count() }).from(emails).where(inArray(emails.candidateId, [a.id, b.id])))[0].n,
    activity: (await db.select({ n: count() }).from(activity).where(inArray(activity.applicationId, [a.applicationId!, b.applicationId!])))[0].n,
    candidates: await db.select({ id: candidates.id, fullName: candidates.fullName, email: candidates.email, phone: candidates.phone, tags: candidates.tags }).from(candidates).where(inArray(candidates.id, [a.id, b.id])).orderBy(asc(candidates.id)),
  });
  const before = await snapshot();
  const reviewer = { ...viewer("recruiter"), id: (await db.select({ id: users.id }).from(users).limit(1))[0].id };

  for (const trigger of ["apply", "add", "import", "manual"] as const) await runIntegrityCheck(b.id, trigger, { applicationId: b.applicationId });
  const [finding] = await findingsFor(b.id);
  expect(finding).toBeTruthy();
  await reviewFinding(reviewer, finding.id, { action: "dismissed", note: "Not an issue" });
  await recheckIntegrity(reviewer, a.id);
  await createLookup().findByPhoneKey(local, a.id);

  expect(await snapshot()).toEqual(before);
  expect(before.apps.every((x) => x.status === "active" && x.rejectionReason === null)).toBe(true);
});

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
}

const checkRunsByTrigger = async (candidateId: string, trigger: string) =>
  (await db.select().from(integrityCheckRuns).where(and(eq(integrityCheckRuns.candidateId, candidateId), eq(integrityCheckRuns.trigger, trigger)))).length;

test("the public apply form runs a check after the application is saved, and the application is untouched", async ({ page }) => {
  const [job] = await db.select({ id: jobs.id, slug: jobs.slug }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");
  const url = `https://www.linkedin.com/in/apply-${suffix}`;
  const [existing] = await db.insert(candidates).values({ fullName: `Apply Existing ${suffix}`, email: `apply-existing-${suffix}@example.com`, phone: phoneA, linkedinUrl: url }).returning({ id: candidates.id });
  createdCandidates.push(existing.id);

  const email = `apply-new-${suffix}@example.com`;
  await page.goto(`/careers/${job.slug}`);
  await page.getByLabel("Full name").fill(`Apply New ${suffix}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Phone").fill(phoneB);
  await page.getByLabel("LinkedIn URL").fill(`${url}/?trk=x`);
  const submit = page.getByRole("button", { name: "Submit application" });
  await submit.scrollIntoViewIfNeeded();
  await submit.click();
  await expect(page.getByRole("heading", { name: "Application received", level: 3 })).toBeVisible({ timeout: 20_000 });

  const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
  createdCandidates.push(candidate.id);
  await expect.poll(() => checkRunsByTrigger(candidate.id, "apply")).toBe(1);
  expect((await findingsFor(candidate.id)).map((f) => f.ruleId).sort()).toEqual(["phone.shared", "profile_url.shared"]);
  const [application] = await db.select().from(applications).where(eq(applications.candidateId, candidate.id));
  expect(application.status).toBe("active");
  expect(application.rejectionReason).toBeNull();
  // The applicant sees nothing about integrity: no confirmation text differs, and no email is sent by the check.
  await expect(page.getByText(/integrity|observation|duplicate/i)).toHaveCount(0);
});

test("CSV import runs checks for imported candidates", async ({ page }) => {
  const [job] = await db.select({ id: jobs.id, title: jobs.title }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  const [stage] = await db.select({ name: stages.name }).from(stages).where(eq(stages.jobId, job.id));
  const [existing] = await db.insert(candidates).values({ fullName: `Import Existing ${suffix}`, email: `import-existing-${suffix}@example.com`, phone: phoneA }).returning({ id: candidates.id });
  createdCandidates.push(existing.id);
  const email = `import-new-${suffix}@example.com`;
  const csv = ["Candidate,Email Address,Phone,Job Title,Current Stage,Source", `Import New ${suffix},${email},${phoneB},${job.title},${stage.name},Greenhouse`].join("\r\n");

  await signIn(page, "admin@example.com");
  await page.goto("/candidates/import");
  await page.getByLabel("Candidate CSV file").setInputFiles({ name: "integrity.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("1 ready")).toBeVisible();
  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 1 applications");

  const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
  createdCandidates.push(candidate.id);
  await expect.poll(() => checkRunsByTrigger(candidate.id, "import")).toBe(1);
  expect((await findingsFor(candidate.id)).map((f) => f.ruleId)).toEqual(["phone.shared"]);
  const [application] = await db.select().from(applications).where(eq(applications.candidateId, candidate.id));
  expect(application.status).toBe("active");
});

test("adding a candidate by hand runs a check", async ({ page }) => {
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  const [existing] = await db.insert(candidates).values({ fullName: `Add Existing ${suffix}`, email: `add-existing-${suffix}@example.com`, phone: phoneA }).returning({ id: candidates.id });
  createdCandidates.push(existing.id);
  const email = `add-new-${suffix}@example.com`;

  await signIn(page, "recruiter@example.com");
  await page.goto(`/jobs/${job.id}/add-candidate`);
  await page.getByLabel("Full name").fill(`Add New ${suffix}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Phone").fill(phoneB);
  await page.getByRole("button", { name: /^Add to / }).click();
  await expect(page).toHaveURL(/\/candidates\//, { timeout: 20_000 });

  const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
  createdCandidates.push(candidate.id);
  await expect.poll(() => checkRunsByTrigger(candidate.id, "add")).toBe(1);
  expect((await findingsFor(candidate.id)).map((f) => f.ruleId)).toEqual(["phone.shared"]);
});

// ---- PR C: documents, duplicates, and submission volume ----

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("the same file under a different name asks for review on both records; the same name is only info", async () => {
  const job = await makeJob();
  const original = await makeCandidate({ name: `Doc Original ${suffix}`, job });
  const other = await makeCandidate({ name: `Doc Different ${suffix}`, job });
  const sameName = await makeCandidate({ name: `Doc Original ${suffix}`, job });
  const unrelated = await makeCandidate({ name: `Doc Unrelated ${suffix}`, job });
  const bytes = sha(`resume-${randomUUID()}`);
  for (const c of [original, other, sameName]) await recordResumeFingerprint(c.id, { sha256: bytes, sizeBytes: 1234 });
  await recordResumeFingerprint(unrelated.id, { sha256: sha(`template-${randomUUID()}`), sizeBytes: 1234 });
  // Recording the same file twice for one candidate is idempotent.
  await recordResumeFingerprint(original.id, { sha256: bytes, sizeBytes: 1234 });
  expect(await db.select().from(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, original.id))).toHaveLength(1);
  // A malformed digest is ignored rather than stored.
  await recordResumeFingerprint(original.id, { sha256: "not-a-digest", sizeBytes: 1 });
  expect(await db.select().from(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, original.id))).toHaveLength(1);

  expect(await runIntegrityCheck(other.id, "manual")).toMatchObject({ status: "completed" });
  const found = await findingsFor(other.id);
  expect(found.filter((f) => f.ruleId === "document.identical_other_identity")).toHaveLength(1);
  expect(found.find((f) => f.ruleId === "document.identical_other_identity")!.severity).toBe("needs_review");
  // The related records are refreshed, so the match shows on their side too.
  expect((await findingsFor(original.id)).some((f) => f.ruleId === "document.identical_other_identity")).toBe(true);
  expect((await findingsFor(original.id)).find((f) => f.ruleId === "document.identical")?.severity).toBe("info");
  expect(await findingsFor(unrelated.id)).toHaveLength(0);
  // Evidence holds a short hash, never the file's full digest.
  expect(JSON.stringify(await evidenceFor(other.id))).not.toContain(bytes);
});

test("two records with the same name and phone are a possible duplicate; a household with another first name is not", async () => {
  const job = await makeJob();
  const first = await makeCandidate({ name: `Dana Whitfield${suffix}`, phone: phoneA, job });
  const again = await makeCandidate({ name: `whitfield${suffix}, Dana`, phone: phoneB, job });
  const sibling = await makeCandidate({ name: `Marco Whitfield${suffix}`, phone: phoneA, job });
  await runIntegrityCheck(again.id, "manual");
  const dup = (await findingsFor(again.id)).filter((f) => f.ruleId === "candidate.possible_duplicate");
  expect(dup).toHaveLength(1);
  expect(dup[0].severity).toBe("needs_review");
  expect((await evidenceFor(again.id)).filter((e) => e.kind === "name+contact").map((e) => e.relatedCandidateId)).toEqual([first.id]);
  // The sibling shares the phone but not the first name: a phone observation, never a duplicate.
  await runIntegrityCheck(sibling.id, "manual");
  expect((await findingsFor(sibling.id)).map((f) => f.ruleId)).toEqual(["phone.shared"]);
});

test("a name that differs only by accents is still found as a possible duplicate", async () => {
  const job = await makeJob();
  const accented = await makeCandidate({ name: `Élodie Marchand${suffix}`, phone: phoneA, job });
  const plain = await makeCandidate({ name: `Elodie Marchand${suffix}`, phone: phoneB, job });
  await runIntegrityCheck(plain.id, "manual");
  expect((await evidenceFor(plain.id)).filter((e) => e.kind === "name+contact").map((e) => e.relatedCandidateId)).toEqual([accented.id]);
});

test("an email that differs only by Gmail dots or a plus tag is info; other domains do not alias", async () => {
  const gmailLocal = `ana.ortega${suffix}`;
  const [a] = await db.insert(candidates).values({ fullName: `Alias One ${suffix}`, email: `${gmailLocal}@gmail.com` }).returning({ id: candidates.id });
  const [b] = await db.insert(candidates).values({ fullName: `Alias Two ${suffix}`, email: `${gmailLocal.replace(".", "")}+jobs@gmail.com` }).returning({ id: candidates.id });
  const [c] = await db.insert(candidates).values({ fullName: `Alias Three ${suffix}`, email: `${gmailLocal}@example.com` }).returning({ id: candidates.id });
  createdCandidates.push(a.id, b.id, c.id);
  await runIntegrityCheck(b.id, "manual");
  const alias = (await findingsFor(b.id)).filter((f) => f.ruleId === "candidate.possible_duplicate");
  expect(alias).toHaveLength(1);
  expect(alias[0].severity).toBe("info");
  expect((await evidenceFor(b.id)).map((e) => e.relatedCandidateId)).toEqual([a.id]);
  await runIntegrityCheck(c.id, "manual");
  expect(await findingsFor(c.id)).toHaveLength(0);
});

test("a profile link with an underscore in it is found, so LIKE wildcards cannot hide a match", async () => {
  const slug = `ana_ortega_${suffix}`;
  const one = await makeCandidate({ linkedinUrl: `https://www.linkedin.com/in/${slug}/` });
  const two = await makeCandidate({ linkedinUrl: `linkedin.com/in/${slug}?utm=x` });
  const found = await asSystem(() => createLookup().findByProfileUrlKey(`linkedin.com/in/${slug}`, two.id));
  expect(found.map((r) => r.candidateId)).toEqual([one.id]);
});

test("submission volume: over the limit is info, under it is nothing, and thresholds are configurable", async () => {
  const job = await makeJob();
  const c = await makeCandidate({ job });
  const other = await makeCandidate({ job });
  const net = `net-${randomUUID().slice(0, 8)}`;
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const rows = (candidateId: string, n: number, ipHash: string | null, ageHours = 1) =>
    Array.from({ length: n }, () => ({ candidateId, jobId: job.id, ipHash, createdAt: new Date(now - ageHours * hour) }));

  await db.insert(integritySubmissionEvents).values(rows(c.id, 8, net));
  await runIntegrityCheck(c.id, "manual");
  expect((await findingsFor(c.id)).filter((f) => f.ruleId === "submission.rate")).toHaveLength(0);

  await db.insert(integritySubmissionEvents).values(rows(c.id, 1, net));
  await runIntegrityCheck(c.id, "manual");
  const [rate] = (await findingsFor(c.id)).filter((f) => f.ruleId === "submission.rate");
  expect(rate).toMatchObject({ severity: "info", status: "open" });
  expect(rate.explanation).toContain("9 applications in 24 hours");
  expect(await evidenceFor(c.id)).toHaveLength(0);

  // One more submission updates the same finding rather than adding another.
  await db.insert(integritySubmissionEvents).values(rows(c.id, 1, net));
  await runIntegrityCheck(c.id, "manual");
  const again = (await findingsFor(c.id)).filter((f) => f.ruleId === "submission.rate");
  expect(again).toHaveLength(1);
  expect(again[0].id).toBe(rate.id);
  expect(again[0].explanation).toContain("10 applications");

  // A busy shared network: 26 events from one hash across three records, counted across everyone.
  // Each of the other two is at the per-email limit, not over it, so only the network is observed.
  const third = await makeCandidate({ job });
  await db.insert(integritySubmissionEvents).values([...rows(other.id, 8, net), ...rows(third.id, 8, net)]);
  await runIntegrityCheck(other.id, "manual");
  const network = (await findingsFor(other.id)).filter((f) => f.ruleId === "submission.rate");
  expect(network).toHaveLength(1);
  expect(await evidenceFor(other.id)).toHaveLength(0);
  expect(network[0].explanation).toMatch(/network address/);

  // Raising the threshold clears the observation without deleting it.
  const admin = { ...viewer("admin"), id: (await db.select({ id: users.id }).from(users).limit(1))[0].id };
  expect(await saveIntegrityConfig(admin, { "submission.rate": { params: { perEmailMax: 50, perNetworkMax: 500 } } })).toEqual({ ok: true });
  await runIntegrityCheck(c.id, "manual");
  expect((await findingsFor(c.id)).find((f) => f.ruleId === "submission.rate")!.status).toBe("not_observed");
  await db.delete(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));

  // Events outside the window do not count.
  const old = await makeCandidate({ job });
  await db.insert(integritySubmissionEvents).values(rows(old.id, 12, null, 30));
  await runIntegrityCheck(old.id, "manual");
  expect((await findingsFor(old.id)).filter((f) => f.ruleId === "submission.rate")).toHaveLength(0);
});

test("a submission event stores a keyed hash of the address, never the address", async () => {
  const job = await makeJob();
  const c = await makeCandidate({ job });
  const previous = process.env.INTEGRITY_HASH_SECRET;
  process.env.INTEGRITY_HASH_SECRET = `test-secret-${suffix}`;
  try {
    await recordSubmissionEvent({ candidateId: c.id, jobId: job.id, ip: "192.0.2.77" });
    await recordSubmissionEvent({ candidateId: c.id, jobId: job.id, ip: "unknown" });
  } finally {
    if (previous === undefined) delete process.env.INTEGRITY_HASH_SECRET;
    else process.env.INTEGRITY_HASH_SECRET = previous;
  }
  const events = await db.select().from(integritySubmissionEvents).where(eq(integritySubmissionEvents.candidateId, c.id));
  expect(events).toHaveLength(2);
  expect(events.filter((e) => e.ipHash).map((e) => e.ipHash)).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
  expect(events.some((e) => e.ipHash === null)).toBe(true);
  expect(JSON.stringify(events)).not.toContain("192.0.2.77");
});

test("the public apply form fingerprints the resume and logs the submission, and a copied file is observed", async ({ page }) => {
  const [job] = await db.select({ id: jobs.id, slug: jobs.slug }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  const text = `Synthetic resume ${suffix} ${randomUUID()}\nSkills: testing\n`;
  const digest = sha(text);
  const [source] = await db.insert(candidates).values({ fullName: `Copy Source ${suffix}`, email: `copy-source-${suffix}@example.com` }).returning({ id: candidates.id });
  createdCandidates.push(source.id);
  await db.insert(candidateDocumentFingerprints).values({ candidateId: source.id, sha256: digest, sizeBytes: Buffer.byteLength(text) });

  const email = `copy-new-${suffix}@example.com`;
  await page.goto(`/careers/${job.slug}`);
  await page.getByLabel("Full name").fill(`Copy Applicant ${suffix}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/Upload a file/).setInputFiles({ name: "resume.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  const submit = page.getByRole("button", { name: "Submit application" });
  await submit.scrollIntoViewIfNeeded();
  await submit.click();
  await expect(page.getByRole("heading", { name: "Application received", level: 3 })).toBeVisible({ timeout: 20_000 });

  const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
  createdCandidates.push(candidate.id);
  await expect.poll(async () => (await db.select().from(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, candidate.id))).length).toBe(1);
  const [fingerprint] = await db.select().from(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, candidate.id));
  expect(fingerprint).toMatchObject({ sha256: digest, sizeBytes: Buffer.byteLength(text) });

  const events = await db.select().from(integritySubmissionEvents).where(eq(integritySubmissionEvents.candidateId, candidate.id));
  expect(events).toHaveLength(1);
  expect(events[0].jobId).toBe(job.id);
  // Either no hash (no secret or no address) or a keyed hash; never a raw address.
  expect(events[0].ipHash === null || /^[0-9a-f]{32}$/.test(events[0].ipHash)).toBe(true);

  await expect.poll(() => checkRunsByTrigger(candidate.id, "apply")).toBe(1);
  const observed = (await findingsFor(candidate.id)).filter((f) => f.ruleId === "document.identical_other_identity");
  expect(observed).toHaveLength(1);
  expect(observed[0].severity).toBe("needs_review");
  const [application] = await db.select().from(applications).where(eq(applications.candidateId, candidate.id));
  expect(application.status).toBe("active");
  expect(application.rejectionReason).toBeNull();
  await expect(page.getByText(/integrity|observation|duplicate/i)).toHaveCount(0);
});

// ---- PR D: email confirmation, rule settings page ----

test("email confirmation: no SMTP means nothing is sent or stored, and reviewers only may ask", async () => {
  process.env.SMTP_HOST = ""; // never send real mail from tests
  const c = await makeCandidate({});
  // Off by default: nothing is sent, whoever asks.
  await db.delete(settings).where(eq(settings.key, EMAIL_VERIFICATION_SETTINGS_KEY));
  expect(await sendEmailVerification({ candidateId: c.id, requestedBy: null })).toEqual({ ok: false, reason: "disabled" });
  expect(await requestEmailVerification(viewer("admin"), c.id)).toEqual({ ok: false, reason: "disabled" });
  // Turned on, but without SMTP nothing can go out either.
  await db.insert(settings).values({ key: EMAIL_VERIFICATION_SETTINGS_KEY, value: { enabled: true } });
  expect(await sendEmailVerification({ candidateId: c.id, requestedBy: null })).toEqual({ ok: false, reason: "smtp_off" });
  expect(await requestEmailVerification(viewer("interviewer"), c.id)).toEqual({ ok: false, reason: "forbidden" });
  expect(await requestEmailVerification(viewer("executive"), c.id)).toEqual({ ok: false, reason: "forbidden" });
  expect(await requestEmailVerification(viewer("admin"), c.id)).toEqual({ ok: false, reason: "smtp_off" });
  expect(await db.select().from(candidateEmailVerifications).where(eq(candidateEmailVerifications.candidateId, c.id))).toHaveLength(0);
  const status = await loadCandidateIntegrity(viewer("admin"), c.id);
  expect(status.ok && status.emailVerification).toEqual({ status: "unverified" });
  await db.delete(settings).where(eq(settings.key, EMAIL_VERIFICATION_SETTINGS_KEY));
});

test("email confirmation: the link confirms once from the public page, and never touches the application", async ({ page }) => {
  const job = await makeJob();
  const c = await makeCandidate({ job });
  const [{ email }] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, c.id));
  const token = randomBytes(32).toString("base64url");
  await db.insert(candidateEmailVerifications).values({
    candidateId: c.id, email: email!, tokenHash: hashVerificationToken(token), expiresAt: new Date(Date.now() + 86_400_000),
  });
  const pending = await loadCandidateIntegrity(viewer("admin"), c.id);
  expect(pending.ok && pending.emailVerification.status).toBe("pending");

  // Opening the page alone does nothing, so a mail scanner cannot use the link.
  await page.goto(`/verify-email/${token}`);
  await expect(page.getByRole("heading", { name: "Confirm your email address" })).toBeVisible();
  expect((await db.select().from(candidateEmailVerifications).where(eq(candidateEmailVerifications.candidateId, c.id)))[0].verifiedAt).toBeNull();
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  await expect(page.locator("p[role=status]")).toContainText("confirmed");

  const verified = await loadCandidateIntegrity(viewer("admin"), c.id);
  expect(verified.ok && verified.emailVerification.status).toBe("verified");
  // Single use.
  await page.goto(`/verify-email/${token}`);
  await page.getByRole("button", { name: "Confirm my email address" }).click();
  // Next.js adds its own empty route announcer with role="alert", so match the form's message.
  await expect(page.locator("p[role=alert]")).toContainText("already been used");
  // Junk tokens are refused without a lookup.
  expect(await confirmEmailVerification("../../etc")).toEqual({ ok: false, reason: "invalid" });

  const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "email_verified")).orderBy(desc(auditLog.createdAt)).limit(1);
  expect(audit.data).toEqual({ candidateId: c.id });
  const [application] = await db.select().from(applications).where(eq(applications.candidateId, c.id));
  expect(application.status).toBe("active");
  expect(await findingsFor(c.id)).toHaveLength(0);

  const exported = await exportCandidate(c.id);
  const verifications = (exported as { integrity?: { emailVerifications?: unknown[] } }).integrity?.emailVerifications;
  expect(verifications).toHaveLength(1);
  expect(JSON.stringify(verifications)).not.toContain(hashVerificationToken(token));
});

test("email confirmation: an expired link, or one for an address the candidate no longer has, does nothing", async () => {
  const c = await makeCandidate({});
  const [{ email }] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, c.id));
  const expired = randomBytes(32).toString("base64url");
  const changed = randomBytes(32).toString("base64url");
  await db.insert(candidateEmailVerifications).values([
    { candidateId: c.id, email: email!, tokenHash: hashVerificationToken(expired), expiresAt: new Date(Date.now() - 1000) },
    { candidateId: c.id, email: `old-${suffix}@example.com`, tokenHash: hashVerificationToken(changed), expiresAt: new Date(Date.now() + 86_400_000) },
  ]);
  expect(await confirmEmailVerification(expired)).toEqual({ ok: false, reason: "expired" });
  expect(await confirmEmailVerification(changed)).toEqual({ ok: false, reason: "changed" });
  const rows = await db.select().from(candidateEmailVerifications).where(eq(candidateEmailVerifications.candidateId, c.id));
  expect(rows.every((r) => r.verifiedAt === null)).toBe(true);
  // Deleting the candidate removes their links.
  expect(await deleteCandidates([c.id], { actorId: null, reason: "test", action: "candidate_deleted" })).toBe(1);
  expect(await db.select().from(candidateEmailVerifications).where(eq(candidateEmailVerifications.candidateId, c.id))).toHaveLength(0);
});

test("the integrity settings page saves rule settings for admins and is hidden from recruiters", async ({ page }) => {
  await db.delete(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
  await signIn(page, "recruiter@example.com");
  const denied = await page.goto("/settings/integrity");
  expect(denied?.status()).toBe(403);

  await page.context().clearCookies();
  await signIn(page, "admin@example.com");
  await page.goto("/settings/integrity");
  await expect(page.getByRole("heading", { name: "Integrity", level: 1 })).toBeVisible();
  await page.getByRole("checkbox", { name: /Phone number also appears/ }).uncheck();
  await page.getByLabel("Applications per email in the window").fill("12");
  await page.getByRole("button", { name: "Save checks" }).click();
  await expect(page.locator("p[role=status]")).toContainText("Saved");

  const [row] = await db.select().from(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
  expect(row.value).toEqual({ "phone.shared": { enabled: false }, "submission.rate": { params: { perEmailMax: 12 } } });
  const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "integrity_config_changed")).orderBy(desc(auditLog.createdAt)).limit(1);
  expect(audit.actorType).toBe("user");
  // The saved form renders back as saved.
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Phone number also appears/ })).not.toBeChecked();
  await expect(page.getByLabel("Applications per email in the window")).toHaveValue("12");
  await db.delete(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));

  // Email confirmation is off until someone turns it on here.
  await db.delete(settings).where(eq(settings.key, EMAIL_VERIFICATION_SETTINGS_KEY));
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Turn on email confirmation" })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Turn on email confirmation" }).check();
  await page.getByRole("button", { name: "Save email confirmation" }).click();
  await expect(page.locator("p[role=status]").last()).toContainText("Saved");
  const [email] = await db.select().from(settings).where(eq(settings.key, EMAIL_VERIFICATION_SETTINGS_KEY));
  expect(email.value).toEqual({ enabled: true, sendOnApply: false });
  await db.delete(settings).where(eq(settings.key, EMAIL_VERIFICATION_SETTINGS_KEY));
});
