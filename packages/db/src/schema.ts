import {
  pgTable,
  pgEnum,
  pgPolicy,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
  check,
  date,
  numeric,
  customType,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/* ---------- Enums ---------- */


export const jobStatus = pgEnum("job_status", ["draft", "open", "closed"]);
/** A person's role on one job's hiring team (#96). Grants job-scoped permissions on that job. */
export const teamRole = pgEnum("team_role", ["hiring_manager", "recruiter", "coordinator", "interviewer", "viewer"]);
export const applicationStatus = pgEnum("application_status", [
  "active",
  "hired",
  "rejected",
  "withdrawn",
]);
export const recommendation = pgEnum("recommendation", [
  "strong_no",
  "no",
  "yes",
  "strong_yes",
]);

/* ---------- Users and workspace ---------- */

/**
 * Roles (#95). System presets (is_system) are identified by `key`; their permissions come from
 * `ROLE_PRESETS` in apps/web/src/lib/permissions.ts so app upgrades can adjust them. The
 * `permissions` column records the preset at the time it was written.
 */
export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    permissions: text("permissions").array().notNull().default([]),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("roles_key_idx").on(t.key)],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    title: text("title"),
    timeZone: text("time_zone"),
    avatarColor: text("avatar_color").notNull().default("sage"),
    notificationPreferences: jsonb("notification_preferences").$type<Record<string, boolean>>().notNull().default({}),
    pendingEmail: text("pending_email"),
    pendingEmailTokenHash: text("pending_email_token_hash"),
    pendingEmailExpiresAt: timestamp("pending_email_expires_at", { withTimezone: true }),
    passwordHash: text("password_hash"),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_idx").on(t.email)],
);

/** Login sessions. `id` is the SHA-256 of the cookie token, so a leaked table can't be replayed. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reauthenticatedAt: timestamp("reauthenticated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Last request on this session, for the idle timeout (#234). Written at most once a minute. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Short-lived pre-session MFA challenges after password verification (#103). `id` is the SHA-256 of the cookie token. */
export const mfaChallenges = pgTable(
  "mfa_challenges",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mfa_challenges_user_idx").on(t.userId)],
);

