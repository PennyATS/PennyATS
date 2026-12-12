import { and, eq, lt, sql } from "drizzle-orm";
import { applications, interviews, jobs, jobTeam, roles, users, workflowRules, workflowRuns, workflowSteps, type Db } from "@pennyats/db";
import { actorFlags } from "./db-context";
import { can, jobPermissionsFrom, type Permission } from "./permissions";
import { effectivePermissions } from "./role-rules";
import { retryDelay, workflowAction, workflowDefinition, type WorkflowAction } from "./workflow-definition";
import type { WorkflowTx } from "./workflow-events";

export type ActionResult = "succeeded" | "skipped" | "failed" | "retry" | "delivering";
export type ActionContext = { tx: WorkflowTx; key: string; jobId: string; applicationId: string | null;
  candidateId: string | null; interviewId: string | null; actorType: "system" };
// Handlers apply local effects or persist uniquely keyed delivery intents in this transaction.
// External transports must reauthorize at delivery and report the actual outcome for this step.
export type WorkflowHandlers = {
  [K in WorkflowAction["type"]]?: (ctx: ActionContext, action: Extract<WorkflowAction, { type: K }>) => Promise<ActionResult>;
};
const permissions: Record<WorkflowAction["type"], Permission> = {
  tag: "candidates.edit", email: "email.send", notification: "applications.view", webhook: "settings.manage", assign_interviewer: "interviews.schedule",
};

async function budget(tx: WorkflowTx, key: string, limit: number) {
  const rows = await tx.execute(sql`
    insert into workflow_budgets(key, minute, used) values (${key}, date_trunc('minute', now()), 1)
    on conflict (key) do update set minute = excluded.minute,
      used = case when workflow_budgets.minute = excluded.minute then workflow_budgets.used + 1 else 1 end
    where workflow_budgets.minute <> excluded.minute or workflow_budgets.used < ${limit}
    returning key`);
  return rows.length > 0;
}

async function authorize(tx: WorkflowTx, rule: typeof workflowRules.$inferSelect, run: typeof workflowRuns.$inferSelect, action: WorkflowAction) {
  if (!rule.approvedBy || (rule.jobId && rule.jobId !== run.jobId)) return null;
  const [job] = await tx.select({ confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, run.jobId));
  if (!job || (job.confidential && rule.jobId === null)) return null;
  const [user] = await tx.select({ id: users.id, role: roles.key, roleRow: roles }).from(users)
    .innerJoin(roles, eq(roles.id, users.roleId)).where(and(eq(users.id, rule.approvedBy), eq(users.active, true)));
  if (!user) return null;
  const team = await tx.select({ jobId: jobTeam.jobId, teamRole: jobTeam.teamRole }).from(jobTeam)
    .where(and(eq(jobTeam.userId, user.id), eq(jobTeam.jobId, run.jobId)));
  const actor = { ...user, permissions: effectivePermissions(user.roleRow, null), jobPermissions: jobPermissionsFrom(team) };
  const workspaceAccess = can(actor, "jobs.view_all") && (!job.confidential || can(actor, "jobs.view_confidential"));
  if ((!team.length && !workspaceAccess) || !can(actor, "settings.manage") || !can(actor, permissions[action.type], { jobId: run.jobId })) return null;
  return actor;
}

class Throttled extends Error {}

