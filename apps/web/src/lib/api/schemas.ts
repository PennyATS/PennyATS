import { ApplicationQuestion, ApplicationAnswer } from "@pennyats/schema";
/**
 * Request and response schemas for the public API. The route table (routes.ts) points at
 * these, the handlers validate with them, and `pnpm api:spec` turns them into the OpenAPI
 * document, so the docs and the code can't drift apart. No Next.js or database imports.
 */
import { z } from "zod";
import { EMPLOYMENT_TYPES, WORKPLACE_TYPES } from "../job-fields";
import { REJECTION_REASONS } from "../candidate-review";
import { REPORT_TABLES } from "../reports";
import { RECOMMENDATIONS } from "../scorecards";
import { CANCEL_REASON_CODES, HIRE_STATUSES, HIRE_TYPES, WORK_ARRANGEMENTS } from "../hire-rules";
import { WEBHOOK_EVENT_NAMES } from "../webhook-events";

/** Named schemas become `#/components/schemas/<id>` in the OpenAPI document. */
export const registry = z.registry<{ id: string; description?: string }>();
function named<T extends z.ZodType>(id: string, schema: T, description?: string): T {
  registry.add(schema, { id, description });
  return schema;
}

// Any 8-4-4-4-12 hex id. Postgres uuids from older seeds aren't always RFC 4122 variants.
export const Id = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Must be a UUID.")
  .meta({ format: "uuid" });
const Timestamp = z.string().meta({ format: "date-time", description: "ISO 8601 timestamp in UTC." });
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

/* ---------- Shared ---------- */

export const ErrorBody = named(
  "Error",
  z.object({
    error: z.object({
      code: z.enum([
        "invalid_request",
        "unauthorized",
        "missing_scope",
        "forbidden",
        "not_found",
        "conflict",
        "unprocessable",
        "rate_limited",
        "internal",
      ]),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  }),
  "Every error response has this shape. `code` is stable; `message` is for people.",
);

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25).describe("Page size, 1 to 100."),
  cursor: z.string().max(500).optional().describe("The `next_cursor` from the previous page."),
});

function page<T extends z.ZodType>(item: T) {
  return z.object({
    data: z.array(item),
    next_cursor: z.string().nullable().describe("Pass as `cursor` to get the next page. Null on the last page."),
  });
}

export const IdParams = z.object({ id: Id });

/* ---------- Jobs and stages ---------- */

export const Stage = named(
  "Stage",
  z.object({ id: Id, job_id: Id, name: z.string(), position: z.number().int() }),
  "A pipeline stage. Applications move through a job's stages in `position` order.",
);

export const Job = named(
  "Job",
  z.object({
    id: Id,
    slug: z.string(),
    title: z.string(),
    status: z.enum(["draft", "open", "closed"]),
    department: z.string().nullable(),
    team: z.string().nullable(),
    location: z.string().nullable(),
    region: z.string().nullable(),
    headcount: z.number().int().nullable(),
    employment_type: z.string().nullable(),
    workplace_type: z.string().nullable(),
    description: z.string().nullable(),
    confidential: z.boolean(),
    hiring_manager_id: Id.nullable(),
    recruiter_id: Id.nullable(),
    application_questions: z.array(ApplicationQuestion),
    stages: z.array(Stage),
    created_at: Timestamp,
    updated_at: Timestamp,
  }),
  "A job. Compensation and internal notes are not exposed through the API yet.",
);

const JobFields = {
  title: text(200),
  status: z.enum(["draft", "open", "closed"]),
  department: optionalText(200),
  team: optionalText(200),
  location: optionalText(200),
  region: optionalText(200),
  headcount: z.number().int().min(0).max(10_000).nullable().optional(),
  description: optionalText(20_000),
  employment_type: z.enum(Object.keys(EMPLOYMENT_TYPES) as [keyof typeof EMPLOYMENT_TYPES]).nullable().optional(),
  workplace_type: z.enum(Object.keys(WORKPLACE_TYPES) as [keyof typeof WORKPLACE_TYPES]).nullable().optional(),
  hiring_manager_id: Id.nullable().optional(),
  recruiter_id: Id.nullable().optional(),
};