/** Per-user TOTP two-factor sign-in (#103). Secret is encrypted by the app; active only once verifiedAt is set. */
export const userMfa = pgTable("user_mfa", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  secretEncrypted: text("secret_encrypted").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  lastUsedStep: integer("last_used_step"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Single-use MFA recovery codes (#103). Only domain-separated SHA-256 hashes are stored. */
export const userRecoveryCodes = pgTable(
  "user_recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("user_recovery_codes_user_hash_idx").on(t.userId, t.codeHash),
    index("user_recovery_codes_user_idx").on(t.userId),
  ],
);

/** Pending user invites. The link carries the token; only its SHA-256 is stored. */
export const invites = pgTable("invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  roleId: uuid("role_id")
    .notNull()
    .references(() => roles.id, { onDelete: "cascade" }),
  invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One-time password reset links. Only the SHA-256 of each link token is stored. */
export const passwordResets = pgTable(
  "password_resets",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/** Single-row-per-key workspace settings (branding, AI config, etc). */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Per-user onboarding progress (#146): product tour and checklist dismissal. */
export const userOnboarding = pgTable("user_onboarding", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** When the user finished or skipped the first-sign-in tour. Null means not seen yet. */
  tourSeenAt: timestamp("tour_seen_at", { withTimezone: true }),
  /** When the user hid the setup checklist from Home. Null means still show it. */
  checklistDismissedAt: timestamp("checklist_dismissed_at", { withTimezone: true }),
  /** The user's Home widget layout (#209). Null means the default layout. Parsed by lib/home-layout.ts. */
  homeLayout: jsonb("home_layout"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An interviewer's Google Calendar OAuth grant. Refresh tokens are encrypted by the app. */
export const googleCalendarConnections = pgTable("google_calendar_connections", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: text("last_error"),
  workingTimeZone: text("working_time_zone").notNull().default("UTC"),
  workingDays: integer("working_days").array().notNull().default([1, 2, 3, 4, 5]),
  workStartMinute: integer("work_start_minute").notNull().default(540),
  workEndMinute: integer("work_end_minute").notNull().default(1020),
});

/* ---------- Jobs and pipeline ---------- */

export type ApplicationQuestion = {
  id: string;
  type: "short_text" | "long_text" | "yes_no" | "single_select" | "multi_select" | "file";
  label: string;
  help_text: string;
  required: boolean;
  options: string[];
};

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    department: text("department"),
    team: text("team"),
    location: text("location"),
    region: text("region"),
    headcount: integer("headcount"),
    description: text("description"),
    status: jobStatus("status").notNull().default("draft"),
    /* Optional details; nothing here is required. See apps/web/src/lib/job-fields.ts. */
    employmentType: text("employment_type"),
    workplaceType: text("workplace_type"),
    requisitionId: text("requisition_id"),
    compCurrency: text("comp_currency"),
    /** "year" or "hour". */
    compPeriod: text("comp_period"),
    compMin: integer("comp_min"),
    compMid: integer("comp_mid"),
    compMax: integer("comp_max"),
    /** Show the range on the careers page. */
    compPublic: boolean("comp_public").notNull().default(false),
    equityNote: text("equity_note"),
    hiringManagerId: uuid("hiring_manager_id").references(() => users.id, { onDelete: "set null" }),
    recruiterId: uuid("recruiter_id").references(() => users.id, { onDelete: "set null" }),
    targetStartDate: date("target_start_date", { mode: "string" }),
    priority: text("priority"),
    /** Hidden from the public careers page even while open. */
    confidential: boolean("confidential").notNull().default(false),
    internalNotes: text("internal_notes"),
    applicationQuestions: jsonb("application_questions").$type<ApplicationQuestion[]>().notNull().default([]),
    /** What interviewers rate on this job's scorecards, 1 to 4 each. */
    scorecardAttributes: text("scorecard_attributes")
      .array()
      .notNull()
      .default(["Role skills", "Problem solving", "Communication", "Ownership"]),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("jobs_slug_idx").on(t.slug), index("jobs_status_idx").on(t.status)],
);

/** Per-job pipeline stages, ordered by position. */
export const stages = pgTable(
  "stages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [index("stages_job_idx").on(t.jobId, t.position)],
);

/** Optional per-stage scheduling automation, off until a team opts in. */
export const stageSchedulingSettings = pgTable("stage_scheduling_settings", {
  stageId: uuid("stage_id").primaryKey().references(() => stages.id, { onDelete: "cascade" }),
  autoLinkMode: text("auto_link_mode").notNull().default("none"),
  reminderMinutes: integer("reminder_minutes"),
  /** Template emailed to the candidate when an application enters this stage. Null means off. */
  emailTemplateId: uuid("email_template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** External principals are independent of employee roles, sessions and job_team. */
export const agencies = pgTable("agencies", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
  /** Admin-only fee metadata (#359). Fields only; billing and invoicing are outside #24. */
  feeBasis: text("fee_basis"),
  feeRate: numeric("fee_rate", { precision: 12, scale: 2 }),
  feeCurrency: text("fee_currency"),
  feeEffectiveDate: date("fee_effective_date", { mode: "string" }),
  feeTerms: text("fee_terms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agencyRecruiters = pgTable("agency_recruiters", {
  id: uuid("id").primaryKey().defaultRandom(),
  agencyId: uuid("agency_id").notNull().references(() => agencies.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  name: text("name"),
  passwordHash: text("password_hash"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("agency_recruiters_email_idx").on(sql`lower(btrim(${t.email}))`),
  index("agency_recruiters_agency_idx").on(t.agencyId),
]);

export const agencyInvites = pgTable("agency_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  agencyId: uuid("agency_id").notNull().references(() => agencies.id, { onDelete: "cascade" }),
  recruiterId: uuid("recruiter_id").references(() => agencyRecruiters.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  name: text("name"),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("agency_invites_agency_idx").on(t.agencyId),
  index("agency_invites_email_idx").on(sql`lower(btrim(${t.email}))`),
]);

export const agencySessions = pgTable("agency_sessions", {
  id: text("id").primaryKey(),
  recruiterId: uuid("recruiter_id").notNull().references(() => agencyRecruiters.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("agency_sessions_recruiter_idx").on(t.recruiterId),
]);

export const agencyApiKeys = pgTable("agency_api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  recruiterId: uuid("recruiter_id").notNull().references(() => agencyRecruiters.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  prefix: text("prefix").notNull().unique(),
  keyHash: text("key_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("agency_api_keys_recruiter_idx").on(t.recruiterId),
]);

export const agencyJobAssignments = pgTable("agency_job_assignments", {
  agencyId: uuid("agency_id").notNull().references(() => agencies.id, { onDelete: "cascade" }),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  assignedBy: uuid("assigned_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.agencyId, t.jobId] }),
  index("agency_job_assignments_job_idx").on(t.jobId),
]);

/** Workspace/person-level agency candidate ownership windows (#360). Historical rows are preserved. */
export const agencyCandidateOwnership = pgTable("agency_candidate_ownership", {
  id: uuid("id").primaryKey().defaultRandom(),
  candidateId: uuid("candidate_id").notNull().references(() => candidates.id, { onDelete: "cascade" }),
  normalizedEmail: text("normalized_email").notNull(),
  agencyId: uuid("agency_id").notNull().references(() => agencies.id, { onDelete: "cascade" }),
  recruiterId: uuid("recruiter_id").references(() => agencyRecruiters.id, { onDelete: "set null" }),
  originJobId: uuid("origin_job_id").references(() => jobs.id, { onDelete: "set null" }),
  originApplicationId: uuid("origin_application_id").references(() => applications.id, { onDelete: "set null" }),
  ownershipDays: integer("ownership_days").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (t) => [
  index("agency_ownership_candidate_expires_idx").on(t.candidateId, t.expiresAt),
  index("agency_ownership_email_expires_idx").on(sql`lower(btrim(${t.normalizedEmail}))`, t.expiresAt),
  index("agency_ownership_agency_idx").on(t.agencyId),
]);

/** Accepted agency candidate submissions (#360). 1-to-1 with an application. */
export const agencySubmissions = pgTable("agency_submissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  agencyId: uuid("agency_id").notNull().references(() => agencies.id, { onDelete: "cascade" }),
  recruiterId: uuid("recruiter_id").references(() => agencyRecruiters.id, { onDelete: "set null" }),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  candidateId: uuid("candidate_id").notNull().references(() => candidates.id, { onDelete: "cascade" }),
  applicationId: uuid("application_id").notNull().unique().references(() => applications.id, { onDelete: "cascade" }),
  ownershipWindowId: uuid("ownership_window_id").references(() => agencyCandidateOwnership.id, { onDelete: "set null" }),
  submittedName: text("submitted_name").notNull(),
  submittedEmail: text("submitted_email").notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("agency_submissions_agency_job_idx").on(t.agencyId, t.jobId, t.acceptedAt),
  index("agency_submissions_candidate_idx").on(t.candidateId),
  index("agency_submissions_recruiter_idx").on(t.recruiterId),
]);

export const jobTeam = pgTable(
  "job_team",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    teamRole: teamRole("team_role").notNull().default("interviewer"),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.userId] }), index("job_team_user_idx").on(t.userId)],
);

const rediscoveryDismissalVisible = sql`pennyats_can_see_job(job_id) AND pennyats_can_see_candidate(candidate_id)`;
const rediscoveryDismissalWritable = sql`
  ${rediscoveryDismissalVisible}
  AND (
    pennyats_is_system()
    OR pennyats_flag('move_applications')
    OR pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter', 'coordinator')
  )
`;

/** Past applicants a person dismissed from one job's "Past candidates who may fit" panel (#251). */
export const rediscoveryDismissals = pgTable(
  "rediscovery_dismissals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    dismissedBy: uuid("dismissed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rediscovery_dismissals_job_candidate_idx").on(t.jobId, t.candidateId),
    index("rediscovery_dismissals_candidate_idx").on(t.candidateId),
    pgPolicy("rediscovery_dismissals_select", { for: "select", using: rediscoveryDismissalVisible }),
    pgPolicy("rediscovery_dismissals_insert", {
      for: "insert",
      withCheck: sql`${rediscoveryDismissalWritable} AND (pennyats_is_system() OR dismissed_by = pennyats_actor())`,
    }),
    pgPolicy("rediscovery_dismissals_delete", { for: "delete", using: rediscoveryDismissalWritable }),
  ],
).enableRLS();

/* ---------- Candidates and applications ---------- */

export const candidates = pgTable(
  "candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fullName: text("full_name").notNull(),
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    location: text("location"),
    source: text("source"),
    tags: text("tags").array().notNull().default([]),
    /** Storage key for an uploaded resume (see apps/web/src/lib/storage.ts). */
    resumeKey: text("resume_key"),
    /** Original file name, shown in the UI and used on download. */
    resumeName: text("resume_name"),
    /**
     * Malware scan outcome for the current resume (#180): clean, quarantined, failed, or skipped.
     * Null means a legacy upload from before scan status existed.
     */
    resumeScanStatus: text("resume_scan_status"),
    resumeScannedAt: timestamp("resume_scanned_at", { withTimezone: true }),
    /**
     * Local resume text parsing outcome for the current resume (#315):
     * pending, parsed, unparsed (e.g. scanned PDF with no text layer), failed, or skipped (held by scan).
     * Null means no resume or a legacy upload from before parsing existed.
     */
    resumeParseStatus: text("resume_parse_status"),
    /** Short machine code explaining why parsing did not produce text (never raw bytes or stack traces). */
    resumeParseError: text("resume_parse_error"),
    resumeParsedAt: timestamp("resume_parsed_at", { withTimezone: true }),
    /** When the candidate agreed to the privacy notice on the apply form, if one was required. */
    consentedAt: timestamp("consented_at", { withTimezone: true }),
    resumeText: text("resume_text"),
    /** Stored, automatically refreshed search evidence; candidate RLS applies to this column. */
    searchVector: tsvector("search_vector").generatedAlwaysAs(sql`
      setweight(to_tsvector('simple', coalesce("full_name", '')), 'A') ||
      setweight(to_tsvector('simple', coalesce(pennyats_search_tags("tags"), '')), 'A') ||
      setweight(to_tsvector('simple', coalesce("resume_text", '')), 'B')`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Emails are stored lowercased; one candidate per email. Candidates without an email are allowed.
  (t) => [
    uniqueIndex("candidates_email_idx").on(t.email),
    index("candidates_search_vector_idx").using("gin", t.searchVector),
    check(
      "candidates_resume_scan_status_check",
      sql`${t.resumeScanStatus} is null or ${t.resumeScanStatus} in ('clean', 'quarantined', 'failed', 'skipped')`,
    ),
    check(
      "candidates_resume_parse_status_check",
      sql`${t.resumeParseStatus} is null or ${t.resumeParseStatus} in ('pending', 'parsed', 'unparsed', 'failed', 'skipped')`,
    ),
  ],
);

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id").references(() => stages.id),
    status: applicationStatus("status").notNull().default("active"),
    rejectionReason: text("rejection_reason"),
    searchVector: tsvector("search_vector").generatedAlwaysAs(sql`setweight(to_tsvector('simple', coalesce("rejection_reason", '')), 'C')`),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
    stageChangedAt: timestamp("stage_changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("applications_candidate_job_idx").on(t.candidateId, t.jobId),
    index("applications_job_stage_idx").on(t.jobId, t.stageId),
    index("applications_search_vector_idx").using("gin", t.searchVector),
  ],
);

/** Voluntary applicant self-identification. Never joined into hiring views, reports, or AI input. */
export const candidateEeoResponses = pgTable("candidate_eeo_responses", {
  candidateId: uuid("candidate_id").primaryKey().references(() => candidates.id, { onDelete: "cascade" }),
  gender: text("gender"),
  raceEthnicity: text("race_ethnicity"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Minimal request ledger: no names or email addresses survive a candidate deletion. */
export const privacyRequests = pgTable("privacy_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  status: text("status").notNull().default("open"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (t) => [
  index("privacy_requests_status_due_idx").on(t.status, t.dueAt),
  check("privacy_requests_kind_check", sql`${t.kind} in ('access', 'deletion')`),
  check("privacy_requests_status_check", sql`${t.status} in ('open', 'completed', 'denied')`),
]);

/**
 * Anonymous careers-page completion funnel (job page views, apply starts, submits).
 * No candidate details — counters only. Cascades when the job is deleted.
 */
export const careersFunnelEvents = pgTable(
  "careers_funnel_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    /** view | start | submit */
    kind: text("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("careers_funnel_events_job_created_idx").on(t.jobId, t.createdAt),
    index("careers_funnel_events_kind_created_idx").on(t.kind, t.createdAt),
  ],
);

/* ---------- Interview loop ---------- */

/** The interview plan: interviews a job runs in each stage. */
export const interviewTemplates = pgTable(
  "interview_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id")
      .notNull()
      .references(() => stages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(45),
    /** Scorecard attributes this interview covers. Empty means all of the job's attributes. */
    attributes: text("attributes").array().notNull().default([]),
    /** Shown to interviewers on the scorecard form. */
    instructions: text("instructions"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("interview_templates_stage_idx").on(t.stageId, t.position)],
);

/** Default interviewers for a planned interview. */
export const interviewTemplateInterviewers = pgTable(
  "interview_template_interviewers",
  {
    templateId: uuid("template_id")
      .notNull()
      .references(() => interviewTemplates.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.templateId, t.userId] })],
);

/**
 * One interview for one candidate's application, created from the plan when they enter a
 * stage, or added by hand. Name, stage and attributes are copied, so editing or deleting
 * the plan later doesn't rewrite a candidate's history. Status is derived (see
 * apps/web/src/lib/interviews.ts) from the timestamps and submitted scorecards.
 */
export const interviews = pgTable(
  "interviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").references(() => interviewTemplates.id, { onDelete: "set null" }),
    stageId: uuid("stage_id").references(() => stages.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    stageName: text("stage_name").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(45),
    attributes: text("attributes").array().notNull().default([]),
    instructions: text("instructions"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    scheduledTimeZone: text("scheduled_time_zone"),
    meetingLocation: text("meeting_location"),
    googleEventId: text("google_event_id"),
    googleEventOwnerId: uuid("google_event_owner_id").references(() => users.id, { onDelete: "set null" }),
    googleSyncError: text("google_sync_error"),
    googleSyncFingerprint: text("google_sync_fingerprint"),
    googleEventEtag: text("google_event_etag"),
    googleRsvps: jsonb("google_rsvps").$type<{ candidate: string | null; interviewers: { userId: string; status: string }[] }>(),
    googleLastSyncedAt: timestamp("google_last_synced_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("interviews_application_idx").on(t.applicationId),
    // A planned interview is created once per application. Ad hoc ones (no template) can repeat.
    uniqueIndex("interviews_application_template_idx").on(t.applicationId, t.templateId),
  ],
);

/** Who runs an interview for a candidate. */
export const interviewInterviewers = pgTable(
  "interview_interviewers",
  {
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.interviewId, t.userId] }), index("interview_interviewers_user_idx").on(t.userId)],
);

/** One revocable, candidate-scoped direct booking link per interview. Only its hash is stored. */
export const interviewBookingLinks = pgTable("interview_booking_links", {
  interviewId: uuid("interview_id").primaryKey().references(() => interviews.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One revocable availability request for the application's current stage. */
export const candidateAvailabilityLinks = pgTable("candidate_availability_links", {
  applicationId: uuid("application_id").primaryKey().references(() => applications.id, { onDelete: "cascade" }),
  stageId: uuid("stage_id").notNull().references(() => stages.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Candidate-proposed windows are suggestions, not reserved interviewer time. */
export const candidateAvailabilityWindows = pgTable("candidate_availability_windows", {
  id: uuid("id").primaryKey().defaultRandom(),
  applicationId: uuid("application_id").notNull().references(() => applications.id, { onDelete: "cascade" }),
  stageId: uuid("stage_id").notNull().references(() => stages.id, { onDelete: "cascade" }),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  timeZone: text("time_zone").notNull(),
  source: text("source").notNull().default("availability_link"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("candidate_availability_windows_application_idx").on(t.applicationId, t.stageId)]);

/* ---------- Feedback, notes, email ---------- */

export const scorecards = pgTable(
  "scorecards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    /** Stage name at the time of the interview, kept as text so renaming a stage doesn't rewrite history. */
    stageName: text("stage_name").notNull(),
    /** The interview this feedback is for, when it came from the interview loop. */
    interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "set null" }),
    /** Attribute ratings from 1 to 4, e.g. { "Problem solving": 4 } */
    ratings: jsonb("ratings").$type<Record<string, number>>().notNull().default({}),
    recommendation: recommendation("recommendation").notNull(),
    summary: text("summary"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // One scorecard per interviewer per stage; submitting again edits it.
  (t) => [
    // One scorecard per interviewer per interview; resubmitting edits it.
    uniqueIndex("scorecards_author_interview_idx")
      .on(t.interviewId, t.authorId)
      .where(sql`${t.interviewId} is not null`),
    // Scorecards not tied to an interview: one per interviewer per stage, as before.
    uniqueIndex("scorecards_author_stage_idx")
      .on(t.applicationId, t.authorId, t.stageName)
      .where(sql`${t.interviewId} is null`),
    index("scorecards_application_idx").on(t.applicationId),
  ],
);

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    body: text("body").notNull(),
    searchVector: tsvector("search_vector").generatedAlwaysAs(sql`setweight(to_tsvector('simple', "body"), 'C')`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notes_candidate_idx").on(t.candidateId), index("notes_search_vector_idx").using("gin", t.searchVector)],
);

/**
 * Notes tied to one application (candidate + job), such as the recruiter's phone screen.
 * One per application and kind; saving again edits it. Kept when the application is
 * rejected or withdrawn, deleted with the candidate.
 */
export const applicationNotes = pgTable(
  "application_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("phone_screen"),
    body: text("body").notNull(),
    searchVector: tsvector("search_vector").generatedAlwaysAs(sql`setweight(to_tsvector('simple', "body"), 'C')`),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("application_notes_application_kind_idx").on(t.applicationId, t.kind), index("application_notes_search_vector_idx").using("gin", t.searchVector)],
);

/**
 * In-app notifications. They point at an application or interview and store no candidate
 * details; text is rendered from current data, and rows go when the application does.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** application, stage_changed, interview_assigned */
    kind: text("kind").notNull(),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "cascade" }),
    interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    /** Non-personal context such as the stage name at the time. */
    data: jsonb("data").$type<Record<string, string>>().notNull().default({}),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt)],
);

/** Folders for organizing email templates. Deleting a folder leaves its templates unfiled. */
export const emailTemplateFolders = pgTable(
  "email_template_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("email_template_folders_name_idx").on(sql`lower(${t.name})`)],
);

export const emailTemplates = pgTable(
  "email_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    folderId: uuid("folder_id").references(() => emailTemplateFolders.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    /** Plain-text version, derived from `bodyHtml`. Sent as the text part of the email. */
    body: text("body").notNull(),
    /** Sanitized rich text. Empty for templates written before rich text; those fall back to `body`. */
    bodyHtml: text("body_html").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("email_templates_folder_idx").on(t.folderId)],
);

export const emails = pgTable(
  "emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
    /** Set when the email was sent automatically because the application entered this stage. */
    stageId: uuid("stage_id").references(() => stages.id, { onDelete: "set null" }),
    direction: text("direction").notNull().default("outbound"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    bodyHtml: text("body_html"),
    /** sending, sent, failed, or skipped (no SMTP, no candidate email). */
    status: text("status").notNull().default("sent"),
    error: text("error"),
    /** One automatic email per application and stage, however often the card moves. */
    triggerKey: text("trigger_key").unique(),
    sentBy: uuid("sent_by").references(() => users.id),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("emails_candidate_idx").on(t.candidateId)],
);

/** Durable, uniquely keyed scheduling mail. A sending claim is never retried automatically. */
export const schedulingDeliveries = pgTable("scheduling_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  dedupeKey: text("dedupe_key").notNull().unique(),
  applicationId: uuid("application_id").notNull().references(() => applications.id, { onDelete: "cascade" }),
  candidateId: uuid("candidate_id").notNull().references(() => candidates.id, { onDelete: "cascade" }),
  interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  subject: text("subject").notNull(),
  bodyEncrypted: text("body_encrypted").notNull(),
  scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  lastError: text("last_error"),
  messageId: text("message_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("scheduling_deliveries_due_idx").on(t.status, t.scheduledFor),
  index("scheduling_deliveries_application_idx").on(t.applicationId)]);

/**
 * A candidate record that was merged into another (#311). Its old id keeps resolving to the surviving
 * candidate (API, links), and what the merged-away record held is kept so a person can see or restore it.
 * The snapshot holds the same person's details, so it goes with the candidate on delete, export, and purge.
 */
export const candidateAliases = pgTable(
  "candidate_aliases",
  {
    /** The merged-away candidate's old id. */
    id: uuid("id").primaryKey(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    mergedBy: uuid("merged_by").references(() => users.id, { onDelete: "set null" }),
    mergedAt: timestamp("merged_at", { withTimezone: true }).notNull().defaultNow(),
    /** Contact details, tags, and counts of what moved. Never shown outside the candidate's own profile and export. */
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull().default({}),
    /** The merged-away profile's resume file, kept when the surviving profile already had one. */
    resumeKey: text("resume_key"),
    resumeName: text("resume_name"),
  },
  (t) => [index("candidate_aliases_candidate_idx").on(t.candidateId)],
);

/** Audit trail of stage moves and status changes. */
export const activity = pgTable(
  "activity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    actorId: uuid("actor_id").references(() => users.id),
    type: text("type").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activity_application_idx").on(t.applicationId),
    index("activity_search_grams_idx").using("gin", sql`pennyats_search_grams(${t.data}::text)`),
  ],
);

/**
 * Record of privacy-sensitive actions (deletions, exports, retention purges), kept so
 * you can show a request was handled. Never store the deleted person's details here.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    action: text("action").notNull(),
    /** Null for automated runs such as a scheduled retention purge. */
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    /** user (signed in), api_key (a script using a key), agent (an AI agent such as the MCP server), system. */
    actorType: text("actor_type").notNull().default("user"),
    /** The API key that made the change, when it came through the API. */
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt)],
);

