import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import {
  applications,
  candidates,
  emailTemplates,
  jobs,
  postgres,
  roles,
  stages,
  users,
  workflowRules,
  workflowRuns,
  workflowSteps,
  type Db,
} from "@pennyats/db";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@pennyats/db";
import {
  deriveWorkflowRunStatus,
  getWorkflowRun,
  listWorkflowRuns,
  presentWorkflowRun,
  redactWorkflowReason,
  workflowActionLabel,
  workflowRunLogHref,
  type WorkflowRunLabels,
  type WorkflowRunSource,
} from "./workflow-run-log";

const emptyLabels: WorkflowRunLabels = { templateNames: new Map(), userNames: new Map() };
const leakedEmail = "pat@secret.example";
const leakedUrl = "https://hooks.example/h?key=supersecret-token";
const leakedBody = "Hello pat@secret.example, your offer letter is attached";

function source(overrides: Partial<WorkflowRunSource> = {}): WorkflowRunSource {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    ruleId: "22222222-2222-4222-8222-222222222222",
    ruleName: "Onsite tag and email",
    generation: 4,
    trigger: "stage.entered",
    jobTitle: "Account Executive",
    confidential: false,
    createdAt: new Date("2026-12-01T15:00:00.000Z"),
    steps: [],
    ...overrides,
  };
}

function step(overrides: Partial<WorkflowRunSource["steps"][number]> & Pick<WorkflowRunSource["steps"][number], "position" | "status">): WorkflowRunSource["steps"][number] {
  return {
    action: { type: "tag", tag: "onsite-ready" },
    attempts: 1,
    reason: null,
    dueAt: new Date("2026-12-01T15:04:00.000Z"),
    ...overrides,
  };
}

const templateId = "33333333-3333-4333-8333-333333333333";
const interviewerId = "44444444-4444-4444-8444-444444444444";
const labels: WorkflowRunLabels = {
  templateNames: new Map([[templateId, "Hiring manager note"]]),
  userNames: new Map([[interviewerId, "Alex Interviewer"]]),
};

test("run status keeps a retry on the same run and distinguishes partial, pause, and throttle", () => {
  assert.equal(deriveWorkflowRunStatus([
    { status: "succeeded", reason: null },
    { status: "succeeded", reason: null },
  ]), "completed");
  assert.equal(deriveWorkflowRunStatus([
    { status: "succeeded", reason: null },
    { status: "failed", reason: "retries_exhausted" },
  ]), "partial");
  assert.equal(deriveWorkflowRunStatus([
    { status: "succeeded", reason: null },
    { status: "cancelled", reason: "rule_changed" },
  ]), "cancelled");
  assert.equal(deriveWorkflowRunStatus([
    { status: "succeeded", reason: null },
    { status: "retrying", reason: "transient_failure" },
  ]), "retrying");
  assert.equal(deriveWorkflowRunStatus([
    { status: "queued", reason: "throttled" },
  ]), "throttled");
  assert.equal(deriveWorkflowRunStatus([{ status: "skipped", reason: "skipped" }]), "skipped");
  assert.equal(deriveWorkflowRunStatus([{ status: `mailbox ${leakedEmail}`, reason: leakedUrl }]), "failed");
});