export const CreateJob = named(
  "CreateJob",
  z.strictObject({ ...JobFields, status: JobFields.status.default("draft") }),
  "New jobs get the default pipeline stages.",
);
export const UpdateJob = named("UpdateJob", z.strictObject(JobFields).partial(), "Only the fields you send change.");
export const JobsQuery = PageQuery.extend({ status: z.enum(["draft", "open", "closed"]).optional() });
export const JobPage = page(Job);
export const StageList = z.object({ data: z.array(Stage) });
export const CreateStage = z.strictObject({ name: text(100) });

export const RediscoveryReason = named(
  "RediscoveryReason",
  z.object({
    kind: z.enum(["match", "prior_job", "stage", "recency", "tags", "scorecard", "silver_medalist"]),
    text: z.string(),
  }),
  "One plain-language reason a past applicant was suggested, derived only from records the viewer may read.",
);

export const RediscoverySuggestion = named(
  "RediscoverySuggestion",
  z.object({
    candidate_id: Id,
    full_name: z.string(),
    email: z.string().nullable(),
    source: z.string().nullable(),
    tags: z.array(z.string()),
    silver_medalist: z.boolean(),
    prior_job_id: Id.nullable(),
    prior_job_title: z.string().nullable(),
    reasons: z.array(RediscoveryReason),
  }),
  "A suggested past applicant for a job. Never carries a numeric fit score or EEO data.",
);

export const RediscoveryQuery = z.object({
  prior_job_id: Id.optional().describe("Only people who applied to this job before."),
  stage: z.string().trim().max(120).optional().describe("Stage name reached on a prior job (case-insensitive)."),
  silver_medalists_only: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .describe("Set to `true` or `1` to return only silver medalists."),
  source: z.string().trim().max(120).optional().describe("Filter by candidate source."),
  tag: z.string().trim().max(60).optional().describe("Filter by candidate tag."),
  location: z.string().trim().max(120).optional().describe("Substring match on candidate location."),
  window_months: z.coerce
    .number()
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe("Look-back window in months (1 to 120, default 24)."),
  limit: z.coerce.number().int().min(1).max(50).default(25).describe("Maximum suggestions to return, 1 to 50."),
  offset: z.coerce.number().int().min(0).max(250).default(0).describe("Number of suggestions to skip."),
});

export const RediscoveryList = z.object({
  data: z.array(RediscoverySuggestion),
});

/* ---------- Candidates, tags, notes ---------- */

export const ApplicationStatus = z.enum(["active", "hired", "rejected", "withdrawn"]);

export const Application = named(
  "Application",
  z.object({
    id: Id,
    candidate_id: Id,
    job_id: Id,
    job_title: z.string(),
    stage_id: Id.nullable(),
    stage_name: z.string().nullable(),
    status: ApplicationStatus,
    rejection_reason: z.string().nullable(),
    applied_at: Timestamp,
    stage_changed_at: Timestamp,
    answers: z.array(ApplicationAnswer.extend({ id: Id, has_file: z.boolean() })).optional().describe("Submitted answers on application detail and candidate detail reads."),
  }),
  "One candidate's application to one job.",
);

export const Candidate = named(
  "Candidate",
  z.object({
    id: Id,
    full_name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    linkedin_url: z.string().nullable(),
    location: z.string().nullable(),
    source: z.string().nullable(),
    tags: z.array(z.string()),
    has_resume: z.boolean(),
    consented_at: Timestamp.nullable(),
    created_at: Timestamp,
  }),
  "A person. Emails are stored lowercased and are unique.",
);

export const CandidateDetail = named(
  "CandidateDetail",
  Candidate.extend({ applications: z.array(Application).describe("Only applications on jobs the key's user can see.") }),
);

export const CandidatesQuery = PageQuery.extend({
  sort: z.enum(["relevance", "newest"]).optional().describe("Relevance for positive search terms by default; otherwise newest."),
  q: z.string().max(200).optional().describe("Boolean search over profile, tags, resume, notes, and history, as in the app (AND, OR, NOT, quotes)."),
  name: z.string().max(200).optional(),
  email: z.string().max(200).optional(),
  source: z.string().max(200).optional(),
  job_id: Id.optional(),
  stage: z.string().max(200).optional().describe("Stage name, case-insensitive, across jobs."),
  status: ApplicationStatus.optional(),
  tag: z.string().max(200).optional(),
  created_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD, inclusive."),
  created_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD, inclusive."),
});
export const CandidatePage = page(Candidate.extend({
  match_reasons: z.array(z.object({ field: z.string(), snippet: z.string() })).optional().describe("Permission-scoped plain-text search evidence."),
}));