async function processOne(database: Db, handlers: WorkflowHandlers) {
  return database.transaction(async tx => {
    await tx.execute(sql`select set_config('pennyats.flags', 'workflow_worker,system', true), set_config('pennyats.actor_id', '', true)`);
    const [step] = await tx.select().from(workflowSteps).where(sql`
      ${workflowSteps.status} in ('queued','retrying') and ${workflowSteps.dueAt} <= now()
      and not exists (select 1 from workflow_steps earlier where earlier.run_id = ${workflowSteps.runId}
        and earlier.position < ${workflowSteps.position} and earlier.status in ('queued','retrying','delivering'))`)
      .orderBy(workflowSteps.dueAt, workflowSteps.id).limit(1).for("update", { skipLocked: true });
    if (!step) return false;
    const [run] = await tx.select().from(workflowRuns).where(eq(workflowRuns.id, step.runId));
    const save = (status: string, reason: string | null, attempts = step.attempts, delay = 0) =>
      tx.update(workflowSteps).set({ status, reason, attempts, dueAt: sql`now() + make_interval(secs => ${delay}::int)` }).where(eq(workflowSteps.id, step.id));
    // An editor takes the same transaction lock before changing a generation. Never wait
    // for it while holding a step lock that the editor needs to cancel.
    const [gate] = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${run.ruleId}, 345)) as locked`);
    if (!gate.locked) { await save(step.status, step.reason, step.attempts, 1); return true; }
    const [rule] = await tx.select().from(workflowRules).where(eq(workflowRules.id, run.ruleId));
    if (!rule?.enabled || rule.generation !== run.generation) { await save("cancelled", "rule_changed"); return true; }
    if (Date.now() - run.createdAt.getTime() >= 86400000) { await save("failed", "expired"); return true; }
    const parsed = workflowAction.safeParse(step.action);
    const definition = workflowDefinition.safeParse(rule.definition);
    if (!parsed.success || !definition.success || JSON.stringify(parsed.data) !== JSON.stringify(definition.data.actions[step.position])) {
      await save("failed", "invalid_action"); return true;
    }
    const action = parsed.data;
    const actor = await authorize(tx, rule, run, action);
    if (!actor) { await save("skipped", "permission_denied"); return true; }
    const handler = handlers[action.type] as ((ctx: ActionContext, value: WorkflowAction) => Promise<ActionResult>) | undefined;
    if (!handler) { await save("failed", "action_unavailable"); return true; }
    const attempts = step.attempts + 1;
    let destination: string | null | undefined;
    if (action.type === "webhook") {
      destination = action.webhookId;
    } else if (action.type === "email") {
      if (action.recipient === "candidate") {
        destination = run.applicationId
          ? (await tx.select({ candidateId: applications.candidateId }).from(applications)
              .where(and(eq(applications.id, run.applicationId), eq(applications.jobId, run.jobId))))[0]?.candidateId
          : null;
      } else {
        destination = (await tx.select({ recruiterId: jobs.recruiterId, hiringManagerId: jobs.hiringManagerId }).from(jobs)
          .where(eq(jobs.id, run.jobId)))[0]?.[action.recipient === "recruiter" ? "recruiterId" : "hiringManagerId"];
      }
      if (!destination) { await save("skipped", "skipped", attempts); return true; }
    }
    let result: ActionResult;
    try {
      await tx.transaction(async limits => {
        if (
          (step.position === 0 && !step.attempts && !(await budget(limits, rule.id, 60))) ||
          !(await budget(limits, "instance", 300)) ||
          (destination && !(await budget(limits, destination, 30)))
        ) throw new Throttled();
      });
      result = await tx.transaction(async effect => {
        const flags = actorFlags(actor)!;
        await effect.execute(sql`select set_config('pennyats.flags', ${flags.flags.join(",")}, true), set_config('pennyats.actor_id', ${actor.id}, true)`);
        const [app] = run.applicationId ? await effect.select().from(applications)
          .where(and(eq(applications.id, run.applicationId), eq(applications.jobId, run.jobId))).for("share") : [];
        if (run.applicationId && !app) return "skipped";
        if (run.interviewId && (!app || !(await effect.select({ id: interviews.id }).from(interviews)
          .where(and(eq(interviews.id, run.interviewId), eq(interviews.applicationId, app.id)))).length)) return "skipped";
        if (action.type === "email" && action.recipient === "candidate" && app?.status === "rejected" && !action.allowRejected) return "skipped";
        const outcome = await handler({ tx: effect, key: step.id, jobId: run.jobId, applicationId: run.applicationId,
          candidateId: app?.candidateId ?? null, interviewId: run.interviewId, actorType: "system" }, action);
        if (outcome === "retry") throw new Error("Retry workflow action");
        return outcome;
      });
    } catch (err) {
      if (err instanceof Throttled) { await save(step.status, "throttled", step.attempts, 60); return true; }
      result = "retry";
    }
    await tx.execute(sql`select set_config('pennyats.flags', 'workflow_worker,system', true), set_config('pennyats.actor_id', '', true)`);
    const delay = retryDelay(attempts);
    if (result === "retry" && delay !== null) await save("retrying", "transient_failure", attempts, delay);
    else if (result === "retry") await save("failed", "retries_exhausted", attempts);
    else await save(result, result === "succeeded" ? null : result, attempts);
    return true;
  });
}

export async function drainWorkflows(database: Db, handlers: WorkflowHandlers, limit = 100) {
  let processed = 0;
  while (processed < limit && await processOne(database, handlers)) processed++;
  await database.transaction(async tx => {
    await tx.execute(sql`select set_config('pennyats.flags', 'workflow_worker', true)`);
    await tx.delete(workflowRuns).where(lt(workflowRuns.createdAt, sql`now() - interval '90 days'`));
    await tx.execute(sql`delete from workflow_budgets where minute < now() - interval '1 day'`);
  });
  return processed;
}