/* ---------- Candidate integrity (#214, #215) ---------- */
/*
 * Observations that ask a person to look, never determinations. Nothing here stores a score,
 * probability, or ranking, and nothing here changes an application. Every table cascades on
 * candidate delete and is part of the candidate data export. See docs/integrity/architecture.md.
 */

/** One execution of the integrity rules for a candidate. A failed run is recorded with a short code, never as clean. */
export const integrityCheckRuns = pgTable(
  "integrity_check_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "set null" }),
    /** apply, add, import, or manual. */
    trigger: text("trigger").notNull(),
    /** The rules that ran, for example "phone.shared@1,profile_url.shared@1". */
    ruleSet: text("rule_set").notNull(),
    /** completed, partial (some rule errored), or failed (nothing could be checked). */
    status: text("status").notNull(),
    /** Short machine code such as rule_failed or run_failed. Raw error text is never stored. */
    errorCode: text("error_code"),
    findingsObserved: integer("findings_observed").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("integrity_check_runs_candidate_idx").on(t.candidateId, t.startedAt),
    check("integrity_check_runs_trigger_check", sql`${t.trigger} in ('apply', 'add', 'import', 'manual')`),
    check("integrity_check_runs_status_check", sql`${t.status} in ('completed', 'partial', 'failed')`),
  ],
);