export const CreateCandidate = named(
  "CreateCandidate",
  z.strictObject({
    job_id: Id.describe("The job to apply them to. They start in its first stage."),
    full_name: text(200),
    email: z.string().trim().max(254).nullable().optional().describe("Reuses the existing candidate when the email is already known."),
    phone: optionalText(50),
    linkedin_url: optionalText(500),
    location: optionalText(200),
    source: optionalText(100).describe("Where they came from, for the sources report. Defaults to the key's source label, then API."),
    tags: z.array(z.string().max(40)).max(30).optional(),
  }),
);
export const CreatedCandidate = z.object({
  candidate: CandidateDetail,
  application_id: Id,
  created: z.boolean().describe("False when the email matched an existing candidate."),
});

export const TagList = z.object({ data: z.array(z.string()) });
export const AddTags = z.strictObject({ tags: z.array(z.string().max(60)).min(1).max(30) });
export const TagParams = z.object({ id: Id, tag: z.string().min(1).max(60) });

export const Note = named(
  "Note",
  z.object({ id: Id, candidate_id: Id, author_id: Id, author_name: z.string(), body: z.string(), created_at: Timestamp }),
);
export const NotePage = page(Note);
export const CreateNote = z.strictObject({ body: text(10_000) });

/* ---------- Candidate integrity ---------- */

export const IntegrityFinding = named(
  "IntegrityFinding",
  z.object({
    id: Id,
    rule_id: z.string(),
    rule_version: z.number().int(),
    severity: z.enum(["info", "needs_review"]).describe("There is no score. `needs_review` asks a person to look; nothing is decided automatically."),
    status: z.enum(["open", "reviewed", "dismissed", "resolved", "not_observed"]),
    title: z.string(),
    explanation: z.string(),
    first_seen_at: Timestamp,
    last_seen_at: Timestamp,
    related_candidate_ids: z.array(Id).describe("Other records this observation points at that the key's user can see."),
    hidden_related_count: z.number().int().describe("Related records the key's user cannot see. They are counted, never identified."),
    reviews: z.array(z.object({ action: z.enum(["reviewed", "dismissed", "resolved", "reopened"]), note: z.string().nullable(), created_at: Timestamp })),
  }),
  "An observation for a person to review. It never rejects, moves, or contacts anyone.",
);

export const CandidateIntegrity = named(
  "CandidateIntegrity",
  z.object({
    candidate_id: Id,
    never_checked: z.boolean(),
    last_run_incomplete: z.boolean().describe("True when the latest check could not fully run. Never read that as clean."),
    email_verification: z.object({
      status: z.enum(["verified", "pending", "unverified"]).describe("A neutral status. Unverified is not an observation."),
      verified_at: Timestamp.nullable(),
    }),
    findings: z.array(IntegrityFinding),
    runs: z.array(
      z.object({
        trigger: z.string(),
        status: z.enum(["completed", "partial", "failed"]),
        error_code: z.string().nullable(),
        findings_observed: z.number().int(),
        started_at: Timestamp,
      }),
    ),
  }),
);

/* Hire details (#268), shared by the hire endpoints and `SetStatus`. */
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").meta({ format: "date" });

const hireDetailFields = {
  start_date: DateOnly.nullable().optional(),
  manager_user_id: Id.nullable().optional().describe("An active user. An unknown or deactivated manager is ignored when hiring and flagged as missing."),
  hire_type: z.enum(HIRE_TYPES).nullable().optional().describe("The same keys as a job's employment type."),
  department: optionalText(200),
  location: optionalText(200),
  work_arrangement: z.enum(WORK_ARRANGEMENTS).nullable().optional(),
};

/** Everything a hire can be changed to after it exists (the hire details above plus contact and reference fields). */
const hireEditFields = {
  ...hireDetailFields,
  preferred_name: optionalText(200),
  contact_email: optionalText(254).describe("Where welcome emails would go. Defaults to the candidate's email."),
  job_title: z.string().min(1).max(200).optional(),
  time_zone: optionalText(200).describe("IANA name."),
  work_email: optionalText(254),
  external_ref: optionalText(200).describe("An id in an HRIS, set through the API."),
};

