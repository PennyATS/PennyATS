import { and, eq, isNull, or, sql } from "drizzle-orm";
import { activity, applications, candidates, jobs, workflowRules, workflowRuns, workflowSteps, type Db } from "@pennyats/db";
import { matchesWorkflow, workflowDefinition, type WorkflowTrigger } from "./workflow-definition";

export type WorkflowTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type WorkflowEvent = {
  id: string; applicationId: string; interviewId?: string;
  triggers: { type: WorkflowTrigger; stageId?: string | null }[];
  source?: string | null;
};

/** Only live domain writers call this inside their transaction. The activity or creation ID
 * identifies the occurrence. Imports, integrity observations and automation handlers never publish. */
export async function publishWorkflowEvent(tx: WorkflowTx, event: WorkflowEvent) {
  const [context] = await tx.select({ job: applications.jobId, stage: applications.stageId, tags: candidates.tags,
    source: candidates.source, department: jobs.department, confidential: jobs.confidential })
    .from(applications).innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId)).where(eq(applications.id, event.applicationId));
  if (!context) return;
  await tx.execute(sql`select set_config('pennyats.workflow_job', ${context.job}, true)`);
  try {
    const rules = await tx.select().from(workflowRules).where(and(eq(workflowRules.enabled, true),
      context.confidential ? eq(workflowRules.jobId, context.job) : or(eq(workflowRules.jobId, context.job), isNull(workflowRules.jobId))))
      .for("share");
    if (!rules.length) return;
    const [creation] = event.source === undefined ? await tx.select({ source: sql<string | null>`${activity.data}->>'source'` })
      .from(activity).where(and(eq(activity.applicationId, event.applicationId), or(eq(activity.type, "added"), eq(activity.type, "applied"))))
      .orderBy(activity.createdAt, activity.id).limit(1) : [];
    for (const rule of rules) {
      const parsed = workflowDefinition.safeParse(rule.definition);
      if (!parsed.success) continue;
      const match = event.triggers.find(trigger => matchesWorkflow(parsed.data, {
        ...context, source: event.source ?? creation?.source ?? context.source, trigger: trigger.type,
        stage: trigger.stageId === undefined ? context.stage : trigger.stageId,
      }));
      if (!match) continue;
      const rawActions = (rule.definition as { actions: unknown[] }).actions;
      try {
        await tx.transaction(async (sp) => {
          const [run] = await sp.insert(workflowRuns).values({ eventId: event.id, ruleId: rule.id, generation: rule.generation,
            trigger: match.type, jobId: context.job, applicationId: event.applicationId, interviewId: event.interviewId })
            .onConflictDoNothing().returning({ id: workflowRuns.id });
          if (run) await sp.insert(workflowSteps).values(rawActions.map((action, position) => ({ runId: run.id, position, action })));
        });
      } catch (err) {
        const code = (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
        if (code !== "42501") throw err;
      }
    }
  } finally {
    await tx.execute(sql`select set_config('pennyats.workflow_job', '', true)`).catch(() => {});
  }
}
