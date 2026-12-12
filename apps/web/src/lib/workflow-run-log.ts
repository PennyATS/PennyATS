import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { emailTemplates, jobs, users, workflowRules, workflowRuns, workflowSteps, type Db } from "@pennyats/db";
import { isUuid } from "./validation";
import { workflowAction } from "./workflow-definition";
import { WORKFLOW_TRIGGERS } from "./workflow-rules-shared";

/** One page of the Admin run log. Offset pages stay stable because retries do not change `created_at`. */
export const WORKFLOW_RUN_PAGE_SIZE = 25;

function withinRetention() {
  return sql`${workflowRuns.createdAt} > now() - interval '90 days'`;
}

export type WorkflowRunStatus =
  | "completed"
  | "skipped"
  | "throttled"
  | "cancelled"
  | "partial"
  | "failed"
  | "retrying"
  | "queued"
  | "delivering";

export type WorkflowStepOutcome =
  | "completed"
  | "skipped"
  | "throttled"
  | "cancelled"
  | "failed"
  | "retrying"
  | "queued"
  | "delivering";

export const WORKFLOW_RUN_STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  completed: "Completed",
  skipped: "Skipped",
  throttled: "Throttled",
  cancelled: "Cancelled",
  partial: "Failed in part",
  failed: "Failed",
  retrying: "Retry scheduled",
  queued: "Queued",
  delivering: "Delivering",
};

const STEP_OUTCOME_LABEL: Record<WorkflowStepOutcome, string> = {
  completed: "Completed",
  skipped: "Skipped",
  throttled: "Throttled",
  cancelled: "Cancelled",
  failed: "Failed",
  retrying: "Retry scheduled",
  queued: "Queued",
  delivering: "Delivering",
};

/** Fixed sentences only. Anything else (SMTP text, URLs, addresses) becomes the generic line. */
const SAFE_REASONS: Record<string, string> = {
  rule_changed: "Cancelled because the rule was edited or paused.",
  expired: "This action expired before it finished.",
  invalid_action: "The saved action does not match the rule.",
  permission_denied: "Skipped because the approver cannot do this on the job.",
  skipped: "Skipped.",
  throttled: "Waiting because a rate limit was reached.",
  transient_failure: "Temporary failure. A retry is scheduled.",
  retries_exhausted: "Failed after retries.",
  action_unavailable: "This action is not available.",
  failed: "Failed.",
  delivering: "Delivery is in progress.",
};

export type WorkflowRunStepView = {
  position: number;
  actionLabel: string;
  outcome: WorkflowStepOutcome;
  outcomeLabel: string;
  attempts: number;
  nextRetryAt: string | null;
  reason: string | null;
};

export type WorkflowRunView = {
  id: string;
  ruleId: string;
  ruleName: string;
  generation: number;
  triggerLabel: string;
  jobTitle: string;
  confidential: boolean;
  createdAt: string;
  status: WorkflowRunStatus;
  statusLabel: string;
  nextRetryAt: string | null;
  steps: WorkflowRunStepView[];
};

export type WorkflowRunSource = {
  id: string;
  ruleId: string;
  ruleName: string | null;
  generation: number;
  trigger: string;
  jobTitle: string | null;
  confidential: boolean | null;
  createdAt: Date;
  steps: {
    position: number;
    action: unknown;
    status: string;
    attempts: number;
    reason: string | null;
    dueAt: Date;
  }[];
};

export type WorkflowRunLabels = {
  templateNames: ReadonlyMap<string, string>;
  userNames: ReadonlyMap<string, string>;
};

type StepKind = "throttled" | "delivering" | "retrying" | "queued" | "succeeded" | "skipped" | "cancelled" | "failed";

export function redactWorkflowReason(reason: string | null, status: string): string | null {
  if (status === "succeeded") return null;
  if (reason == null || reason === "") {
    if (status === "retrying") return SAFE_REASONS.transient_failure;
    return null;
  }
  return SAFE_REASONS[reason] ?? "The action did not complete.";
}

export function workflowStepOutcome(status: string, reason: string | null): WorkflowStepOutcome {
  if ((status === "queued" || status === "retrying") && reason === "throttled") return "throttled";
  switch (status) {
    case "succeeded":
      return "completed";
    case "skipped":
      return "skipped";
    case "cancelled":
      return "cancelled";
    case "failed":
      return "failed";
    case "retrying":
      return "retrying";
    case "delivering":
      return "delivering";
    case "queued":
      return "queued";
    default:
      return "failed";
  }
}