/* ---------- Applications ---------- */

export const ApplicationsQuery = PageQuery.extend({
  job_id: Id.optional(),
  candidate_id: Id.optional(),
  stage_id: Id.optional(),
  status: ApplicationStatus.optional(),
});
export const ApplicationPage = page(Application);
export const CreateApplication = z.strictObject({ candidate_id: Id, job_id: Id });
export const MoveApplication = z.strictObject({ stage_id: Id.describe("A stage of the application's job.") });
export const SetStatus = named(
  "SetStatus",
  z.strictObject({
    hire: z.strictObject(hireDetailFields).optional().describe("With `hired`: details for the hire record created with the hire (prefilled from the job). Leave out to skip them; the hire is created pending with its missing fields flagged."),
    status: ApplicationStatus.describe("`active` reopens a closed application."),
    reason: z
      .string()
      .max(500)
      .optional()
      .describe(`Required to reject: one of the workspace's rejection reasons (Settings > Organization; a wrong one returns them in \`error.details.allowed_reasons\`). The built-in list is ${REJECTION_REASONS.map((r) => `"${r}"`).join(", ")}. Free text for withdrawn.`),
    note: z.string().max(400).optional().describe("Optional note stored with a rejection reason."),
  }),
);

/* ---------- Scorecards and interviews ---------- */

export const Scorecard = named(
  "Scorecard",
  z.object({
    id: Id,
    application_id: Id,
    interview_id: Id.nullable(),
    author_id: Id,
    author_name: z.string(),
    stage_name: z.string(),
    recommendation: z.enum(RECOMMENDATIONS),
    ratings: z.record(z.string(), z.number().int().min(1).max(4)),
    summary: z.string().nullable(),
    created_at: Timestamp,
    updated_at: Timestamp,
  }),
);
export const ScorecardList = z.object({
  data: z.array(Scorecard),
  hidden_count: z
    .number()
    .int()
    .describe("Other people's scorecards hidden until the key's user submits their own, as in the app."),
});
export const SubmitScorecard = named(
  "SubmitScorecard",
  z.strictObject({
    interview_id: Id.nullable().optional().describe("Omit for a stage-level scorecard on the current stage."),
    recommendation: z.enum(RECOMMENDATIONS),
    ratings: z
      .record(z.string(), z.number().int().min(1).max(4))
      .default({})
      .describe("Attribute name to rating, 1 to 4. Names must be the interview's or job's scorecard attributes."),
    summary: z.string().max(10_000).nullable().optional(),
  }),
  "Submitting again for the same interview (or stage) edits the earlier scorecard.",
);

export const Interview = named(
  "Interview",
  z.object({
    id: Id,
    application_id: Id,
    candidate_id: Id,
    job_id: Id,
    name: z.string(),
    stage_name: z.string(),
    duration_minutes: z.number().int(),
    status: z.enum(["cancelled", "to_schedule", "scheduled", "feedback_due", "complete"]),
    scheduled_at: Timestamp.nullable(),
    meeting_location: z.string().nullable(),
    interviewer_ids: z.array(Id),
    completed_at: Timestamp.nullable(),
    cancelled_at: Timestamp.nullable(),
    created_at: Timestamp,
  }),
  "Status is derived from the schedule and submitted scorecards.",
);
export const InterviewList = z.object({ data: z.array(Interview) });
export const InterviewPage = page(Interview);
export const InterviewStatus = z.enum(["cancelled", "to_schedule", "scheduled", "feedback_due", "complete"]);
export const InterviewsQuery = PageQuery.extend({
  job_id: Id.optional(),
  application_id: Id.optional(),
  status: InterviewStatus.optional().describe("Derived status. A page can hold fewer than `limit` items when filtering by it; keep following `next_cursor`."),
});
export const UpdateInterview = named(
  "UpdateInterview",
  z
    .strictObject({
      scheduled_at: z.iso
        .datetime({ offset: true })
        .optional()
        .describe("When it starts, with a UTC offset, e.g. 2026-12-03T17:00:00Z. Must be in the future."),
      time_zone: z.string().max(100).optional().describe("IANA time zone the time was chosen in, e.g. America/New_York. Required with scheduled_at."),
      meeting_location: z.string().max(500).nullable().optional().describe("Room, address, or an http(s) meeting link."),
      state: z.enum(["complete", "cancel", "restore"]).optional().describe("Mark held, cancel, or restore a cancelled interview."),
    })
    .refine((v) => v.scheduled_at !== undefined || v.state !== undefined, "Send scheduled_at (with time_zone) or state.")
    .refine((v) => v.scheduled_at === undefined || Boolean(v.time_zone), { message: "time_zone is required with scheduled_at.", path: ["time_zone"] }),
  "Schedule or reschedule (checked against the interviewers' other interviews), or change its state. Same as the candidate profile.",
);
export const CreateInterview = z.strictObject({
  name: text(120),
  duration_minutes: z.number().int().min(5).max(480).default(45),
  interviewer_ids: z.array(Id).max(20).default([]).describe("Active users. They join the job's hiring team."),
});

