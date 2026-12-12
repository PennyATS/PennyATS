import { isUuid } from "./validation";
import {
  liveTriggers,
  workflowDefinition,
  type WorkflowAction,
  type WorkflowDefinition,
  type WorkflowTrigger,
} from "./workflow-definition";

export type TriggerMeta = {
  value: WorkflowTrigger;
  label: string;
  description: string;
  available: boolean;
  note?: string;
};

export const WORKFLOW_TRIGGERS: readonly TriggerMeta[] = [
  { value: "application.received", label: "Application received", description: "Runs when a new application is created.", available: true },
  { value: "stage.entered", label: "Entered stage", description: "Runs when an active application enters a stage.", available: true },
  { value: "stage.left", label: "Left stage", description: "Runs when an active application moves out of a stage.", available: true },
  { value: "application.rejected", label: "Application rejected", description: "Runs when an application is marked rejected.", available: true },
  { value: "application.hired", label: "Application hired", description: "Runs when an application is marked hired.", available: true },
  { value: "interview.scheduled", label: "Interview scheduled", description: "Runs when an interview is scheduled or rescheduled.", available: true },
  { value: "feedback.submitted", label: "Feedback submitted", description: "Runs when an interviewer submits a scorecard for the first time.", available: true },
  { value: "sla.breached", label: "SLA breached (coming with #310)", description: "Runs when a stage or hiring SLA alert triggers.", available: false, note: "Available once SLA alerts (#310) are enabled." },
];

export const WORKFLOW_ACTION_TYPES: readonly { value: WorkflowAction["type"]; label: string; description: string }[] = [
  { value: "tag", label: "Add candidate tag", description: "Adds a tag to the candidate profile." },
  { value: "email", label: "Send email template", description: "Sends a saved email template to the candidate, hiring manager, or recruiter." },
  { value: "notification", label: "Send in-app notification", description: "Notifies the job's hiring manager or recruiter in PennyATS." },
  { value: "webhook", label: "Send outgoing webhook", description: "Dispatches a signed event to a configured webhook endpoint." },
  { value: "assign_interviewer", label: "Assign interviewer", description: "Adds a staff member as an interviewer on the application's interview." },
];

export type WorkflowRuleInput = {
  name: string;
  jobId: string | null;
  definition: WorkflowDefinition;
};

export type RuleCatalog = {
  jobs: { id: string; title: string; confidential: boolean; department: string | null }[];
  stages: { id: string; jobId: string; name: string }[];
  emailTemplates: { id: string; name: string }[];
  webhooks: { id: string; url: string; active: boolean }[];
  users: { id: string; name: string; email: string }[];
  interviewTemplates: { id: string; stageId: string; name: string }[];
  /** Stage IDs that already have a stage-entry auto-email configured (#64), mapped to template name. */
  stageEmailTemplates: Record<string, string>;
};

export type RuleSummary = {
  triggerText: string;
  scopeText: string;
  conditionsText: string[];
  actionSteps: string[];
  orderNote: string;
  warnings: string[];
};

const liveTriggerSet = new Set<string>(liveTriggers);

export function parseWorkflowRuleInput(raw: {
  name: unknown;
  jobId?: unknown;
  definition: unknown;
}): { ok: true; value: WorkflowRuleInput } | { ok: false; error: string } {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 120) {
    return { ok: false, error: "Rule name must be between 1 and 120 characters." };
  }
  const jobIdRaw = typeof raw.jobId === "string" && raw.jobId.trim() ? raw.jobId.trim() : null;
  if (jobIdRaw && !isUuid(jobIdRaw)) {
    return { ok: false, error: "Selected job scope is invalid." };
  }
  const parsed = workflowDefinition.safeParse(raw.definition);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: first ? `${first.path.join(".") || "Rule"}: ${first.message}` : "Invalid workflow rule definition." };
  }
  if (!liveTriggerSet.has(parsed.data.trigger)) {
    return { ok: false, error: "That trigger is not available yet." };
  }
  if (jobIdRaw && parsed.data.conditions.job && parsed.data.conditions.job !== jobIdRaw) {
    return { ok: false, error: "Job condition must match the rule's job scope." };
  }
  return { ok: true, value: { name, jobId: jobIdRaw, definition: parsed.data } };
}