function stepKind(status: string, reason: string | null): StepKind {
  const outcome = workflowStepOutcome(status, reason);
  if (outcome === "completed") return "succeeded";
  if (outcome === "failed") return "failed";
  return outcome;
}

export function deriveWorkflowRunStatus(steps: { status: string; reason: string | null }[]): WorkflowRunStatus {
  if (steps.length === 0) return "queued";
  const kinds = steps.map((step) => stepKind(step.status, step.reason));
  if (kinds.includes("throttled")) return "throttled";
  if (kinds.includes("delivering")) return "delivering";
  if (kinds.includes("retrying")) return "retrying";
  if (kinds.includes("queued")) return "queued";
  const set = new Set(kinds);
  if (set.size === 1 && set.has("succeeded")) return "completed";
  if (set.size === 1 && set.has("skipped")) return "skipped";
  if (set.size === 1 && set.has("cancelled")) return "cancelled";
  if (set.size === 1 && set.has("failed")) return "failed";
  if (set.has("failed")) return "partial";
  if (set.has("cancelled")) return "cancelled";
  if (set.has("succeeded")) return "completed";
  return "failed";
}

function referencedIds(action: unknown): { templateId?: string; userId?: string } {
  const parsed = workflowAction.safeParse(action);
  if (!parsed.success) return {};
  if (parsed.data.type === "email") return { templateId: parsed.data.templateId };
  if (parsed.data.type === "assign_interviewer") return { userId: parsed.data.userId };
  return {};
}

export function workflowActionLabel(action: unknown, labels: WorkflowRunLabels): string {
  const parsed = workflowAction.safeParse(action);
  if (!parsed.success) return "Unrecognized action";
  const value = parsed.data;
  if (value.type === "tag") return `Add tag "${value.tag.replace(/\s+/g, " ").slice(0, 120)}"`;
  if (value.type === "email") {
    const who = value.recipient === "candidate" ? "the candidate" : value.recipient === "hiring_manager" ? "the hiring manager" : "the recruiter";
    const name = labels.templateNames.get(value.templateId);
    return name ? `Send email template "${name}" to ${who}` : `Send a saved email template to ${who}`;
  }
  if (value.type === "notification") {
    return `Notify ${value.recipient === "hiring_manager" ? "the hiring manager" : "the recruiter"}`;
  }
  if (value.type === "webhook") return "Call a configured webhook";
  const person = labels.userNames.get(value.userId);
  return person ? `Assign ${person} as interviewer` : "Assign a staff member as interviewer";
}

function iso(date: Date | null | undefined): string | null {
  if (!date) return null;
  const time = date.getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function triggerLabel(trigger: string): string {
  return WORKFLOW_TRIGGERS.find((item) => item.value === trigger)?.label ?? "Hiring event";
}

export function presentWorkflowRun(source: WorkflowRunSource, labels: WorkflowRunLabels): WorkflowRunView {
  const steps = [...source.steps].sort((a, b) => a.position - b.position).map((step) => {
    const outcome = workflowStepOutcome(step.status, step.reason);
    const waiting = outcome === "retrying" || outcome === "throttled";
    return {
      position: step.position,
      actionLabel: workflowActionLabel(step.action, labels),
      outcome,
      outcomeLabel: STEP_OUTCOME_LABEL[outcome],
      attempts: step.attempts,
      nextRetryAt: waiting ? iso(step.dueAt) : null,
      reason: redactWorkflowReason(step.reason, step.status),
    };
  });
  const status = deriveWorkflowRunStatus(source.steps);
  const retryTimes = steps.map((step) => step.nextRetryAt).filter((value): value is string => value != null).sort();
  return {
    id: source.id,
    ruleId: source.ruleId,
    ruleName: source.ruleName?.trim() || "Removed rule",
    generation: source.generation,
    triggerLabel: triggerLabel(source.trigger),
    jobTitle: source.jobTitle?.trim() || "Job no longer available",
    confidential: Boolean(source.confidential),
    createdAt: iso(source.createdAt) ?? new Date(0).toISOString(),
    status,
    statusLabel: WORKFLOW_RUN_STATUS_LABEL[status],
    nextRetryAt: retryTimes[0] ?? null,
    steps,
  };
}

export function workflowRunLogHref(input: { ruleId?: string | null; page?: number | null } = {}): string {
  const params = new URLSearchParams();
  if (input.ruleId && isUuid(input.ruleId)) params.set("rule", input.ruleId);
  if (input.page && input.page > 1) params.set("page", String(input.page));
  const query = params.toString();
  return query ? `/settings/automations/runs?${query}` : "/settings/automations/runs";
}

const runColumns = {
  id: workflowRuns.id,
  ruleId: workflowRuns.ruleId,
  ruleName: workflowRules.name,
  generation: workflowRuns.generation,
  trigger: workflowRuns.trigger,
  jobTitle: jobs.title,
  confidential: jobs.confidential,
  createdAt: workflowRuns.createdAt,
};

async function labelsFor(database: Db, actions: unknown[]): Promise<WorkflowRunLabels> {
  const templateIds = new Set<string>();
  const userIds = new Set<string>();
  for (const action of actions) {
    const ids = referencedIds(action);
    if (ids.templateId) templateIds.add(ids.templateId);
    if (ids.userId) userIds.add(ids.userId);
  }
  const [templates, people] = await Promise.all([
    templateIds.size
      ? database.select({ id: emailTemplates.id, name: emailTemplates.name }).from(emailTemplates).where(inArray(emailTemplates.id, [...templateIds]))
      : [],
    userIds.size
      ? database.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...userIds]))
      : [],
  ]);
  return {
    templateNames: new Map(templates.map((row) => [row.id, row.name])),
    userNames: new Map(people.map((row) => [row.id, row.name])),
  };
}