/** An observation. `key` is stable per rule, version, subject, and evidence, so reruns upsert the same row. */
export const integrityFindings = pgTable(
  "integrity_findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    ruleId: text("rule_id").notNull(),
    ruleVersion: integer("rule_version").notNull(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "set null" }),
    /** info or needs_review. There is no higher level and no numeric score. */
    severity: text("severity").notNull(),
    /** open, reviewed, dismissed, resolved, or not_observed (a later run no longer saw it). */
    status: text("status").notNull().default("open"),
    title: text("title").notNull(),
    /** Plain language, never accuses the candidate and never names another person. */
    explanation: text("explanation").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("integrity_findings_key_idx").on(t.key),
    index("integrity_findings_candidate_idx").on(t.candidateId, t.status),
    check("integrity_findings_severity_check", sql`${t.severity} in ('info', 'needs_review')`),
    check(
      "integrity_findings_status_check",
      sql`${t.status} in ('open', 'reviewed', 'dismissed', 'resolved', 'not_observed')`,
    ),
  ],
);

/**
 * What a finding rests on. One row per related record. The related candidate cascades, so
 * deleting that person removes the link instead of leaving an id behind. The matched value is
 * kept only as a short hash.
 */
export const integrityFindingEvidence = pgTable(
  "integrity_finding_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    findingId: uuid("finding_id")
      .notNull()
      .references(() => integrityFindings.id, { onDelete: "cascade" }),
    /** Which field matched, for example phone or profile_url. */
    kind: text("kind").notNull(),
    valueHash: text("value_hash").notNull(),
    relatedCandidateId: uuid("related_candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("integrity_finding_evidence_unique_idx").on(t.findingId, t.kind, t.relatedCandidateId),
    index("integrity_finding_evidence_related_idx").on(t.relatedCandidateId),
  ],
);

