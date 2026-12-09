/**
 * Versioned Hire-to-Day-1 webhook payload contracts and synthetic test payloads (#275).
 *
 * Pure module (no Next.js or database imports) so unit tests, OpenAPI contract checks, and
 * webhook settings actions share one source of truth. Uses `hireEventData` from `hire-rules.ts`
 * directly so synthetic hire payloads never drift from live webhook deliveries (#268).
 */
import { z } from "zod";
import { CANCEL_REASON_CODES, HIRE_STATUSES, HIRE_TYPES, WORK_ARRANGEMENTS, hireEventData, type HireEventRow } from "./hire-rules";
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

export const HireStatusEnum = z.enum(HIRE_STATUSES);

/** Payload `data` schema for `hire.created` (#268, #275). Never carries names, emails, or pay. */
export const HireCreatedPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  application_id: SyntheticUuid,
  candidate_id: SyntheticUuid,
  job_id: SyntheticUuid,
  status: HireStatusEnum,
  hire_type: z.enum(HIRE_TYPES).nullable(),
  start_date: IsoDate.nullable(),
  manager_user_id: SyntheticUuid.nullable(),
  department: z.string().max(200).nullable(),
  work_arrangement: z.enum(WORK_ARRANGEMENTS).nullable(),
  test: z.boolean().optional(),
});

/** Payload `data` schema for `hire.updated`. */
export const HireUpdatedPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  changed: z.array(z.string()),
  start_date: IsoDate.nullable(),
  manager_user_id: SyntheticUuid.nullable(),
  previous_start_date: IsoDate.nullable().optional(),
  test: z.boolean().optional(),
});

/** Payload `data` schema for `hire.started`. */
export const HireStartedPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  application_id: SyntheticUuid,
  job_id: SyntheticUuid,
  start_date: IsoDate.nullable(),
  started_at: IsoTimestamp,
  via: z.enum(["user", "rule", "api"]),
  test: z.boolean().optional(),
});

/** Payload `data` schema for `hire.completed`. */
export const HireCompletedPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  application_id: SyntheticUuid,
  job_id: SyntheticUuid,
  completed_at: IsoTimestamp,
  test: z.boolean().optional(),
});

/** Payload `data` schema for `hire.no_show`. */
export const HireNoShowPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  application_id: SyntheticUuid,
  job_id: SyntheticUuid,
  start_date: IsoDate.nullable(),
  test: z.boolean().optional(),
});

/** Payload `data` schema for `hire.cancelled`. Free-text cancellation notes are never sent. */
export const HireCancelledPayloadSchema = z.object({
  hire_id: SyntheticUuid,
  application_id: SyntheticUuid,
  candidate_id: SyntheticUuid,
  job_id: SyntheticUuid,
  reason_code: z.enum(CANCEL_REASON_CODES),
  test: z.boolean().optional(),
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

export type TestableWebhookEvent = WebhookEvent;
export const TESTABLE_WEBHOOK_EVENTS: readonly TestableWebhookEvent[] = WEBHOOK_EVENT_NAMES;

export function isTestableWebhookEvent(value: unknown): value is TestableWebhookEvent {
  return typeof value === "string" && (TESTABLE_WEBHOOK_EVENTS as readonly string[]).includes(value);
}

const SYNTHETIC_HIRE_ROW: HireEventRow = {
  id: SYNTHETIC_WEBHOOK_IDS.hire,
  applicationId: SYNTHETIC_WEBHOOK_IDS.application,
  candidateId: SYNTHETIC_WEBHOOK_IDS.candidate,
  jobId: SYNTHETIC_WEBHOOK_IDS.job,
  status: "pending",
  hireType: "full_time",
  startDate: "2027-02-01",
  managerUserId: SYNTHETIC_WEBHOOK_IDS.manager,
  department: "Engineering",
  workArrangement: "hybrid",
};

/**
 * Build a deterministic synthetic webhook `data` object with `test: true` and all-zero UUIDs.
 * Contains no real candidate or employee data, compensation, or secrets.
 */
export function syntheticWebhookPayload(event: TestableWebhookEvent = "hire.created"): Record<string, unknown> {
  switch (event) {
    case "hire.created":
      return { test: true, ...hireEventData.created(SYNTHETIC_HIRE_ROW) };
    case "hire.updated":
      return { test: true, ...hireEventData.updated(SYNTHETIC_HIRE_ROW, ["start_date"], "2027-01-15") };
    case "hire.started":
      return { test: true, ...hireEventData.started(SYNTHETIC_HIRE_ROW, new Date("2027-02-01T17:00:00.000Z"), "user") };
    case "hire.completed":
      return { test: true, ...hireEventData.completed(SYNTHETIC_HIRE_ROW, new Date("2027-05-01T17:00:00.000Z")) };
    case "hire.no_show":
      return { test: true, ...hireEventData.noShow(SYNTHETIC_HIRE_ROW) };
    case "hire.cancelled":
      return { test: true, ...hireEventData.cancelled(SYNTHETIC_HIRE_ROW, "withdrew") };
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
    case "candidate.merged":
      return { test: true, candidate_id: SYNTHETIC_WEBHOOK_IDS.candidate, merged_candidate_id: SYNTHETIC_WEBHOOK_IDS.application };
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