async function stepsFor(database: Db, runIds: string[]) {
  if (runIds.length === 0) return [];
  return database
    .select({
      runId: workflowSteps.runId,
      position: workflowSteps.position,
      action: workflowSteps.action,
      status: workflowSteps.status,
      attempts: workflowSteps.attempts,
      reason: workflowSteps.reason,
      dueAt: workflowSteps.dueAt,
    })
    .from(workflowSteps)
    .where(inArray(workflowSteps.runId, runIds))
    .orderBy(asc(workflowSteps.position), asc(workflowSteps.id));
}

function assemble(
  rows: {
    id: string;
    ruleId: string;
    ruleName: string | null;
    generation: number;
    trigger: string;
    jobTitle: string | null;
    confidential: boolean | null;
    createdAt: Date;
  }[],
  steps: Awaited<ReturnType<typeof stepsFor>>,
  labels: WorkflowRunLabels,
): WorkflowRunView[] {
  const byRun = new Map<string, WorkflowRunSource["steps"]>();
  for (const step of steps) {
    const list = byRun.get(step.runId) ?? [];
    list.push(step);
    byRun.set(step.runId, list);
  }
  return rows.map((row) => presentWorkflowRun({ ...row, steps: byRun.get(row.id) ?? [] }, labels));
}

export async function listWorkflowRuns(
  database: Db,
  input: { ruleId?: string | null; page?: number; limit?: number } = {},
): Promise<{ runs: WorkflowRunView[]; hasMore: boolean }> {
  const limit = Math.min(100, Math.max(1, input.limit ?? WORKFLOW_RUN_PAGE_SIZE));
  const page = Math.min(1000, Math.max(1, input.page ?? 1));
  const rows = await database
    .select(runColumns)
    .from(workflowRuns)
    .leftJoin(workflowRules, eq(workflowRules.id, workflowRuns.ruleId))
    .leftJoin(jobs, eq(jobs.id, workflowRuns.jobId))
    .where(and(withinRetention(), input.ruleId && isUuid(input.ruleId) ? eq(workflowRuns.ruleId, input.ruleId) : undefined))
    .orderBy(desc(workflowRuns.createdAt), desc(workflowRuns.id))
    .limit(limit + 1)
    .offset((page - 1) * limit);
  const pageRows = rows.slice(0, limit);
  const steps = await stepsFor(database, pageRows.map((row) => row.id));
  const labels = await labelsFor(database, steps.map((step) => step.action));
  return { runs: assemble(pageRows, steps, labels), hasMore: rows.length > limit };
}

export async function getWorkflowRun(database: Db, id: string): Promise<WorkflowRunView | null> {
  if (!isUuid(id)) return null;
  const [row] = await database
    .select(runColumns)
    .from(workflowRuns)
    .leftJoin(workflowRules, eq(workflowRules.id, workflowRuns.ruleId))
    .leftJoin(jobs, eq(jobs.id, workflowRuns.jobId))
    .where(and(eq(workflowRuns.id, id), withinRetention()))
    .limit(1);
  if (!row) return null;
  const steps = await stepsFor(database, [row.id]);
  const labels = await labelsFor(database, steps.map((step) => step.action));
  return assemble([row], steps, labels)[0] ?? null;
}
