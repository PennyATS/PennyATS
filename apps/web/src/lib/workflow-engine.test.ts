import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  applications,
  auditLog,
  candidates,
  jobs,
  postgres,
  roles,
  stages,
  users,
  workflowRules,
  workflowRuns,
  workflowSteps,
} from "@pennyats/db";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@pennyats/db";
import { publishWorkflowEvent } from "./workflow-events";
import { drainWorkflows } from "./workflow-worker";

const appUrl = process.env.APP_DATABASE_URL;
const adminUrl = process.env.DATABASE_URL;

test(
  "workflow engine enforces RLS, idempotency, ordering, retries, pause/re-enable, permissions, confidential scope, and rejected-candidate email guard",
  { skip: !appUrl || !adminUrl ? "APP_DATABASE_URL and DATABASE_URL required" : false },
  async () => {
    const adminSql = postgres(adminUrl!, { max: 2, onnotice: () => {} });
    const adminDb = drizzle(adminSql, { schema });

    let currentSettings: { actorId: string | null; flags: string[] } = { actorId: null, flags: ["system"] };
    const rlsSql = postgres(appUrl!, { max: 2, onnotice: () => {} });
    const prime = (tx: postgres.TransactionSql, s: { actorId: string | null; flags: readonly string[] }) =>
      tx`select set_config('pennyats.actor_id', ${s.actorId ?? ""}, true), set_config('pennyats.flags', ${s.flags.join(",")}, true)`;
    const rlsClient = {
      options: rlsSql.options,
      unsafe(query: string, params?: unknown[]) {
        const s = currentSettings;
        const run = (values: boolean) =>
          rlsSql.begin(async (tx) => {
            await prime(tx, s);
            const q = tx.unsafe(query, params as never[]);
            return values ? await q.values() : await q;
          });
        return {
          then<T1, T2>(resolve: (v: unknown) => T1, reject?: (e: unknown) => T2) {
            return run(false).then(resolve, reject);
          },
          values: () => run(true),
        };
      },
      begin<T>(cb: (tx: postgres.TransactionSql) => Promise<T>) {
        const s = currentSettings;
        return rlsSql.begin(async (tx) => {
          await prime(tx, s);
          return cb(tx);
        });
      },
    };
    const rlsDb = drizzle(rlsClient as unknown as postgres.Sql, { schema });

    const suffix = randomUUID().slice(0, 8);
    const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
    const [interviewerRole] = await adminDb.select().from(roles).where(eq(roles.key, "interviewer")).limit(1);
    assert.ok(adminRole && interviewerRole, "Seeded roles required");

    const [adminUser] = await adminDb
      .insert(users)
      .values({ email: `wf-admin-${suffix}@example.com`, name: "WF Admin", roleId: adminRole.id, passwordHash: "x" })
      .returning();
    const [limitedUser] = await adminDb
      .insert(users)
      .values({ email: `wf-int-${suffix}@example.com`, name: "WF Interviewer", roleId: interviewerRole.id, passwordHash: "x" })
      .returning();

    const [openJob] = await adminDb
      .insert(jobs)
      .values({ slug: `wf-open-${suffix}`, title: "WF Open Job", department: "Engineering", status: "open", confidential: false, createdBy: adminUser.id })
      .returning();
    const [confJob] = await adminDb
      .insert(jobs)
      .values({ slug: `wf-conf-${suffix}`, title: "WF Confidential Job", department: "Executive", status: "open", confidential: true, createdBy: adminUser.id })
      .returning();

    const [onsiteStage] = await adminDb
      .insert(stages)
      .values({ jobId: openJob.id, name: "Onsite", position: 1 })
      .returning();
    const [confStage] = await adminDb
      .insert(stages)
      .values({ jobId: confJob.id, name: "Onsite", position: 1 })
      .returning();

    const [cand] = await adminDb
      .insert(candidates)
      .values({ fullName: "WF Candidate", email: `wf-cand-${suffix}@example.com`, source: "Referral", tags: ["Remote"] })
      .returning();
    const [openApp] = await adminDb
      .insert(applications)
      .values({ candidateId: cand.id, jobId: openJob.id, stageId: onsiteStage.id, status: "active" })
      .returning();
    const [confApp] = await adminDb
      .insert(applications)
      .values({ candidateId: cand.id, jobId: confJob.id, stageId: confStage.id, status: "active" })
      .returning();

    const adminFlags = ["workflow_manage", "view_all_jobs", "view_confidential", "view_all_scorecards", "phone_screen_read"];
    let orgRuleId: string | null = null;

    try {
      // 1. RLS: non-admin cannot insert a workflow rule
      currentSettings = { actorId: limitedUser.id, flags: [] };
      await assert.rejects(
        rlsDb.insert(workflowRules).values({
          name: "Unauthorized",
          enabled: true,
          definition: { trigger: "stage.entered", conditions: {}, actions: [{ type: "tag", tag: "nope" }] },
        }),
      );

      // 2. Enabling without an approving user fails
      currentSettings = { actorId: null, flags: ["workflow_manage", "system"] };
      await assert.rejects(
        rlsDb.insert(workflowRules).values({
          name: "No Approver",
          enabled: true,
          definition: { trigger: "stage.entered", conditions: {}, actions: [{ type: "tag", tag: "nope" }] },
        }),
        (err: Error & { cause?: { message?: string } }) =>
          /Rule activation needs an approving user/.test(err.cause?.message ?? err.message),
      );

      // 3. Admin creates org-wide rule (enabled) -> audit logged transactionally
      currentSettings = { actorId: adminUser.id, flags: adminFlags };
      const templateId = randomUUID();
      const [orgRule] = await rlsDb
        .insert(workflowRules)
        .values({
          name: "Onsite tag + email",
          jobId: null,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: { stage: onsiteStage.id },
            actions: [
              { type: "tag", tag: "onsite-ready" },
              // Omit allowRejected to verify Zod defaults don't break workflow_step_insert RLS
              { type: "email", templateId, recipient: "candidate" },
            ],
          },
        })
        .returning();
      orgRuleId = orgRule.id;
      assert.equal(orgRule.approvedBy, adminUser.id);
      assert.equal(orgRule.generation, 1);

      const audits = await adminDb
        .select()
        .from(auditLog)
        .where(sql`${auditLog.action} = 'workflow_rule_changed' and ${auditLog.data}->>'rule_id' = ${orgRule.id}`);
      assert.equal(audits.length, 1);

      // 4. Org-wide rule does NOT fire on confidential job; confidential-scoped rule DOES
      const [confRule] = await rlsDb
        .insert(workflowRules)
        .values({
          name: "Confidential scoped",
          jobId: confJob.id,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: {},
            actions: [{ type: "tag", tag: "exec" }],
          },
        })
        .returning();

      const confEventId = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, {
          id: confEventId,
          applicationId: confApp.id,
          triggers: [{ type: "stage.entered", stageId: confStage.id }],
        });
      });
      const confRuns = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, confEventId));
      assert.equal(confRuns.length, 1);
      assert.equal(confRuns[0].ruleId, confRule.id);
      const confSeen: string[] = [];
      await drainWorkflows(rlsDb, {
        tag: async (_ctx, action) => {
          confSeen.push(action.tag);
          return "succeeded";
        },
      });
      assert.deepEqual(confSeen, ["exec"]);

      // 5. Producer rollback persists nothing
      const rolledBackEvent = randomUUID();
      await assert.rejects(
        rlsDb.transaction(async (tx) => {
          await publishWorkflowEvent(tx, {
            id: rolledBackEvent,
            applicationId: openApp.id,
            triggers: [{ type: "stage.entered", stageId: onsiteStage.id }],
          });
          throw new Error("rollback");
        }),
        /rollback/,
      );
      const rolledRuns = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, rolledBackEvent));
      assert.equal(rolledRuns.length, 0);

      // 6. Idempotency: publishing same event twice creates only 1 run and 2 ordered steps
      const eventId = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, {
          id: eventId,
          applicationId: openApp.id,
          triggers: [{ type: "stage.entered", stageId: onsiteStage.id }],
        });
        await publishWorkflowEvent(tx, {
          id: eventId,
          applicationId: openApp.id,
          triggers: [{ type: "stage.entered", stageId: onsiteStage.id }],
        });
      });
      const runs = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, eventId));
      assert.equal(runs.length, 1);
      const stepsBefore = await adminDb
        .select()
        .from(workflowSteps)
        .where(eq(workflowSteps.runId, runs[0].id))
        .orderBy(workflowSteps.position);
      assert.equal(stepsBefore.length, 2);

      // 7. Ordering, retry rollback, and rejected-candidate email guard
      // First reject the candidate before running step 1 (email) so we also verify rejected guard!
      const seen: string[] = [];
      let tagTries = 0;
      await drainWorkflows(rlsDb, {
        tag: async (_ctx, action) => {
          tagTries++;
          seen.push(`tag:${action.tag}:${tagTries}`);
          if (tagTries === 1) return "retry"; // transient failure on attempt 1
          return "succeeded";
        },
        email: async () => {
          seen.push("email");
          return "succeeded";
        },
      });
      // Step 0 tried once and returned retry, so step 1 must NOT have run yet!
      assert.deepEqual(seen, ["tag:onsite-ready:1"]);
      let stepsMid = await adminDb
        .select()
        .from(workflowSteps)
        .where(eq(workflowSteps.runId, runs[0].id))
        .orderBy(workflowSteps.position);
      assert.equal(stepsMid[0].status, "retrying");
      assert.equal(stepsMid[0].attempts, 1);
      assert.equal(stepsMid[1].status, "queued");

      // Fast-forward due_at and mark application rejected before step 1 runs
      await adminDb.update(workflowSteps).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(workflowSteps.id, stepsMid[0].id));
      await adminDb.update(applications).set({ status: "rejected" }).where(eq(applications.id, openApp.id));

      await drainWorkflows(rlsDb, {
        tag: async (_ctx, action) => {
          tagTries++;
          seen.push(`tag:${action.tag}:${tagTries}`);
          return "succeeded";
        },
        email: async () => {
          seen.push("email");
          return "succeeded";
        },
      });
      // Step 0 succeeded on attempt 2; step 1 (candidate email, allowRejected=false) was skipped without calling handler!
      assert.deepEqual(seen, ["tag:onsite-ready:1", "tag:onsite-ready:2"]);
      stepsMid = await adminDb
        .select()
        .from(workflowSteps)
        .where(eq(workflowSteps.runId, runs[0].id))
        .orderBy(workflowSteps.position);
      assert.equal(stepsMid[0].status, "succeeded");
      assert.equal(stepsMid[1].status, "skipped");

      // 8. Pause and re-enable cancels old generation permanently
      await adminDb.update(applications).set({ status: "active" }).where(eq(applications.id, openApp.id));
      const pauseEvent = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, {
          id: pauseEvent,
          applicationId: openApp.id,
          triggers: [{ type: "stage.entered", stageId: onsiteStage.id }],
        });
      });
      // Pause rule
      currentSettings = { actorId: adminUser.id, flags: adminFlags };
      await rlsDb.update(workflowRules).set({ enabled: false }).where(eq(workflowRules.id, orgRule.id));
      // Re-enable rule
      const [reenabled] = await rlsDb
        .update(workflowRules)
        .set({ enabled: true })
        .where(eq(workflowRules.id, orgRule.id))
        .returning();
      assert.equal(reenabled.generation, 3);

      const [pausedRun] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, pauseEvent));
      const pausedSteps = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, pausedRun.id));
      assert.ok(pausedSteps.every((s) => s.status === "cancelled" && s.reason === "rule_changed"));

      // 9. Permission revocation skips queued step
      const revokeEvent = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, {
          id: revokeEvent,
          applicationId: openApp.id,
          triggers: [{ type: "stage.entered", stageId: onsiteStage.id }],
        });
      });
      // Deactivate approving user before worker drains
      await adminDb.update(users).set({ active: false }).where(eq(users.id, adminUser.id));
      await drainWorkflows(rlsDb, {
        tag: async () => "succeeded",
        email: async () => "succeeded",
      });
      const [revokedRun] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, revokeEvent));
      const revokedSteps = await adminDb
        .select()
        .from(workflowSteps)
        .where(eq(workflowSteps.runId, revokedRun.id))
        .orderBy(workflowSteps.position);
      assert.equal(revokedSteps[0].status, "skipped");
      assert.equal(revokedSteps[0].reason, "permission_denied");

      // 10. Deleting an approving user disables their rule instead of transferring approval
      await adminDb.delete(jobs).where(eq(jobs.id, openJob.id));
      await adminDb.delete(jobs).where(eq(jobs.id, confJob.id));
      await adminDb.delete(users).where(eq(users.id, adminUser.id));
      const [afterUserDelete] = await adminDb.select().from(workflowRules).where(eq(workflowRules.id, orgRule.id));
      assert.equal(afterUserDelete.enabled, false);
      assert.equal(afterUserDelete.approvedBy, null);
    } finally {
      // Clean up synthetic test records
      await adminDb.delete(jobs).where(eq(jobs.id, openJob.id));
      await adminDb.delete(jobs).where(eq(jobs.id, confJob.id));
      await adminDb.delete(candidates).where(eq(candidates.id, cand.id));
      if (orgRuleId) await adminDb.delete(workflowRules).where(eq(workflowRules.id, orgRuleId));
      await adminDb.delete(users).where(eq(users.id, adminUser.id));
      await adminDb.delete(users).where(eq(users.id, limitedUser.id));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);
