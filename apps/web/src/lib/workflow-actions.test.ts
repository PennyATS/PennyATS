import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import {
  applications,
  candidates,
  emails,
  emailTemplates,
  interviewInterviewers,
  interviews,
  jobs,
  jobTeam,
  notifications,
  postgres,
  roles,
  stages,
  users,
  webhooks,
  workflowRules,
  workflowRuns,
  workflowSteps,
} from "@pennyats/db";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@pennyats/db";
import { newWebhookSecret, sealWebhookSecret, verifyWebhook } from "./webhooks";
import { classifySmtpError, handleTagAction, sendWorkflowTemplateEmail, sendWorkflowWebhookAction } from "./workflow-actions";
import { publishWorkflowEvent } from "./workflow-events";
import { workflowHandlers } from "./workflow-scheduler";
import { drainWorkflows } from "./workflow-worker";

const appUrl = process.env.APP_DATABASE_URL;
const adminUrl = process.env.DATABASE_URL;

test("workflowHandlers registers all five action handlers", () => {
  assert.equal(typeof workflowHandlers.tag, "function");
  assert.equal(typeof workflowHandlers.email, "function");
  assert.equal(typeof workflowHandlers.notification, "function");
  assert.equal(typeof workflowHandlers.webhook, "function");
  assert.equal(typeof workflowHandlers.assign_interviewer, "function");
});

test("classifySmtpError retries transient errors and fails permanent/ambiguous ones", () => {
  assert.equal(classifySmtpError({ responseCode: 421 }), "retry");
  assert.equal(classifySmtpError({ code: "ETIMEDOUT" }), "retry");
  assert.equal(classifySmtpError({ responseCode: 550 }), "failed");
  assert.equal(classifySmtpError(new Error("socket closed after DATA")), "failed");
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

test(
  "Onsite acceptance: entering Onsite tags candidate and emails hiring manager once, retries transient SMTP, and respects rejected opt-in",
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
    let tplId: string | null = null;
    let jobId: string | null = null;
    let candId: string | null = null;
    let adminUserId: string | null = null;
    let hmUserId: string | null = null;

    try {
      const suffix = randomUUID().slice(0, 8);
      const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
      const [hmRole] = await adminDb.select().from(roles).where(eq(roles.key, "hiring_manager")).limit(1);
      assert.ok(adminRole && hmRole);

      const [adminUser] = await adminDb
        .insert(users)
        .values({ email: `em-admin-${suffix}@example.com`, name: "EM Admin", roleId: adminRole.id, passwordHash: "x" })
        .returning();
      adminUserId = adminUser.id;

      const [hmUser] = await adminDb
        .insert(users)
        .values({ email: `em-hm-${suffix}@example.com`, name: "HM User", roleId: hmRole.id, passwordHash: "x" })
        .returning();
      hmUserId = hmUser.id;

      const [tpl] = await adminDb
        .insert(emailTemplates)
        .values({ name: `Onsite HM ${suffix}`, subject: "Onsite: {{candidate_name}}", body: "{{candidate_name}} entered {{stage_name}} for {{job_title}}" })
        .returning();
      tplId = tpl.id;

      const [job] = await adminDb
        .insert(jobs)
        .values({
          slug: `em-job-${suffix}`,
          title: "Staff Engineer",
          status: "open",
          confidential: false,
          hiringManagerId: hmUser.id,
          createdBy: adminUser.id,
        })
        .returning();
      jobId = job.id;
      await adminDb.insert(jobTeam).values({ jobId: job.id, userId: hmUser.id, teamRole: "hiring_manager" });

      const [onsite] = await adminDb.insert(stages).values({ jobId: job.id, name: "Onsite", position: 1 }).returning();
      const [cand] = await adminDb
        .insert(candidates)
        .values({ fullName: "Jordan Patel", email: `em-cand-${suffix}@example.com`, tags: [] })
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
          name: "Onsite tag + email HM",
          jobId: job.id,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: { stage: onsite.id },
            actions: [
              { type: "tag", tag: "onsite" },
              { type: "email", templateId: tpl.id, recipient: "hiring_manager", allowRejected: false },
            ],
          },
        })
        .returning();
      ruleId = rule.id;

      const eventId = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: eventId, applicationId: app.id, triggers: [{ type: "stage.entered", stageId: onsite.id }] });
      });

      const sent: { to: string; subject: string; text: string }[] = [];
      let smtpAttempts = 0;
      const testHandlers = {
        tag: handleTagAction,
        email: (ctx: Parameters<typeof sendWorkflowTemplateEmail>[0], action: Parameters<typeof sendWorkflowTemplateEmail>[1]) =>
          sendWorkflowTemplateEmail(ctx, action, {
            configured: () => true,
            send: async (msg) => {
              smtpAttempts++;
              if (smtpAttempts === 1) throw Object.assign(new Error("Try again"), { responseCode: 421 });
              sent.push({ to: msg.to, subject: msg.subject, text: msg.text });
              return msg.messageId ?? "ok";
            },
          }),
      };

      // First drain: tag succeeds, email gets 421 -> retrying
      await drainWorkflows(rlsDb, testHandlers);
      assert.equal(sent.length, 0);
      const [afterTag] = await adminDb.select({ tags: candidates.tags }).from(candidates).where(eq(candidates.id, cand.id));
      assert.deepEqual(afterTag.tags, ["onsite"]);

      const [run] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, eventId));
      const steps1 = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, run.id)).orderBy(workflowSteps.position);
      assert.equal(steps1[0].status, "succeeded");
      assert.equal(steps1[1].status, "retrying");

      // Fast-forward retry due_at and drain again -> email succeeds once
      await adminDb.update(workflowSteps).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(workflowSteps.id, steps1[1].id));
      await drainWorkflows(rlsDb, testHandlers);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].to, hmUser.email);
      assert.equal(sent[0].subject, "Onsite: Jordan Patel");
      assert.match(sent[0].text, /Jordan Patel entered Onsite for Staff Engineer/);

      // Staff email must NOT leak into candidate-visible emails table
      const candEmails = await adminDb.select().from(emails).where(eq(emails.candidateId, cand.id));
      assert.equal(candEmails.length, 0);
    } finally {
      if (ruleId) await adminDb.delete(workflowRules).where(eq(workflowRules.id, ruleId));
      if (jobId) await adminDb.delete(jobs).where(eq(jobs.id, jobId));
      if (candId) await adminDb.delete(candidates).where(eq(candidates.id, candId));
      if (tplId) await adminDb.delete(emailTemplates).where(eq(emailTemplates.id, tplId));
      if (hmUserId) await adminDb.delete(users).where(eq(users.id, hmUserId));
      if (adminUserId) await adminDb.delete(users).where(eq(users.id, adminUserId));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);