/* ---------- Reports, templates, email ---------- */

export const ReportParams = z.object({ table: z.enum(REPORT_TABLES) });
export const ReportQuery = z.object({
  job_id: Id.optional().describe("Limit to one job. Omit for all jobs."),
  period: z.enum(["30", "90", "365", "all"]).default("90").describe("Days back, or all time."),
});
export const Report = named(
  "Report",
  z.object({
    table: z.enum(REPORT_TABLES),
    head: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
  }),
  "The same table the Reports page and its CSV download show.",
);

export const EmailTemplate = named(
  "EmailTemplate",
  z.object({ id: Id, name: z.string(), subject: z.string(), folder_id: Id.nullable(), updated_at: Timestamp }),
);
export const EmailTemplateList = z.object({ data: z.array(EmailTemplate) });
export const TemplateRef = z.strictObject({ template_id: Id });
export const EmailDraft = named(
  "EmailDraft",
  z.object({
    application_id: Id,
    template_id: Id,
    to: z.string().nullable(),
    subject: z.string(),
    text: z.string(),
    html: z.string(),
  }),
  "A rendered template. Nothing is sent or recorded.",
);
export const EmailResult = named(
  "EmailResult",
  z.object({
    id: Id,
    status: z.enum(["sent", "failed", "skipped"]),
    error: z.string().nullable(),
  }),
  "Every attempt is recorded on the candidate's timeline, including failed and skipped ones.",
);

/* ---------- Hires (#268) ---------- */

export const Hire = named(
  "Hire",
  z.object({
    id: Id,
    application_id: Id,
    candidate_id: Id,
    job_id: Id,
    job_title: z.string(),
    offer_id: Id.nullable(),
    status: z.enum(HIRE_STATUSES),
    hire_type: z.enum(HIRE_TYPES).nullable(),
    full_name: z.string().describe("A snapshot of the candidate's name when the hire was created."),
    preferred_name: z.string().nullable(),
    contact_email: z.string().nullable(),
    department: z.string().nullable(),
    location: z.string().nullable(),
    work_arrangement: z.enum(WORK_ARRANGEMENTS).nullable(),
    time_zone: z.string().nullable(),
    start_date: DateOnly.nullable(),
    manager_user_id: Id.nullable(),
    manager_name: z.string().nullable(),
    work_email: z.string().nullable(),
    external_ref: z.string().nullable(),
    started_at: Timestamp.nullable(),
    completed_at: Timestamp.nullable(),
    cancelled_at: Timestamp.nullable(),
    cancel_reason_code: z.enum(CANCEL_REASON_CODES).nullable(),
    cancel_note: z.string().nullable().describe("Free text for staff. Never sent in webhook events."),
    missing_fields: z.array(z.string()).describe("Details still to fill in (`start_date`, `manager_user_id`, `hire_type`, `department`, `location`). Empty when the hire is complete."),
    created_by: Id.nullable(),
    created_at: Timestamp,
    updated_at: Timestamp,
  }),
  "The record created when an application is hired. Logistics only: it never holds SSNs, bank details, government ID numbers, document images, or EEO answers.",
);

export const HiresQuery = PageQuery.extend({
  job_id: Id.optional(),
  status: z.enum(HIRE_STATUSES).optional(),
  incomplete: z.enum(["true", "false"]).optional().describe("`true` keeps only hires with details still missing."),
});
export const HirePage = page(Hire);