/** A person's decision about a finding. The latest review sets the finding's status. */
export const integrityReviews = pgTable(
  "integrity_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    findingId: uuid("finding_id")
      .notNull()
      .references(() => integrityFindings.id, { onDelete: "cascade" }),
    reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }),
    /** reviewed, dismissed, resolved, or reopened. */
    action: text("action").notNull(),
    note: text("note"),
    /** A dismissal that should hold for this pair of records. */
    rememberPair: boolean("remember_pair").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("integrity_reviews_finding_idx").on(t.findingId, t.createdAt),
    check("integrity_reviews_action_check", sql`${t.action} in ('reviewed', 'dismissed', 'resolved', 'reopened')`),
  ],
);

/** SHA-256 and size of an uploaded document. The file itself is never copied here. */
export const candidateDocumentFingerprints = pgTable(
  "candidate_document_fingerprints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("candidate_document_fingerprints_unique_idx").on(t.candidateId, t.sha256),
    index("candidate_document_fingerprints_sha_idx").on(t.sha256),
  ],
);

/**
 * Hashes derived from a candidate's resume text (#217), so other records can find theirs without
 * reading every resume: `text` (the whole normalized text), `band` (MinHash bands for similar
 * text), and `passage` (long lines). Short hashes only, never the text. Rebuilt from
 * `candidates.resume_text` on every integrity check.
 */
