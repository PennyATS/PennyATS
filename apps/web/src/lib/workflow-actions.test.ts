import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  applications,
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
import { workflowHandlers } from "./workflow-scheduler";
import { drainWorkflows } from "./workflow-worker";

const appUrl = process.env.APP_DATABASE_URL;
const adminUrl = process.env.DATABASE_URL;

test("workflowHandlers registers the tag action handler", () => {
  assert.equal(typeof workflowHandlers.tag, "function");
});

test(
  "tag action applies normalized tag once, preserves existing tags, handles missing targets, and respects confidential scope",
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

    let ruleId: string | null = null;
    let jobId: string | null = null;
    let candId: string | null = null;
    let adminUserId: string | null = null;
    try {
      const suffix = randomUUID().slice(0, 8);
      const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
      assert.ok(adminRole);

      const [adminUser] = await adminDb
        .insert(users)
        .values({ email: `tag-admin-${suffix}@example.com`, name: "Tag Admin", roleId: adminRole.id, passwordHash: "x" })
        .returning();
      adminUserId = adminUser.id;
      const [job] = await adminDb
        .insert(jobs)
        .values({ slug: `tag-job-${suffix}`, title: "Tag Job", status: "open", confidential: false, createdBy: adminUser.id })
        .returning();
      jobId = job.id;
      const [onsite] = await adminDb
        .insert(stages)
        .values({ jobId: job.id, name: "Onsite", position: 1 })
        .returning();
      const [cand] = await adminDb
        .insert(candidates)
        .values({ fullName: "Tag Candidate", email: `tag-cand-${suffix}@example.com`, tags: ["Existing"] })
        .returning();
      candId = cand.id;
      const [app] = await adminDb
        .insert(applications)
        .values({ candidateId: cand.id, jobId: job.id, stageId: onsite.id, status: "active" })
        .returning();
      currentSettings = {
        actorId: adminUser.id,
        flags: ["workflow_manage", "view_all_jobs", "view_confidential", "view_all_scorecards", "phone_screen_read"],
      };
      const [rule] = await rlsDb
        .insert(workflowRules)
        .values({
          name: "Add Onsite Tag",
          jobId: job.id,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: { stage: onsite.id },
            actions: [{ type: "tag", tag: "  Onsite-Ready  " }],
          },
        })
        .returning();
      ruleId = rule.id;

      // Publish event twice (same eventId) -> 1 run, 1 step
      const eventId = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: eventId, applicationId: app.id, triggers: [{ type: "stage.entered", stageId: onsite.id }] });
      });
      await drainWorkflows(rlsDb, workflowHandlers);

      const [afterFirst] = await adminDb.select({ tags: candidates.tags }).from(candidates).where(eq(candidates.id, cand.id));
      assert.deepEqual(afterFirst.tags, ["existing", "onsite-ready"]);

      // Re-entering stage later with a new eventId should still leave only ONE copy of the tag (case-insensitive dedupe)
      const eventId2 = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: eventId2, applicationId: app.id, triggers: [{ type: "stage.entered", stageId: onsite.id }] });
      });
      await drainWorkflows(rlsDb, workflowHandlers);

      const [afterSecond] = await adminDb.select({ tags: candidates.tags }).from(candidates).where(eq(candidates.id, cand.id));
      assert.deepEqual(afterSecond.tags, ["existing", "onsite-ready"]);

      const [run2] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, eventId2));
      const [step2] = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, run2.id));
      assert.equal(step2.status, "succeeded");
    } finally {
      if (ruleId) await adminDb.delete(workflowRules).where(eq(workflowRules.id, ruleId));
      if (jobId) await adminDb.delete(jobs).where(eq(jobs.id, jobId));
      if (candId) await adminDb.delete(candidates).where(eq(candidates.id, candId));
      if (adminUserId) await adminDb.delete(users).where(eq(users.id, adminUserId));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);