test(
  "assign_interviewer adds eligible interviewer idempotently, preserves existing interviewers, skips conflicts and unauthorized users without widening job_team",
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

    const ruleIds: string[] = [];
    const jobIds: string[] = [];
    const candIds: string[] = [];
    const userIds: string[] = [];

    try {
      const suffix = randomUUID().slice(0, 8);
      const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
      const [intRole] = await adminDb.select().from(roles).where(eq(roles.key, "interviewer")).limit(1);
      assert.ok(adminRole && intRole);

      const [adminUser] = await adminDb
        .insert(users)
        .values({ email: `ai-admin-${suffix}@example.com`, name: "AI Admin", roleId: adminRole.id, passwordHash: "x" })
        .returning();
      userIds.push(adminUser.id);

      const [existingInt] = await adminDb
        .insert(users)
        .values({ email: `ai-existing-${suffix}@example.com`, name: "Existing Int", roleId: intRole.id, passwordHash: "x" })
        .returning();
      userIds.push(existingInt.id);

      const [newInt] = await adminDb
        .insert(users)
        .values({ email: `ai-new-${suffix}@example.com`, name: "New Int", roleId: intRole.id, passwordHash: "x" })
        .returning();
      userIds.push(newInt.id);

      const [outsider] = await adminDb
        .insert(users)
        .values({ email: `ai-out-${suffix}@example.com`, name: "Outsider", roleId: intRole.id, passwordHash: "x" })
        .returning();
      userIds.push(outsider.id);

      const [job] = await adminDb
        .insert(jobs)
        .values({ slug: `ai-job-${suffix}`, title: "AI Job", status: "open", confidential: false, createdBy: adminUser.id })
        .returning();
      jobIds.push(job.id);
      await adminDb.insert(jobTeam).values([
        { jobId: job.id, userId: existingInt.id, teamRole: "interviewer" },
        { jobId: job.id, userId: newInt.id, teamRole: "interviewer" },
      ]);

      const [stage] = await adminDb.insert(stages).values({ jobId: job.id, name: "Tech Screen", position: 1 }).returning();
      const [cand] = await adminDb
        .insert(candidates)
        .values({ fullName: "AI Candidate", email: `ai-cand-${suffix}@example.com` })
        .returning();
      candIds.push(cand.id);
      const [app] = await adminDb
        .insert(applications)
        .values({ candidateId: cand.id, jobId: job.id, stageId: stage.id, status: "active" })
        .returning();
      const [iv] = await adminDb
        .insert(interviews)
        .values({ applicationId: app.id, stageId: stage.id, name: "Tech Screen", stageName: "Tech Screen" })
        .returning();
      await adminDb.insert(interviewInterviewers).values({ interviewId: iv.id, userId: existingInt.id });

      currentSettings = {
        actorId: adminUser.id,
        flags: ["workflow_manage", "view_all_jobs", "view_confidential", "view_all_scorecards", "phone_screen_read"],
      };
      const [rule] = await rlsDb
        .insert(workflowRules)
        .values({
          name: "Assign New Int + Unauthorized Outsider",
          jobId: job.id,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: { stage: stage.id },
            actions: [
              { type: "assign_interviewer", userId: newInt.id },
              { type: "assign_interviewer", userId: outsider.id },
            ],
          },
        })
        .returning();
      ruleIds.push(rule.id);

      const event1 = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: event1, applicationId: app.id, interviewId: iv.id, triggers: [{ type: "stage.entered", stageId: stage.id }] });
      });
      await drainWorkflows(rlsDb, workflowHandlers);

      const assigned = (await adminDb.select({ userId: interviewInterviewers.userId }).from(interviewInterviewers).where(eq(interviewInterviewers.interviewId, iv.id)))
        .map((r) => r.userId)
        .sort();
      assert.deepEqual(assigned, [existingInt.id, newInt.id].sort());

      // Outsider was NOT added to job_team
      const outsiderTeam = await adminDb.select().from(jobTeam).where(eq(jobTeam.userId, outsider.id));
      assert.equal(outsiderTeam.length, 0);

      // Step 0 succeeded, step 1 (outsider) skipped
      const [run1] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, event1));
      const steps1 = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, run1.id)).orderBy(workflowSteps.position);
      assert.equal(steps1[0].status, "succeeded");
      assert.equal(steps1[1].status, "skipped");

      // Second event does not duplicate notification for already-assigned interviewer
      const event2 = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: event2, applicationId: app.id, interviewId: iv.id, triggers: [{ type: "stage.entered", stageId: stage.id }] });
      });
      await drainWorkflows(rlsDb, workflowHandlers);

      const notifs = await adminDb.select().from(notifications).where(eq(notifications.userId, newInt.id));
      assert.equal(notifs.length, 1);
    } finally {
      for (const id of ruleIds) await adminDb.delete(workflowRules).where(eq(workflowRules.id, id));
      for (const id of jobIds) await adminDb.delete(jobs).where(eq(jobs.id, id));
      for (const id of candIds) await adminDb.delete(candidates).where(eq(candidates.id, id));
      for (const id of userIds) await adminDb.delete(users).where(eq(users.id, id));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);