test("reasons, action labels, and the run view omit secrets, payloads, and candidate data", () => {
  assert.equal(redactWorkflowReason(`SMTP 550 ${leakedEmail} ${leakedUrl}`, "failed"), "The action did not complete.");
  assert.equal(redactWorkflowReason("retries_exhausted", "failed"), "Failed after retries.");
  assert.equal(redactWorkflowReason("rule_changed", "cancelled"), "Cancelled because the rule was edited or paused.");
  assert.equal(redactWorkflowReason(leakedBody, "succeeded"), null);

  assert.equal(workflowActionLabel({ type: "tag", tag: "onsite-ready" }, emptyLabels), 'Add tag "onsite-ready"');
  assert.equal(
    workflowActionLabel({ type: "email", templateId, recipient: "hiring_manager", allowRejected: false }, labels),
    'Send email template "Hiring manager note" to the hiring manager',
  );
  assert.equal(
    workflowActionLabel({ type: "email", templateId, recipient: "candidate", allowRejected: false }, emptyLabels),
    "Send a saved email template to the candidate",
  );
  assert.equal(workflowActionLabel({ type: "webhook", webhookId: templateId }, labels), "Call a configured webhook");
  assert.equal(
    workflowActionLabel({ type: "assign_interviewer", userId: interviewerId }, labels),
    "Assign Alex Interviewer as interviewer",
  );
  assert.equal(
    workflowActionLabel({
      type: "email",
      templateId,
      recipient: "hiring_manager",
      body: leakedBody,
      url: leakedUrl,
    }, labels),
    "Unrecognized action",
  );

  const view = presentWorkflowRun(source({
    confidential: true,
    steps: [
      step({ position: 1, status: "failed", attempts: 2, reason: `SMTP 550 ${leakedEmail} ${leakedUrl}`, action: {
        type: "email", templateId, recipient: "hiring_manager", body: leakedBody,
      } }),
      step({ position: 0, status: "succeeded", action: { type: "tag", tag: "onsite-ready" } }),
      step({ position: 2, status: "retrying", attempts: 2, reason: "transient_failure", action: { type: "webhook", webhookId: templateId, payload: { email: leakedEmail } } }),
    ],
  }), labels);
  const dumped = JSON.stringify(view);
  for (const secret of [leakedEmail, leakedUrl, leakedBody, "supersecret-token", templateId, "payload"]) {
    assert.equal(dumped.includes(secret), false, secret);
  }
  assert.equal(view.status, "retrying");
  assert.equal(view.triggerLabel, "Entered stage");
  assert.equal(view.generation, 4);
  assert.equal(view.confidential, true);
  assert.deepEqual(view.steps.map((item) => item.actionLabel), [
    'Add tag "onsite-ready"',
    "Unrecognized action",
    "Unrecognized action",
  ]);
  assert.equal(view.steps[0].outcomeLabel, "Completed");
  assert.equal(view.steps[1].reason, "The action did not complete.");
  assert.equal(view.steps[2].attempts, 2);
  assert.equal(view.nextRetryAt, "2026-12-01T15:04:00.000Z");
  assert.deepEqual(Object.keys(view).sort(), [
    "confidential", "createdAt", "generation", "id", "jobTitle", "nextRetryAt", "ruleId", "ruleName", "status", "statusLabel", "steps", "triggerLabel",
  ]);
});

test("run log links keep only a visible rule id and a later page", () => {
  assert.equal(workflowRunLogHref(), "/settings/automations/runs");
  assert.equal(workflowRunLogHref({ ruleId: templateId, page: 2 }), `/settings/automations/runs?rule=${templateId}&page=2`);
  assert.equal(workflowRunLogHref({ ruleId: "not-a-uuid", page: 1 }), "/settings/automations/runs");
});

const appUrl = process.env.APP_DATABASE_URL;
const adminUrl = process.env.DATABASE_URL;

