/**
 * Versioned Hire-to-Day-1 webhook payload contracts and synthetic test payloads (#275).
 *
 * Pure module (no Next.js or database imports) so unit tests, OpenAPI contract checks, and
 * webhook settings actions share one source of truth. Follows the semantic versioning policy
 * of `@pennyats/schema` (#114): minor revisions may add optional fields or new event types;
 * breaking changes require a major bump.
 */
import { z } from "zod";
import { WEBHOOK_EVENT_NAMES, type WebhookEvent } from "./webhook-events";

export const HANDOFF_CONTRACT_VERSION = "1.0.0";

const SyntheticUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Must be a UUID.");

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD.");
const IsoTimestamp = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Must be ISO 8601 timestamp.");

export const SYNTHETIC_WEBHOOK_IDS = {
  hire: "00000000-0000-4000-8000-000000000001",
  application: "00000000-0000-4000-8000-000000000002",
  candidate: "00000000-0000-4000-8000-000000000003",
  job: "00000000-0000-4000-8000-000000000004",
  manager: "00000000-0000-4000-8000-000000000005",
  scorecard: "00000000-0000-4000-8000-000000000006",
  stageFrom: "00000000-0000-4000-8000-000000000007",
  stageTo: "00000000-0000-4000-8000-000000000008",
} as const;

export const HireStatusEnum = z.enum(["pending", "preboarding", "active", "completed", "cancelled", "no_show"]);

/**
 * Payload `data` schema for `hire.created` (#268, #275).
 * Matches `hireEventPayload` in Phase 1: thin identifiers, status, start date, and `missing_fields`
 * only — never names, contact details, department/location text, cancellation reasons, or pay.
 */
export const HireCreatedPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  application_id: SyntheticUuid,
  candidate_id: SyntheticUuid,
  job_id: SyntheticUuid,
  status: HireStatusEnum,
  start_date: IsoDate.nullable(),
  manager_id: SyntheticUuid.nullable(),
  missing_fields: z.array(z.string()),
  source: z.enum(["hired", "manual"]).optional(),
  test: z.boolean().optional(),
});

/** Payload `data` schema for `hire.updated`. */
export const HireUpdatedPayloadSchema = HireCreatedPayloadSchema.extend({
  changed: z.array(z.string()),
  previous_status: HireStatusEnum.optional(),
});

/** Payload `data` schema for `hire.cancelled`. Free-text cancellation notes are never sent. */
export const HireCancelledPayloadSchema = HireCreatedPayloadSchema.extend({
  status: z.literal("cancelled"),
  previous_status: HireStatusEnum,
  changed: z.array(z.string()),
});

/** Planned Phase 4 (#270) `onboarding.task.completed` payload contract. */
export const OnboardingTaskCompletedPayloadSchema = z.object({
  task_id: SyntheticUuid,
  plan_id: SyntheticUuid,
  hire_id: SyntheticUuid,
  job_id: SyntheticUuid,
  kind: z.enum(["todo", "upload", "form", "acknowledge", "read_and_sign", "meeting", "send_email", "external"]),
  completed_by_type: z.enum(["user", "new_hire", "external", "api_key", "agent"]),
  completed_by_user_id: SyntheticUuid.nullable(),
  completed_at: IsoTimestamp,
  test: z.boolean().optional(),
});

/** Planned Phase 4 (#270) `onboarding.plan.completed` payload contract. */
export const OnboardingPlanCompletedPayloadSchema = z.object({
  plan_id: SyntheticUuid,
  hire_id: SyntheticUuid,
  job_id: SyntheticUuid,
  tasks_total: z.number().int().min(0),
  tasks_completed: z.number().int().min(0),
  tasks_skipped: z.number().int().min(0),
  test: z.boolean().optional(),
});

export const WebhookEnvelopeSchema = z.object({
  id: SyntheticUuid,
  type: z.string().min(1),
  created_at: IsoTimestamp,
  data: z.record(z.string(), z.unknown()),
});

export type TestableWebhookEvent = WebhookEvent | "hire.created" | "hire.updated" | "hire.cancelled";

export const TESTABLE_WEBHOOK_EVENTS: readonly TestableWebhookEvent[] = Array.from(
  new Set<TestableWebhookEvent>([...WEBHOOK_EVENT_NAMES, "hire.created", "hire.updated", "hire.cancelled"]),
);

export function isTestableWebhookEvent(value: unknown): value is TestableWebhookEvent {
  return typeof value === "string" && (TESTABLE_WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/**
 * Build a deterministic synthetic webhook `data` object with `test: true` and all-zero UUIDs.
 * Contains no real candidate or employee data, compensation, or secrets.
 */
export function syntheticWebhookPayload(event: TestableWebhookEvent = "hire.created"): Record<string, unknown> {
  switch (event) {
    case "hire.created":
      return {
        test: true,
        hire_id: SYNTHETIC_WEBHOOK_IDS.hire,
        application_id: SYNTHETIC_WEBHOOK_IDS.application,
        candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate,
        job_id: SYNTHETIC_WEBHOOK_IDS.job,
        status: "pending",
        start_date: "2027-02-01",
        manager_id: SYNTHETIC_WEBHOOK_IDS.manager,
        missing_fields: [],
        source: "hired",
      };
    case "hire.updated":
      return {
        test: true,
        hire_id: SYNTHETIC_WEBHOOK_IDS.hire,
        application_id: SYNTHETIC_WEBHOOK_IDS.application,
        candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate,
        job_id: SYNTHETIC_WEBHOOK_IDS.job,
        status: "preboarding",
        previous_status: "pending",
        start_date: "2027-02-01",
        manager_id: SYNTHETIC_WEBHOOK_IDS.manager,
        missing_fields: [],
        changed: ["status"],
      };
    case "hire.cancelled":
      return {
        test: true,
        hire_id: SYNTHETIC_WEBHOOK_IDS.hire,
        application_id: SYNTHETIC_WEBHOOK_IDS.application,
        candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate,
        job_id: SYNTHETIC_WEBHOOK_IDS.job,
        status: "cancelled",
        previous_status: "pending",
        start_date: "2027-02-01",
        manager_id: SYNTHETIC_WEBHOOK_IDS.manager,
        missing_fields: [],
        changed: ["status"],
      };
    case "application.created":
      return {
        test: true,
        application_id: SYNTHETIC_WEBHOOK_IDS.application,
        candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate,
        job_id: SYNTHETIC_WEBHOOK_IDS.job,
        stage_id: SYNTHETIC_WEBHOOK_IDS.stageTo,
        stage_name: "Applied",
        via: "test",
      };
    case "application.stage_changed":
      return {
        test: true,
        application_id: SYNTHETIC_WEBHOOK_IDS.application,
        candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate,
        job_id: SYNTHETIC_WEBHOOK_IDS.job,
        from_stage_id: SYNTHETIC_WEBHOOK_IDS.stageFrom,
        from_stage_name: "Applied",
        to_stage_id: SYNTHETIC_WEBHOOK_IDS.stageTo,
        to_stage_name: "Recruiter Screen",
      };
    case "scorecard.submitted":
      return {
        test: true,
        scorecard_id: SYNTHETIC_WEBHOOK_IDS.scorecard,
        application_id: SYNTHETIC_WEBHOOK_IDS.application,
        candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate,
        job_id: SYNTHETIC_WEBHOOK_IDS.job,
        author_id: SYNTHETIC_WEBHOOK_IDS.manager,
        recommendation: "yes",
      };
  }
}