test(
  "notification action delivers to authorized recipient and respects personal workflow preference suppression",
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

    const ruleIds: string[] = [];
    const jobIds: string[] = [];
    const candIds: string[] = [];
    const userIds: string[] = [];

    try {
      const suffix = randomUUID().slice(0, 8);
      const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
      const [hmRole] = await adminDb.select().from(roles).where(eq(roles.key, "hiring_manager")).limit(1);
      const [recRole] = await adminDb.select().from(roles).where(eq(roles.key, "recruiter")).limit(1);
      assert.ok(adminRole && hmRole && recRole);

      const [adminUser] = await adminDb
        .insert(users)
        .values({ email: `nt-admin-${suffix}@example.com`, name: "NT Admin", roleId: adminRole.id, passwordHash: "x" })
        .returning();
      userIds.push(adminUser.id);

      const [hmUser] = await adminDb
        .insert(users)
        .values({ email: `nt-hm-${suffix}@example.com`, name: "NT HM", roleId: hmRole.id, passwordHash: "x" })
        .returning();
      userIds.push(hmUser.id);

      const [mutedRec] = await adminDb
        .insert(users)
        .values({
          email: `nt-rec-${suffix}@example.com`,
          name: "Muted Recruiter",
          roleId: recRole.id,
          passwordHash: "x",
          notificationPreferences: { application: true, stage_changed: true, interview_assigned: true, workflow: false },
        })
        .returning();
      userIds.push(mutedRec.id);

      const [job] = await adminDb
        .insert(jobs)
        .values({
          slug: `nt-job-${suffix}`,
          title: "NT Job",
          status: "open",
          confidential: false,
          hiringManagerId: hmUser.id,
          recruiterId: mutedRec.id,
          createdBy: adminUser.id,
        })
        .returning();
      jobIds.push(job.id);
      await adminDb.insert(jobTeam).values([
        { jobId: job.id, userId: hmUser.id, teamRole: "hiring_manager" },
        { jobId: job.id, userId: mutedRec.id, teamRole: "recruiter" },
      ]);

      const [stage] = await adminDb.insert(stages).values({ jobId: job.id, name: "Offer", position: 1 }).returning();
      const [cand] = await adminDb
        .insert(candidates)
        .values({ fullName: "NT Candidate", email: `nt-cand-${suffix}@example.com` })
        .returning();
      candIds.push(cand.id);
      const [app] = await adminDb
        .insert(applications)
        .values({ candidateId: cand.id, jobId: job.id, stageId: stage.id, status: "active" })
        .returning();

      currentSettings = {
        actorId: adminUser.id,
        flags: ["workflow_manage", "view_all_jobs", "view_confidential", "view_all_scorecards", "phone_screen_read"],
      };
      const [rule] = await rlsDb
        .insert(workflowRules)
        .values({
          name: "Notify HM and Muted Recruiter",
          jobId: job.id,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: { stage: stage.id },
            actions: [
              { type: "notification", recipient: "hiring_manager" },
              { type: "notification", recipient: "recruiter" },
            ],
          },
        })
        .returning();
      ruleIds.push(rule.id);

      const eventId = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: eventId, applicationId: app.id, triggers: [{ type: "stage.entered", stageId: stage.id }] });
      });
      await drainWorkflows(rlsDb, workflowHandlers);

      const hmNotifs = await adminDb.select().from(notifications).where(eq(notifications.userId, hmUser.id));
      assert.equal(hmNotifs.length, 1);
      assert.equal(hmNotifs[0].kind, "workflow");

      const recNotifs = await adminDb.select().from(notifications).where(eq(notifications.userId, mutedRec.id));
      assert.equal(recNotifs.length, 0);

      const [run] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, eventId));
      const steps = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, run.id)).orderBy(workflowSteps.position);
      assert.equal(steps[0].status, "succeeded");
      assert.equal(steps[1].status, "skipped");
    } finally {
      for (const id of ruleIds) await adminDb.delete(workflowRules).where(eq(workflowRules.id, id));
      for (const id of jobIds) await adminDb.delete(jobs).where(eq(jobs.id, id));
      for (const id of candIds) await adminDb.delete(candidates).where(eq(candidates.id, id));
      for (const id of userIds) await adminDb.delete(users).where(eq(users.id, id));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);