export const candidateTextFingerprints = pgTable(
  "candidate_text_fingerprints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("candidate_text_fingerprints_unique_idx").on(t.candidateId, t.kind, t.value),
    index("candidate_text_fingerprints_lookup_idx").on(t.kind, t.value),
    check("candidate_text_fingerprints_kind_check", sql`${t.kind} in ('text', 'band', 'passage')`),
  ],
);

/** One row per application submission, for volume checks. The IP is stored only as a keyed hash and purged on a short retention. */
export const integritySubmissionEvents = pgTable(
  "integrity_submission_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("integrity_submission_events_created_idx").on(t.createdAt),
    index("integrity_submission_events_candidate_idx").on(t.candidateId, t.createdAt),
  ],
);

/**
 * Email ownership links (#215). One row per link sent; only the SHA-256 of the token is stored.
 * A confirmed row says the person who opened the link controls that address. An unconfirmed one
 * is a neutral status, never an integrity finding. Kept with the candidate and exported with them.
 */
export const candidateEmailVerifications = pgTable(
  "candidate_email_verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    /** The address the link was sent to. A later change of address makes the confirmation stale. */
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The signed-in person who sent it; null when it went out automatically after an application. */
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("candidate_email_verifications_token_idx").on(t.tokenHash),
    index("candidate_email_verifications_candidate_idx").on(t.candidateId, t.createdAt),
  ],
);

