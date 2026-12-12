import { z } from "zod";

export const liveTriggers = ["application.received", "stage.entered", "stage.left", "application.rejected",
  "application.hired", "interview.scheduled", "feedback.submitted"] as const;

// SLA events will enter through the same producer once #310 supplies a breach episode.
export type WorkflowTrigger = typeof liveTriggers[number] | "sla.breached";
const label = z.string().trim().min(1).max(120);
export const workflowAction = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("tag"), tag: label }),
  z.strictObject({ type: z.literal("email"), templateId: z.uuid(), recipient: z.enum(["candidate", "hiring_manager", "recruiter"]), allowRejected: z.boolean().default(false) }),
  z.strictObject({ type: z.literal("notification"), recipient: z.enum(["hiring_manager", "recruiter"]) }),
  z.strictObject({ type: z.literal("webhook"), webhookId: z.uuid() }),
  z.strictObject({ type: z.literal("assign_interviewer"), userId: z.uuid(), interviewTemplateId: z.uuid().optional() }),
]);
export const workflowDefinition = z.strictObject({
  trigger: z.enum(liveTriggers),
  conditions: z.strictObject({ job: z.uuid().optional(), stage: z.uuid().optional(), source: label.optional(),
    tag: label.optional(), department: label.optional() }),
  actions: z.array(workflowAction).min(1).max(10),
});
export type WorkflowAction = z.infer<typeof workflowAction>;
export type WorkflowDefinition = z.infer<typeof workflowDefinition>;
export type WorkflowFacts = {
  trigger: WorkflowTrigger; job: string; stage: string | null; source: string | null;
  department: string | null; tags: string[];
};
const norm = (s: string | null) => s?.trim().toLowerCase();
export function matchesWorkflow(rule: WorkflowDefinition, event: WorkflowFacts) {
  const c = rule.conditions;
  return rule.trigger === event.trigger && (!c.job || c.job === event.job) && (!c.stage || c.stage === event.stage)
    && (!c.source || norm(c.source) === norm(event.source)) && (!c.department || norm(c.department) === norm(event.department))
    && (!c.tag || event.tags.some(tag => norm(tag) === norm(c.tag!)));
}

export function retryDelay(attempt: number, random = Math.random()) {
  const delay = [30, 120, 600, 3600][attempt - 1];
  return delay === undefined ? null : Math.ceil(delay * (0.9 + 0.2 * random));
}
