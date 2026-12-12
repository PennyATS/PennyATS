import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { emailTemplates, interviewTemplates, jobs, stages, users, webhooks, workflowRules } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { ApiError } from "./api/handler";
import { canSeeJob } from "./hiring";
import type { WorkflowRuleInput } from "./workflow-rules-shared";
import {
  decodeWorkflowRuleCursor,
  encodeWorkflowRuleCursor,
  presentWorkflowRule,
  workflowRuleReferenceIds,
  type WorkflowRuleView,
} from "./workflow-rule-view";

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

/** Alphabetical pages of rules the caller can see. Job rules the caller cannot see are omitted. */
export async function listWorkflowRulesPage(query: { limit?: number; cursor?: string }): Promise<{ data: WorkflowRuleView[]; next_cursor: string | null }> {
  const limit = query.limit ?? 25;
  const decoded = query.cursor ? decodeWorkflowRuleCursor(query.cursor) : null;
  if (query.cursor && !decoded?.ok) {
    throw new ApiError("invalid_request", "Invalid cursor. Pass the `next_cursor` value from the previous page.");
  }
  const cursor = decoded && decoded.ok ? decoded : null;
  const rows = await db()
    .select({
      id: workflowRules.id,
      name: workflowRules.name,
      enabled: workflowRules.enabled,
      generation: workflowRules.generation,
      jobId: workflowRules.jobId,
      jobTitle: jobs.title,
      confidential: jobs.confidential,
      definition: workflowRules.definition,
    })
    .from(workflowRules)
    .leftJoin(jobs, eq(jobs.id, workflowRules.jobId))
    .where(and(
      or(isNull(workflowRules.jobId), isNotNull(jobs.id)),
      cursor ? sql`(${workflowRules.name}, ${workflowRules.id}) > (${cursor.name}, ${cursor.id}::uuid)` : undefined,
    ))
    .orderBy(asc(workflowRules.name), asc(workflowRules.id))
    .limit(limit + 1);

  const stageIds = new Set<string>();
  const templateIds = new Set<string>();
  const userIds = new Set<string>();
  for (const row of rows) {
    const ids = workflowRuleReferenceIds(row.definition);
    for (const id of ids.stageIds) stageIds.add(id);
    for (const id of ids.templateIds) templateIds.add(id);
    for (const id of ids.userIds) userIds.add(id);
  }
  const [stageRows, templateRows, userRows] = await Promise.all([
    stageIds.size
      ? db().select({ id: stages.id, name: stages.name }).from(stages).where(inArray(stages.id, [...stageIds]))
      : [],
    templateIds.size
      ? db().select({ id: emailTemplates.id, name: emailTemplates.name }).from(emailTemplates).where(inArray(emailTemplates.id, [...templateIds]))
      : [],
    userIds.size
      ? db().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...userIds]))
      : [],
  ]);
  const labels = {
    stageNames: new Map(stageRows.map((row) => [row.id, row.name])),
    templateNames: new Map(templateRows.map((row) => [row.id, row.name])),
    userNames: new Map(userRows.map((row) => [row.id, row.name])),
  };
  const page = rows.slice(0, limit).filter((row) => !row.jobId || row.jobTitle).map((row) => presentWorkflowRule(row, labels));
  const last = page[page.length - 1];
  return {
    data: page,
    next_cursor: rows.length > limit && last ? encodeWorkflowRuleCursor(last.name, last.id) : null,
  };
}