/* ---------- Public API and webhooks ---------- */

/**
 * Keys for the public REST API (/api/v1). A key acts as one user and can never do more than
 * that user; scopes narrow it further. Only the SHA-256 of the full key is stored. The
 * prefix is the visible, non-secret part used to tell keys apart.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scopes: text("scopes").array().notNull().default([]),
    /** Source for candidates this key adds (e.g. "Gem"), unless the request names one. Feeds the sources report. */
    source: text("source"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("api_keys_prefix_idx").on(t.prefix), uniqueIndex("api_keys_hash_idx").on(t.keyHash)],
);

/** Outgoing webhook endpoints. The signing secret is encrypted with AUTH_SECRET, since HMAC needs it back. */
export const webhooks = pgTable("webhooks", {
  id: uuid("id").primaryKey().defaultRandom(),
  url: text("url").notNull(),
  /** Event names, e.g. application.created. */
  events: text("events").array().notNull().default([]),
  secretEncrypted: text("secret_encrypted").notNull(),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One event for one webhook, with its delivery state. Payloads hold ids and stage names
 * only, never names or contact details. Rows go when the candidate they are about does.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    /** Same for every webhook that receives this event, so receivers can de-duplicate. */
    eventId: uuid("event_id").notNull(),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    /** pending, delivered, or failed (gave up after the last retry). */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt),
    index("webhook_deliveries_webhook_idx").on(t.webhookId, t.createdAt),
  ],
);

/** Tracks whether the instance has been set up (first admin created). */
export const instance = pgTable(
  "instance",
  {
    id: boolean("id").primaryKey().default(true),
    setupComplete: boolean("setup_complete").notNull().default(false),
  },
  // Single-row table: the only allowed id is true.
  () => [check("instance_singleton", sql`"id" = true`)],
);

/* ---------- Hires (#268, Hire to Day 1 epic #265) ---------- */

/**
 * One row per hired application: the record that offers, plans, and handoffs read from
 * (docs/onboarding/architecture.md, "hires"). It holds logistics only (name snapshot, contact email,
 * start date, manager, department, location). Never store SSNs, bank details, government ID numbers,
 * document images, or EEO answers here. It cascades with the application and candidate, and is
 * included in the candidate data export. `status`, `hire_type`, `work_arrangement` and the cancel
 * reason are text with check constraints, like the other status columns.
 */