export function summarizeWorkflowRule(
  input: { jobId: string | null; definition: WorkflowDefinition },
  catalog: RuleCatalog,
): RuleSummary {
  const { jobId, definition } = input;
  const triggerMeta = WORKFLOW_TRIGGERS.find((t) => t.value === definition.trigger);
  const stageMap = new Map(catalog.stages.map((s) => [s.id, s]));
  const jobMap = new Map(catalog.jobs.map((j) => [j.id, j]));
  const tplMap = new Map(catalog.emailTemplates.map((t) => [t.id, t]));
  const whMap = new Map(catalog.webhooks.map((w) => [w.id, w]));
  const userMap = new Map(catalog.users.map((u) => [u.id, u]));
  const itMap = new Map(catalog.interviewTemplates.map((i) => [i.id, i]));

  const scopedJob = jobId ? jobMap.get(jobId) : null;
  const scopeText = scopedJob
    ? `Applies only to ${scopedJob.title}${scopedJob.confidential ? " (confidential)" : ""}.`
    : "Applies to all non-confidential jobs in this workspace.";

  const targetStage = definition.conditions.stage ? stageMap.get(definition.conditions.stage) : null;
  const triggerText = targetStage && (definition.trigger === "stage.entered" || definition.trigger === "stage.left")
    ? `${triggerMeta?.label ?? definition.trigger}: ${targetStage.name}`
    : (triggerMeta?.label ?? definition.trigger);

  const conditionsText: string[] = [];
  if (definition.conditions.stage) {
    conditionsText.push(`Stage is "${targetStage?.name ?? definition.conditions.stage}"`);
  }
  if (definition.conditions.department) {
    conditionsText.push(`Department is "${definition.conditions.department}"`);
  }
  if (definition.conditions.source) {
    conditionsText.push(`Source is "${definition.conditions.source}"`);
  }
  if (definition.conditions.tag) {
    conditionsText.push(`Candidate has tag "${definition.conditions.tag}"`);
  }

  const recipientLabel = (r: "candidate" | "hiring_manager" | "recruiter") =>
    r === "candidate" ? "the candidate" : r === "hiring_manager" ? "the hiring manager" : "the recruiter";

  const warnings: string[] = [];
  const actionSteps = definition.actions.map((action, index) => {
    const n = index + 1;
    if (action.type === "tag") {
      return `${n}. Add tag "${action.tag}" to the candidate`;
    }
    if (action.type === "email") {
      const tplName = tplMap.get(action.templateId)?.name ?? "selected template";
      const rejectedNote = action.recipient === "candidate"
        ? (action.allowRejected ? " (includes rejected candidates)" : " (skips rejected candidates)")
        : "";
      return `${n}. Send email template "${tplName}" to ${recipientLabel(action.recipient)}${rejectedNote}`;
    }
    if (action.type === "notification") {
      return `${n}. Send in-app notification to ${recipientLabel(action.recipient)}`;
    }
    if (action.type === "webhook") {
      const url = whMap.get(action.webhookId)?.url ?? "selected webhook";
      return `${n}. Send outgoing webhook to ${url}`;
    }
    const person = userMap.get(action.userId)?.name ?? "selected interviewer";
    const itName = action.interviewTemplateId ? itMap.get(action.interviewTemplateId)?.name : null;
    return itName
      ? `${n}. Assign ${person} to interview "${itName}"`
      : `${n}. Assign ${person} as interviewer`;
  });

  if (definition.actions.some((a) => a.type === "tag")) {
    warnings.push("Candidate tags are stored on the candidate profile and appear across all of that candidate's applications.");
  }

  const candidateEmails = definition.actions.filter(
    (a): a is Extract<WorkflowAction, { type: "email" }> => a.type === "email" && a.recipient === "candidate",
  );
  if (candidateEmails.some((a) => a.allowRejected)) {
    warnings.push("This rule is explicitly opted in to email rejected candidates.");
  }

  if (definition.trigger === "stage.entered" && candidateEmails.length > 0) {
    if (definition.conditions.stage) {
      const existing = catalog.stageEmailTemplates[definition.conditions.stage];
      if (existing) {
        warnings.push(`Stage-email overlap: this stage already sends "${existing}" automatically on stage entry.`);
      }
    } else {
      const relevantStages = jobId ? catalog.stages.filter((s) => s.jobId === jobId) : catalog.stages;
      const overlapping = relevantStages.filter((s) => catalog.stageEmailTemplates[s.id]);
      if (overlapping.length > 0) {
        warnings.push(
          `Stage-email overlap: ${overlapping.length} stage${overlapping.length === 1 ? "" : "s"} in scope already send automatic stage-entry emails.`,
        );
      }
    }
  }

  return {
    triggerText,
    scopeText,
    conditionsText,
    actionSteps,
    orderNote: "Actions run in order (1 to N). A permanent failure stops only that step; later independent steps can still proceed.",
    warnings,
  };
}