export const CreateHire = z.strictObject({
  application_id: Id.describe("An application that is already `hired`. Hiring through the pipeline creates the hire for you; use this for one that has none."),
  ...hireEditFields,
});
export const UpdateHire = z.strictObject(hireEditFields);
export const CancelHire = z.strictObject({
  reason_code: z.enum(CANCEL_REASON_CODES).describe("Goes in the `hire.cancelled` event."),
  note: z.string().max(500).optional().describe("Free text for staff. Never sent in events."),
});
export const HireEvent = named(
  "HireEvent",
  z.object({
    id: Id,
    type: z.string().describe("For example `hire.created` or `hire.started`."),
    actor_type: z.string(),
    actor_user_id: Id.nullable(),
    data: z.record(z.string(), z.unknown()).describe("Ids, enums, and dates only."),
    created_at: Timestamp,
  }),
  "One entry on a hire's timeline.",
);
export const HireEventList = z.object({ data: z.array(HireEvent) });

/* ---------- Me ---------- */

export const Me = named(
  "Me",
  z.object({
    key: z.object({
      id: Id,
      name: z.string(),
      prefix: z.string(),
      scopes: z.array(z.string()),
      source: z.string().nullable().describe("Source given to candidates this key adds, unless the request sets one."),
      expires_at: Timestamp.nullable(),
    }),
    user: z.object({ id: Id, name: z.string(), email: z.string(), role: z.string().meta({ description: "Role key: a preset such as `recruiter` or `hiring_manager`, or a custom role (`custom_` followed by letters and digits). Check `scopes` for what the key can do, not the role." }) }),
    webhook_events: z.array(z.enum(WEBHOOK_EVENT_NAMES)),
  }),
  "The key making the request and the user it acts as.",
);

export const Deleted = z.object({ deleted: z.literal(true) });

const MergeSide = z.enum(["keep", "merge"]);
export const MergeCandidates = z.strictObject({
  merge_candidate_id: Id.describe("The duplicate profile. It is merged into the profile in the path and removed."),
  fields: z.strictObject({
    full_name: MergeSide.optional(), email: MergeSide.optional(), phone: MergeSide.optional(),
    linkedin_url: MergeSide.optional(), location: MergeSide.optional(), source: MergeSide.optional(),
  }).optional().describe("Which profile each contact detail comes from. Default: the profile in the path, falling back to the other when empty."),
  winners: z.record(Id, MergeSide).optional().describe("For a job both profiles applied to, which application stays, by job id. Default: hired, then active, then most recent."),
  dry_run: z.boolean().optional().describe("Report what would happen without changing anything."),
});
export const MergeCandidatesResult = named(
  "MergeCandidatesResult",
  z.object({
    candidate_id: Id.describe("The surviving candidate."),
    merged_candidate_id: Id.describe("The removed profile. Its id keeps resolving to the survivor."),
    moved_applications: z.number().int(),
    combined_applications: z.number().int().describe("Jobs both profiles applied to: one application stays and receives the other's history."),
    dry_run: z.boolean(),
    blockers: z.array(z.string()),
  }),
);

/* ---------- Agencies (admin) ---------- */

export const AgencyJobParams = z.object({ id: Id, jobId: Id });
export const AgencyRecruiterParams = z.object({ id: Id, recruiterId: Id });
export const AgencyRecruiterKeyParams = z.object({ id: Id, recruiterId: Id, keyId: Id });

export const AgencyFeeBasis = z.enum(["percentage", "flat"]);