export const hires = pgTable(
  "hires",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    /** Foreign key to `offers` is added by the Phase 2 migration, when that table exists. */
    offerId: uuid("offer_id"),
    status: text("status").$type<"pending" | "preboarding" | "active" | "completed" | "cancelled" | "no_show">().notNull().default("pending"),
    /** Same keys as `EMPLOYMENT_TYPES`. Null while unknown (a skipped step); flagged as missing. */
    hireType: text("hire_type").$type<"full_time" | "part_time" | "contract" | "internship" | "temporary">(),
    fullName: text("full_name").notNull(),
    preferredName: text("preferred_name"),
    contactEmail: text("contact_email"),
    jobTitle: text("job_title").notNull(),
    department: text("department"),
    location: text("location"),
    workArrangement: text("work_arrangement").$type<"onsite" | "hybrid" | "remote">(),
    timeZone: text("time_zone"),
    startDate: date("start_date", { mode: "string" }),
    managerUserId: uuid("manager_user_id").references(() => users.id, { onDelete: "set null" }),
    workEmail: text("work_email"),
    externalRef: text("external_ref"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    /** A code only; goes in events. */
    cancelReasonCode: text("cancel_reason_code").$type<"offer_declined" | "offer_rescinded" | "withdrew" | "no_show" | "other">(),
    /** Free text for staff. Never sent in events. */
    cancelNote: text("cancel_note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hires_application_idx").on(t.applicationId),
    index("hires_status_start_idx").on(t.status, t.startDate),
    index("hires_manager_idx").on(t.managerUserId),
    index("hires_job_idx").on(t.jobId),
    check("hires_status_check", sql`${t.status} in ('pending', 'preboarding', 'active', 'completed', 'cancelled', 'no_show')`),
    check("hires_hire_type_check", sql`${t.hireType} is null or ${t.hireType} in ('full_time', 'part_time', 'contract', 'internship', 'temporary')`),
    check("hires_work_arrangement_check", sql`${t.workArrangement} is null or ${t.workArrangement} in ('onsite', 'hybrid', 'remote')`),
    check("hires_cancel_reason_check", sql`${t.cancelReasonCode} is null or ${t.cancelReasonCode} in ('offer_declined', 'offer_rescinded', 'withdrew', 'no_show', 'other')`),
    check("hires_preboarding_needs_start_check", sql`${t.status} <> 'preboarding' or ${t.startDate} is not null`),
  ],
);

/**
 * Per-hire timeline, append-only (the counterpart of `activity` for hires). `data` holds ids,
 * enums, and dates only: never names, emails, or note text. The app role can insert through the
 * system path only and nobody can update or delete rows.
 */
export const onboardingEvents = pgTable(
  "onboarding_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hireId: uuid("hire_id")
      .notNull()
      .references(() => hires.id, { onDelete: "cascade" }),
    /** Foreign key to `onboarding_tasks` is added in Phase 4. */
    taskId: uuid("task_id"),
    type: text("type").notNull(),
    actorType: text("actor_type").$type<"user" | "new_hire" | "external" | "api_key" | "agent" | "system">().notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("onboarding_events_hire_idx").on(t.hireId, t.createdAt),
    check("onboarding_events_actor_type_check", sql`${t.actorType} in ('user', 'new_hire', 'external', 'api_key', 'agent', 'system')`),
  ],
);

/** Immutable submitted question snapshots; application deletion cascades from the candidate. */
export const applicationAnswers = pgTable("application_answers", {
  id: uuid("id").primaryKey().defaultRandom(),
  applicationId: uuid("application_id").notNull().references(() => applications.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
  question: jsonb("question").$type<ApplicationQuestion>().notNull(),
  values: text("values").array().notNull().default([]),
  fileKey: text("file_key"),
  fileName: text("file_name"),
  fileScanStatus: text("file_scan_status"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("application_answers_application_idx").on(t.applicationId)]);

/** Each configuration change advances the generation, including pause and re-enable. */
export const workflowRules = pgTable("workflow_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
  approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
  generation: integer("generation").notNull().default(1),
  enabled: boolean("enabled").notNull().default(false),
  definition: jsonb("definition").notNull(),
});

/** A run snapshots its matching definition in the producer transaction and doubles as durable queue work. */
export const workflowRuns = pgTable("workflow_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  ruleId: uuid("rule_id").notNull().references(() => workflowRules.id, { onDelete: "cascade" }),
  generation: integer("generation").notNull(),
  trigger: text("trigger").notNull(),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  applicationId: uuid("application_id").references(() => applications.id, { onDelete: "cascade" }),
  interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("workflow_event_rule").on(t.eventId, t.ruleId), index("workflow_run_history").on(t.ruleId, t.createdAt), index("workflow_run_created").on(t.createdAt)]);

export const workflowSteps = pgTable("workflow_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull().references(() => workflowRuns.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  action: jsonb("action").notNull(),
  status: text("status").notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  reason: text("reason"),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("workflow_step_position").on(t.runId, t.position), index("workflow_step_due").on(t.status, t.dueAt)]);

export const workflowBudgets = pgTable("workflow_budgets", {
  key: text("key").primaryKey(),
  minute: timestamp("minute", { withTimezone: true }).notNull(),
  used: integer("used").notNull(),
});
