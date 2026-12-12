import { and, eq } from "drizzle-orm";
import { emailTemplates, interviewTemplates, jobs, stages, users, webhooks } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { canSeeJob } from "./hiring";
import type { WorkflowRuleInput } from "./workflow-rules-shared";

export * from "./workflow-rules-shared";

export async function validateWorkflowRuleReferences(
  user: SessionUser,
  input: WorkflowRuleInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { jobId, definition } = input;
  if (jobId) {
    if (!(await canSeeJob(user, jobId))) {
      return { ok: false, error: "You do not have access to the selected job." };
    }
  }
  if (definition.conditions.job) {
    if (!(await canSeeJob(user, definition.conditions.job))) {
      return { ok: false, error: "You do not have access to the job in conditions." };
    }
    if (!jobId) {
      const [j] = await db().select({ confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, definition.conditions.job));
      if (j?.confidential) {
        return { ok: false, error: "Confidential jobs require scoping the rule directly to that job." };
      }
    }
  }
  if (definition.conditions.stage) {
    const [stage] = await db().select({ id: stages.id, jobId: stages.jobId }).from(stages).where(eq(stages.id, definition.conditions.stage));
    if (!stage || !(await canSeeJob(user, stage.jobId))) {
      return { ok: false, error: "Selected stage is not available." };
    }
    if (jobId && stage.jobId !== jobId) {
      return { ok: false, error: "Selected stage does not belong to the scoped job." };
    }
    if (!jobId) {
      const [stageJob] = await db().select({ confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, stage.jobId));
      if (stageJob?.confidential) {
        return { ok: false, error: "Stages on a confidential job require scoping the rule to that job." };
      }
    }
  }
  for (const action of definition.actions) {
    if (action.type === "email") {
      const [tpl] = await db().select({ id: emailTemplates.id }).from(emailTemplates).where(eq(emailTemplates.id, action.templateId));
      if (!tpl) return { ok: false, error: "Selected email template does not exist." };
    } else if (action.type === "webhook") {
      const [wh] = await db().select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.id, action.webhookId));
      if (!wh) return { ok: false, error: "Selected webhook endpoint does not exist." };
    } else if (action.type === "assign_interviewer") {
      const [u] = await db().select({ id: users.id }).from(users).where(and(eq(users.id, action.userId), eq(users.active, true)));
      if (!u) return { ok: false, error: "Selected interviewer must be an active user." };
      if (action.interviewTemplateId) {
        const [it] = await db()
          .select({ id: interviewTemplates.id, jobId: stages.jobId })
          .from(interviewTemplates)
          .innerJoin(stages, eq(stages.id, interviewTemplates.stageId))
          .where(eq(interviewTemplates.id, action.interviewTemplateId));
        if (!it || !(await canSeeJob(user, it.jobId))) {
          return { ok: false, error: "Selected interview template is not available." };
        }
        if (jobId && it.jobId !== jobId) {
          return { ok: false, error: "Selected interview template does not belong to the scoped job." };
        }
      }
    }
  }
  return { ok: true };
}