test(
  "run log pages honor job visibility, retention, deletion, and in-place retries",
  { skip: !appUrl || !adminUrl ? "APP_DATABASE_URL and DATABASE_URL required" : false },
  async () => {
    const adminSql = postgres(adminUrl!, { max: 2, onnotice: () => {} });
    const adminDb = drizzle(adminSql, { schema });
    let currentSettings: { actorId: string | null; flags: string[] } = { actorId: null, flags: ["system"] };
    const rlsSql = postgres(appUrl!, { max: 2, onnotice: () => {} });
    const prime = (tx: postgres.TransactionSql, settings: { actorId: string | null; flags: readonly string[] }) =>
      tx`select set_config('pennyats.actor_id', ${settings.actorId ?? ""}, true), set_config('pennyats.flags', ${settings.flags.join(",")}, true)`;
    const rlsClient = {
      options: rlsSql.options,
      unsafe(query: string, params?: unknown[]) {
        const settings = currentSettings;
        const run = (values: boolean) => rlsSql.begin(async (tx) => {
          await prime(tx, settings);
          const queryResult = tx.unsafe(query, params as never[]);
          return values ? await queryResult.values() : await queryResult;
        });
        return {
          then<T1, T2>(resolve: (value: unknown) => T1, reject?: (error: unknown) => T2) {
            return run(false).then(resolve, reject);
          },
          values: () => run(true),
        };
      },
      begin<T>(callback: (tx: postgres.TransactionSql) => Promise<T>) {
        const settings = currentSettings;
        return rlsSql.begin(async (tx) => {
          await prime(tx, settings);
          return callback(tx);
        });
      },
    };
    const rlsDb = drizzle(rlsClient as unknown as postgres.Sql, { schema }) as unknown as Db;
    const suffix = randomUUID().slice(0, 8);
    const candidateEmail = `cand-secret-${suffix}@secret.example`;
    const candidateName = `CANDIDATE_SECRET_${suffix}`;
    const staffEmail = `staff-secret-${suffix}@secret.example`;
    const bodySecret = `BODY_SECRET_${suffix}`;
    const subjectSecret = `SUBJECT_SECRET_${suffix}`;
    const reasonSecret = `smtp-secret-${suffix}@secret.example https://hooks.example/${suffix}`;
    const openTitle = `Onsite Run Log ${suffix}`;
    const confidentialTitle = `Confidential Run Log ${suffix}`;
    const ids: { jobs: string[]; rules: string[]; candidates: string[]; users: string[]; template?: string } = {
      jobs: [], rules: [], candidates: [], users: [],
    };

    try {
      const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
      assert.ok(adminRole, "Seeded roles required");
      const [adminUser] = await adminDb.insert(users).values({
        email: `runlog-admin-${suffix}@example.com`, name: "Run Log Admin", roleId: adminRole.id, passwordHash: "x",
      }).returning();
      const [viewer] = await adminDb.insert(users).values({
        email: staffEmail, name: `Alex Interviewer ${suffix}`, roleId: adminRole.id, passwordHash: "x",
      }).returning();
      ids.users.push(adminUser.id, viewer.id);

      const [openJob] = await adminDb.insert(jobs).values({
        slug: `runlog-open-${suffix}`, title: openTitle, status: "open", confidential: false, createdBy: adminUser.id,
      }).returning();
      const [confJob] = await adminDb.insert(jobs).values({
        slug: `runlog-conf-${suffix}`, title: confidentialTitle, status: "open", confidential: true, createdBy: adminUser.id,
      }).returning();
      ids.jobs.push(openJob.id, confJob.id);
      const [onsite] = await adminDb.insert(stages).values({ jobId: openJob.id, name: "Onsite", position: 1 }).returning();
      const [confStage] = await adminDb.insert(stages).values({ jobId: confJob.id, name: "Onsite", position: 1 }).returning();
      const [mainCandidate] = await adminDb.insert(candidates).values({
        fullName: candidateName, email: candidateEmail,
      }).returning();
      const [doomedCandidate] = await adminDb.insert(candidates).values({
        fullName: `DOOMED_SECRET_${suffix}`, email: `doomed-secret-${suffix}@secret.example`,
      }).returning();
      ids.candidates.push(mainCandidate.id, doomedCandidate.id);
      const [mainApp] = await adminDb.insert(applications).values({
        candidateId: mainCandidate.id, jobId: openJob.id, stageId: onsite.id, status: "active",
      }).returning();
      const [doomedApp] = await adminDb.insert(applications).values({
        candidateId: doomedCandidate.id, jobId: openJob.id, stageId: onsite.id, status: "active",
      }).returning();
      const [confApp] = await adminDb.insert(applications).values({
        candidateId: mainCandidate.id, jobId: confJob.id, stageId: confStage.id, status: "active",
      }).returning();
      const [template] = await adminDb.insert(emailTemplates).values({
        name: `Hiring manager note ${suffix}`, subject: subjectSecret, body: bodySecret, bodyHtml: `<p>${bodySecret}</p>`, createdBy: adminUser.id,
      }).returning();
      ids.template = template.id;

      const adminFlags = ["workflow_manage", "view_all_jobs", "view_confidential"];
      currentSettings = { actorId: adminUser.id, flags: adminFlags };
      const emailAction = { type: "email", templateId: template.id, recipient: "hiring_manager", allowRejected: false };
      const tagAction = { type: "tag", tag: "onsite-ready" };
      const [onsiteRule] = await rlsDb.insert(workflowRules).values({
        name: `Onsite tag and email ${suffix}`,
        jobId: openJob.id,
        enabled: true,
        definition: { trigger: "stage.entered", conditions: { stage: onsite.id }, actions: [tagAction, emailAction] },
      }).returning();
      const [pageRule] = await rlsDb.insert(workflowRules).values({
        name: `Page rule ${suffix}`,
        jobId: openJob.id,
        enabled: false,
        definition: { trigger: "application.received", conditions: {}, actions: [tagAction] },
      }).returning();
      const [confRule] = await rlsDb.insert(workflowRules).values({
        name: `Confidential rule ${suffix}`,
        jobId: confJob.id,
        enabled: false,
        definition: { trigger: "stage.entered", conditions: {}, actions: [tagAction] },
      }).returning();
      ids.rules.push(onsiteRule.id, pageRule.id, confRule.id);

      const now = Date.now();
      const addRun = async (input: {
        ruleId: string; jobId: string; applicationId: string; createdAt: Date; generation?: number;
        steps: { position: number; action: unknown; status: string; attempts?: number; reason?: string | null; dueAt?: Date }[];
      }) => {
        const [run] = await adminDb.insert(workflowRuns).values({
          eventId: randomUUID(),
          ruleId: input.ruleId,
          generation: input.generation ?? 1,
          trigger: "stage.entered",
          jobId: input.jobId,
          applicationId: input.applicationId,
          createdAt: input.createdAt,
        }).returning();
        if (input.steps.length) {
          await adminDb.insert(workflowSteps).values(input.steps.map((item) => ({
            runId: run.id,
            position: item.position,
            action: item.action,
            status: item.status,
            attempts: item.attempts ?? 1,
            reason: item.reason ?? null,
            dueAt: item.dueAt ?? input.createdAt,
          })));
        }
        return run;
      };

      const success = await addRun({
        ruleId: onsiteRule.id, jobId: openJob.id, applicationId: mainApp.id, generation: 4,
        createdAt: new Date(now),
        steps: [
          { position: 0, action: tagAction, status: "succeeded" },
          { position: 1, action: emailAction, status: "succeeded" },
          { position: 2, action: { type: "assign_interviewer", userId: viewer.id }, status: "succeeded" },
        ],
      });
      const retry = await addRun({
        ruleId: onsiteRule.id, jobId: openJob.id, applicationId: mainApp.id,
        createdAt: new Date(now - 1000),
        steps: [
          { position: 0, action: tagAction, status: "succeeded", attempts: 1 },
          { position: 1, action: emailAction, status: "retrying", attempts: 2, reason: "transient_failure", dueAt: new Date(now + 60_000) },
        ],
      });
      const partial = await addRun({
        ruleId: onsiteRule.id, jobId: openJob.id, applicationId: mainApp.id,
        createdAt: new Date(now - 2000),
        steps: [
          { position: 0, action: tagAction, status: "succeeded" },
          { position: 1, action: emailAction, status: "failed", attempts: 5, reason: reasonSecret },
        ],
      });
      const paused = await addRun({
        ruleId: onsiteRule.id, jobId: openJob.id, applicationId: mainApp.id,
        createdAt: new Date(now - 3000),
        steps: [
          { position: 0, action: tagAction, status: "succeeded" },
          { position: 1, action: emailAction, status: "cancelled", reason: "rule_changed" },
        ],
      });
      const doomed = await addRun({
        ruleId: onsiteRule.id, jobId: openJob.id, applicationId: doomedApp.id,
        createdAt: new Date(now - 4000),
        steps: [{ position: 0, action: { type: "tag", tag: `remove-${suffix}` }, status: "succeeded" }],
      });
      const confidential = await addRun({
        ruleId: confRule.id, jobId: confJob.id, applicationId: confApp.id,
        createdAt: new Date(now - 5000),
        steps: [{ position: 0, action: tagAction, status: "succeeded" }],
      });
      const newestPage = await addRun({
        ruleId: pageRule.id, jobId: openJob.id, applicationId: mainApp.id, createdAt: new Date(now - 10_000),
        steps: [{ position: 0, action: tagAction, status: "succeeded" }],
      });
      const middlePage = await addRun({
        ruleId: pageRule.id, jobId: openJob.id, applicationId: mainApp.id, createdAt: new Date(now - 3_600_000),
        steps: [{ position: 0, action: tagAction, status: "succeeded" }],
      });
      const oldestPage = await addRun({
        ruleId: pageRule.id, jobId: openJob.id, applicationId: mainApp.id, createdAt: new Date(now - 10 * 86_400_000),
        steps: [{ position: 0, action: tagAction, status: "succeeded" }],
      });
      const aged = await addRun({
        ruleId: pageRule.id, jobId: openJob.id, applicationId: mainApp.id, createdAt: new Date(now - 120 * 86_400_000),
        steps: [{ position: 0, action: tagAction, status: "succeeded" }],
      });

      const asViewer = { actorId: viewer.id, flags: ["workflow_manage", "view_all_jobs"] };
      currentSettings = asViewer;
      const visible = await listWorkflowRuns(rlsDb, { ruleId: onsiteRule.id, limit: 20 });
      const dumped = JSON.stringify(visible);
      for (const secret of [candidateEmail, candidateName, staffEmail, bodySecret, subjectSecret, reasonSecret, confidentialTitle, `DOOMED_SECRET_${suffix}`]) {
        assert.equal(dumped.includes(secret), false, secret);
      }
      assert.equal(visible.runs.some((run) => run.id === confidential.id), false);
      assert.equal(await getWorkflowRun(rlsDb, confidential.id), null);
      assert.equal(await getWorkflowRun(rlsDb, aged.id), null);
      assert.equal(await getWorkflowRun(rlsDb, "not-a-uuid"), null);

      const successView = visible.runs.find((run) => run.id === success.id);
      assert.ok(successView);
      assert.equal(successView.status, "completed");
      assert.equal(successView.generation, 4);
      assert.equal(successView.triggerLabel, "Entered stage");
      assert.equal(successView.jobTitle, openTitle);
      assert.equal(successView.confidential, false);
      assert.deepEqual(successView.steps.map((item) => item.outcome), ["completed", "completed", "completed"]);
      assert.equal(successView.steps[0].actionLabel, 'Add tag "onsite-ready"');
      assert.match(successView.steps[1].actionLabel, new RegExp(`Hiring manager note ${suffix}`));
      assert.match(successView.steps[2].actionLabel, new RegExp(`Alex Interviewer ${suffix}`));

      const retryView = visible.runs.find((run) => run.id === retry.id);
      assert.equal(retryView?.status, "retrying");
      assert.equal(retryView?.steps[0].outcome, "completed");
      assert.equal(retryView?.steps[1].attempts, 2);
      assert.equal(retryView?.steps[1].reason, "Temporary failure. A retry is scheduled.");
      const [emailStep] = await adminDb.select().from(workflowSteps).where(sql`${workflowSteps.runId} = ${retry.id} and ${workflowSteps.position} = 1`);
      await adminDb.update(workflowSteps).set({ status: "succeeded", attempts: 3, reason: null }).where(eq(workflowSteps.id, emailStep.id));
      const retried = await getWorkflowRun(rlsDb, retry.id);
      assert.equal(retried?.id, retry.id);
      assert.equal(retried?.status, "completed");
      assert.equal(retried?.steps[0].outcome, "completed");
      assert.equal(retried?.steps[0].attempts, 1);
      assert.equal(retried?.steps[1].attempts, 3);
      const sameEvent = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, retry.eventId));
      assert.equal(sameEvent.length, 1);

      const partialView = visible.runs.find((run) => run.id === partial.id);
      assert.equal(partialView?.statusLabel, "Failed in part");
      assert.equal(partialView?.steps[0].outcomeLabel, "Completed");
      assert.equal(partialView?.steps[1].reason, "The action did not complete.");
      const pausedView = visible.runs.find((run) => run.id === paused.id);
      assert.equal(pausedView?.status, "cancelled");
      assert.equal(pausedView?.steps[0].outcome, "completed");
      assert.match(pausedView?.steps[1].reason ?? "", /paused/);

      const pages = await listWorkflowRuns(rlsDb, { ruleId: pageRule.id, page: 1, limit: 2 });
      assert.deepEqual(pages.runs.map((run) => run.id), [newestPage.id, middlePage.id]);
      assert.equal(pages.hasMore, true);
      const older = await listWorkflowRuns(rlsDb, { ruleId: pageRule.id, page: 2, limit: 2 });
      assert.deepEqual(older.runs.map((run) => run.id), [oldestPage.id]);
      assert.equal(older.hasMore, false);
      const allPages = await listWorkflowRuns(rlsDb, { ruleId: pageRule.id, limit: 20 });
      assert.equal(allPages.runs.some((run) => run.id === aged.id), false);
      assert.equal(allPages.runs.length, 3);

      currentSettings = { actorId: viewer.id, flags: ["view_all_jobs", "view_confidential"] };
      const unmanaged = await listWorkflowRuns(rlsDb, { ruleId: onsiteRule.id, limit: 20 });
      assert.equal(unmanaged.runs.length, 0);
      assert.equal(await getWorkflowRun(rlsDb, success.id), null);

      currentSettings = { actorId: adminUser.id, flags: adminFlags };
      const asAdmin = await getWorkflowRun(rlsDb, confidential.id);
      assert.equal(asAdmin?.jobTitle, confidentialTitle);
      assert.equal(asAdmin?.confidential, true);
      assert.equal(asAdmin?.ruleName, `Confidential rule ${suffix}`);

      await adminDb.delete(candidates).where(eq(candidates.id, doomedCandidate.id));
      currentSettings = asViewer;
      assert.equal(await getWorkflowRun(rlsDb, doomed.id), null);
      const afterDelete = await listWorkflowRuns(rlsDb, { ruleId: onsiteRule.id, limit: 20 });
      assert.equal(afterDelete.runs.some((run) => run.id === doomed.id), false);
      assert.equal(afterDelete.runs.some((run) => run.id === success.id), true);
    } finally {
      if (ids.jobs.length) await adminDb.delete(jobs).where(inArray(jobs.id, ids.jobs));
      if (ids.rules.length) await adminDb.delete(workflowRules).where(inArray(workflowRules.id, ids.rules));
      if (ids.candidates.length) await adminDb.delete(candidates).where(inArray(candidates.id, ids.candidates));
      if (ids.template) await adminDb.delete(emailTemplates).where(eq(emailTemplates.id, ids.template));
      if (ids.users.length) await adminDb.delete(users).where(inArray(users.id, ids.users));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);
