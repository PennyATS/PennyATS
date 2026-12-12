import { isUuid } from "./validation";
import { workflowDefinition, type WorkflowAction } from "./workflow-definition";

/** Alphabetical keyset cursor. Rules have no created time, so pages follow name then id. */
export function encodeWorkflowRuleCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify([name, id])).toString("base64url");
}

export function decodeWorkflowRuleCursor(cursor: string): { ok: true; name: string; id: string } | { ok: false } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return { ok: false };
    const [name, id] = parsed;
    if (typeof name !== "string" || name.length < 1 || name.length > 200 || !isUuid(id)) return { ok: false };
    return { ok: true, name, id };
  } catch {
    return { ok: false };
  }
}

export type WorkflowRuleLabels = {
  stageNames: ReadonlyMap<string, string>;
  templateNames: ReadonlyMap<string, string>;
  userNames: ReadonlyMap<string, string>;
};

export type WorkflowRuleView = {
  id: string;
  name: string;
  enabled: boolean;
  generation: number;
  scope: "organization" | "job";
  job_id: string | null;
  job_title: string | null;
  confidential: boolean;
  trigger: string;
  conditions: {
    stage: string | null;
    source: string | null;
    tag: string | null;
    department: string | null;
  };
  actions: { type: WorkflowAction["type"]; summary: string }[];
};

const emptyConditions: WorkflowRuleView["conditions"] = { stage: null, source: null, tag: null, department: null };

/** Drop addresses and URLs. Rule text is configuration, not a place to return contact details. */
export function workflowRuleText(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!text || text.includes("@") || /https?:\/\//i.test(text)) return null;
  return text;
}

const recipient = { candidate: "the candidate", hiring_manager: "the hiring manager", recruiter: "the recruiter" } as const;

function actionSummary(action: WorkflowAction, labels: WorkflowRuleLabels): string {
  if (action.type === "tag") {
    const tag = workflowRuleText(action.tag);
    return tag ? `Add tag "${tag}"` : "Add a tag";
  }
  if (action.type === "email") {
    const name = workflowRuleText(labels.templateNames.get(action.templateId));
    const who = recipient[action.recipient];
    return name ? `Send email template "${name}" to ${who}` : `Send a saved email template to ${who}`;
  }
  if (action.type === "notification") return `Notify ${recipient[action.recipient]}`;
  if (action.type === "webhook") return "Call a configured webhook";
  const person = workflowRuleText(labels.userNames.get(action.userId));
  return person ? `Assign ${person} as interviewer` : "Assign a staff member as interviewer";
}

export function presentWorkflowRule(
  row: {
    id: string;
    name: string;
    enabled: boolean;
    generation: number;
    jobId: string | null;
    jobTitle: string | null;
    confidential: boolean | null;
    definition: unknown;
  },
  labels: WorkflowRuleLabels,
): WorkflowRuleView {
  const jobScoped = Boolean(row.jobId);
  const base = {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    generation: row.generation,
    scope: jobScoped ? "job" as const : "organization" as const,
    job_id: jobScoped ? row.jobId : null,
    job_title: jobScoped ? workflowRuleText(row.jobTitle) : null,
    confidential: jobScoped ? Boolean(row.confidential) : false,
  };
  const parsed = workflowDefinition.safeParse(row.definition);
  if (!parsed.success) {
    return { ...base, trigger: "unavailable", conditions: emptyConditions, actions: [] };
  }
  const stageId = parsed.data.conditions.stage;
  const stage = stageId ? workflowRuleText(labels.stageNames.get(stageId)) : null;
  return {
    ...base,
    trigger: parsed.data.trigger,
    conditions: {
      stage,
      source: workflowRuleText(parsed.data.conditions.source),
      tag: workflowRuleText(parsed.data.conditions.tag),
      department: workflowRuleText(parsed.data.conditions.department),
    },
    actions: parsed.data.actions.map((action) => ({ type: action.type, summary: actionSummary(action, labels) })),
  };
}

export function workflowRuleReferenceIds(definition: unknown): { stageIds: string[]; templateIds: string[]; userIds: string[] } {
  const parsed = workflowDefinition.safeParse(definition);
  if (!parsed.success) return { stageIds: [], templateIds: [], userIds: [] };
  const stageIds = parsed.data.conditions.stage ? [parsed.data.conditions.stage] : [];
  const templateIds: string[] = [];
  const userIds: string[] = [];
  for (const action of parsed.data.actions) {
    if (action.type === "email") templateIds.push(action.templateId);
    if (action.type === "assign_interviewer") userIds.push(action.userId);
  }
  return { stageIds, templateIds, userIds };
}