export const AgencyDetail = named(
  "Agency",
  z.object({
    id: Id,
    name: z.string(),
    active: z.boolean(),
    fee_basis: AgencyFeeBasis.nullable(),
    fee_rate: z.number().nullable(),
    fee_currency: z.string().nullable(),
    fee_effective_date: z.string().nullable(),
    fee_terms: z.string().nullable(),
    created_at: Timestamp,
    updated_at: Timestamp,
    assigned_jobs: z.array(
      z.object({
        id: Id,
        title: z.string(),
        status: z.string(),
        confidential: z.boolean(),
        assigned_at: Timestamp,
      }),
    ),
    recruiters: z.array(
      z.object({
        id: Id,
        email: z.string(),
        name: z.string().nullable(),
        active: z.boolean(),
        has_password: z.boolean(),
        created_at: Timestamp,
        keys: z.array(
          z.object({
            id: Id,
            name: z.string(),
            prefix: z.string(),
            expires_at: Timestamp.nullable(),
            revoked_at: Timestamp.nullable(),
            last_used_at: Timestamp.nullable(),
            created_at: Timestamp,
          }),
        ),
      }),
    ),
    pending_invites: z.array(
      z.object({
        id: Id,
        email: z.string(),
        name: z.string().nullable(),
        expires_at: Timestamp,
        created_at: Timestamp,
      }),
    ),
  }),
  "A recruiting agency partner and its admin-only fee terms, job assignments, and recruiters.",
);

export const AgencyList = z.object({
  ownership_days: z.number().int(),
  data: z.array(AgencyDetail),
});

export const AgencySettings = z.object({
  ownership_days: z.number().int().min(1).max(3650),
});

export const CreateAgency = z.strictObject({
  name: z.string().min(1).max(160),
  fee_basis: AgencyFeeBasis.nullable().optional(),
  fee_rate: z.number().nullable().optional(),
  fee_currency: z.string().max(10).nullable().optional(),
  fee_effective_date: z.string().max(20).nullable().optional(),
  fee_terms: z.string().max(2000).nullable().optional(),
});

export const UpdateAgency = z.strictObject({
  name: z.string().min(1).max(160).optional(),
  active: z.boolean().optional(),
  fee_basis: AgencyFeeBasis.nullable().optional(),
  fee_rate: z.number().nullable().optional(),
  fee_currency: z.string().max(10).nullable().optional(),
  fee_effective_date: z.string().max(20).nullable().optional(),
  fee_terms: z.string().max(2000).nullable().optional(),
});

export const AssignAgencyJob = z.strictObject({
  job_id: Id,
});

export const AssignAgencyJobResult = z.object({
  agency_id: Id,
  job_id: Id,
  job_title: z.string(),
});

export const RevokeAgencyJobResult = z.object({
  agency_id: Id,
  job_id: Id,
  revoked: z.literal(true),
});

export const InviteAgencyRecruiter = z.strictObject({
  email: z.string().email().max(254),
  name: z.string().max(120).nullable().optional(),
});

export const InviteAgencyRecruiterResult = z.object({
  invite_id: Id,
  invite_path: z.string(),
  expires_at: Timestamp,
});

export const UpdateAgencyRecruiter = z.strictObject({
  active: z.boolean(),
});

export const UpdateAgencyRecruiterResult = z.object({
  id: Id,
  agency_id: Id,
  active: z.boolean(),
});

export const CreateAgencyApiKey = z.strictObject({
  name: z.string().min(1).max(100),
  expires_in_days: z.number().int().min(1).max(365).nullable().optional(),
});

export const CreateAgencyApiKeyResult = z.object({
  id: Id,
  name: z.string(),
  prefix: z.string(),
  key: z.string(),
  expires_at: Timestamp.nullable(),
});

export const RevokeAgencyApiKeyResult = z.object({
  id: Id,
  revoked: z.literal(true),
});

export const WorkflowRuleAction = named(
  "WorkflowRuleAction",
  z.object({
    type: z.enum(["tag", "email", "notification", "webhook", "assign_interviewer"]),
    summary: z.string(),
  }),
  "What one rule action does. Summaries omit template bodies, webhook URLs, and email addresses.",
);

export const WorkflowRule = named(
  "WorkflowRule",
  z.object({
    id: Id,
    name: z.string(),
    enabled: z.boolean(),
    generation: z.number().int(),
    scope: z.enum(["organization", "job"]),
    job_id: Id.nullable(),
    job_title: z.string().nullable(),
    confidential: z.boolean(),
    trigger: z.string(),
    conditions: z.object({
      stage: z.string().nullable(),
      source: z.string().nullable(),
      tag: z.string().nullable(),
      department: z.string().nullable(),
    }),
    actions: z.array(WorkflowRuleAction),
  }),
  "A workflow automation rule. Read only. Run history, webhook URLs, and contact details are not included.",
);

export const WorkflowRulePage = named("WorkflowRulePage", page(WorkflowRule), "Workflow rules in alphabetical order.");