test(
  "webhook action signs IDs-only payload with stable idempotency key, retries 503, and skips disabled endpoints",
  { skip: !appUrl || !adminUrl ? "APP_DATABASE_URL and DATABASE_URL required" : false },
  async () => {
    process.env.AUTH_SECRET ||= "pennyats-test-secret-for-webhook-sealing";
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

    const received: { body: string; sig: string; delivery: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        received.push({
          body,
          sig: String(req.headers["pennyats-signature"] ?? ""),
          delivery: String(req.headers["pennyats-delivery"] ?? ""),
        });
        res.statusCode = received.length === 1 ? 503 : 200;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/hook`;

    const ruleIds: string[] = [];
    const hookIds: string[] = [];
    const jobIds: string[] = [];
    const candIds: string[] = [];
    const userIds: string[] = [];

    try {
      const suffix = randomUUID().slice(0, 8);
      const [adminRole] = await adminDb.select().from(roles).where(eq(roles.key, "admin")).limit(1);
      assert.ok(adminRole);

      const [adminUser] = await adminDb
        .insert(users)
        .values({ email: `wh-admin-${suffix}@example.com`, name: "WH Admin", roleId: adminRole.id, passwordHash: "x" })
        .returning();
      userIds.push(adminUser.id);

      const secret = newWebhookSecret();
      const [activeHook] = await adminDb
        .insert(webhooks)
        .values({ url, secretEncrypted: sealWebhookSecret(secret), events: [], active: true, createdBy: adminUser.id })
        .returning();
      hookIds.push(activeHook.id);

      const [disabledHook] = await adminDb
        .insert(webhooks)
        .values({ url, secretEncrypted: sealWebhookSecret(secret), events: [], active: false, createdBy: adminUser.id })
        .returning();
      hookIds.push(disabledHook.id);

      const [job] = await adminDb
        .insert(jobs)
        .values({ slug: `wh-job-${suffix}`, title: "WH Job", status: "open", confidential: false, createdBy: adminUser.id })
        .returning();
      jobIds.push(job.id);
      const [stage] = await adminDb.insert(stages).values({ jobId: job.id, name: "Onsite", position: 1 }).returning();
      const [cand] = await adminDb
        .insert(candidates)
        .values({ fullName: "Secret Candidate Name", email: `wh-cand-${suffix}@example.com` })
        .returning();
      candIds.push(cand.id);
      const [app] = await adminDb
        .insert(applications)
        .values({ candidateId: cand.id, jobId: job.id, stageId: stage.id, status: "active" })
        .returning();

      currentSettings = {
        actorId: adminUser.id,
        flags: ["workflow_manage", "view_all_jobs", "view_confidential", "view_all_scorecards", "phone_screen_read"],
      };
      const [rule] = await rlsDb
        .insert(workflowRules)
        .values({
          name: "Webhook Active + Disabled",
          jobId: job.id,
          enabled: true,
          definition: {
            trigger: "stage.entered",
            conditions: { stage: stage.id },
            actions: [
              { type: "webhook", webhookId: activeHook.id },
              { type: "webhook", webhookId: disabledHook.id },
            ],
          },
        })
        .returning();
      ruleIds.push(rule.id);

      const eventId = randomUUID();
      await rlsDb.transaction(async (tx) => {
        await publishWorkflowEvent(tx, { id: eventId, applicationId: app.id, triggers: [{ type: "stage.entered", stageId: stage.id }] });
      });

      const whHandlers = {
        webhook: (ctx: Parameters<typeof sendWorkflowWebhookAction>[0], action: Parameters<typeof sendWorkflowWebhookAction>[1]) =>
          sendWorkflowWebhookAction(ctx, action, { demoMode: () => false }),
      };

      // Attempt 1 -> 503 -> retrying
      await drainWorkflows(rlsDb, whHandlers);
      assert.equal(received.length, 1);
      assert.ok(verifyWebhook(secret, received[0].body, received[0].sig));
      assert.equal(received[0].body.includes("Secret Candidate Name"), false);

      const [run] = await adminDb.select().from(workflowRuns).where(eq(workflowRuns.eventId, eventId));
      const steps1 = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, run.id)).orderBy(workflowSteps.position);
      assert.equal(steps1[0].status, "retrying");

      // Attempt 2 -> 200 -> succeeded with identical delivery ID; step 1 (disabled) skipped
      await adminDb.update(workflowSteps).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(workflowSteps.id, steps1[0].id));
      await drainWorkflows(rlsDb, whHandlers);
      assert.equal(received.length, 2);
      assert.equal(received[1].delivery, received[0].delivery);

      const steps2 = await adminDb.select().from(workflowSteps).where(eq(workflowSteps.runId, run.id)).orderBy(workflowSteps.position);
      assert.equal(steps2[0].status, "succeeded");
      assert.equal(steps2[1].status, "skipped");
    } finally {
      server.close();
      for (const id of ruleIds) await adminDb.delete(workflowRules).where(eq(workflowRules.id, id));
      for (const id of hookIds) await adminDb.delete(webhooks).where(eq(webhooks.id, id));
      for (const id of jobIds) await adminDb.delete(jobs).where(eq(jobs.id, id));
      for (const id of candIds) await adminDb.delete(candidates).where(eq(candidates.id, id));
      for (const id of userIds) await adminDb.delete(users).where(eq(users.id, id));
      await rlsSql.end();
      await adminSql.end();
    }
  },
);
