# Hire to Day 1: architecture proposal

Tracking: epic [#265](https://github.com/PennyATS/PennyATS/issues/265), under the umbrella [#113](https://github.com/PennyATS/PennyATS/issues/113). This document is Phase 0, tracked in [#267](https://github.com/PennyATS/PennyATS/issues/267). The other phases are listed in the epic and in [ROADMAP.md](../../ROADMAP.md) section 9.

Status: proposal. Nothing here is shipped. A capability counts as shipped only when its phase issue closes and its verification passes. Every table, column, permission, scope, and event below is a proposal unless it is marked "exists".

This is software design guidance. The e-signature section describes what the software supports. It is not legal advice and PennyATS does not certify anyone's compliance.

## Principles

1. **The hire record is the hinge.** Everything after "hired" reads from one `hires` row. Anything outside PennyATS (HRIS, IT tickets, payroll, chat) is reached through events, the API, and MCP, not rebuilt.
2. **Handoff over replacement.** PennyATS is not an HRIS. Payroll, benefits, tax forms, and the employee master record stay in the HRIS.
3. **Do not store what is not needed.** No SSN, bank details, government ID numbers, or I-9 document images (see [Security and privacy](#security-and-privacy)).
4. **Everything is an API.** Anything a person can do in the onboarding UI is doable through REST and MCP with a scoped key, the same permission check, and an audit entry.
5. **Permissions first.** Every new action goes through `can(user, permission)` in `apps/web/src/lib/permissions.ts`, with a row in the role matrix test. Compensation in offers reuses `jobs.view_compensation` and `jobs.edit_compensation` (#97).
6. **Row-level security on every new table that holds candidate or hire data**, tested as the restricted role (`docs/rls.md`, #119).
7. **No automatic consequences.** Nothing sends an email, creates an account elsewhere, signs, or marks someone as started unless a person did it or a person configured a rule that says so. Every such rule is off by default.
8. **AI stays optional.** Any AI feature (a draft welcome email, a suggested plan) goes through `getAiFor(feature)`, is off by default, uses the admin's own key, and is absent in demo mode. Phases 1 to 9 need no AI.
9. **Honest legal posture.** Offers, signatures, and onboarding documents are described as tools that help an employer, never as legal advice or certification (#122).
10. **Original design.** The flow and feature set match what a hiring team expects. Names, copy, layouts, and code are PennyATS's own.

## The flow

```
offer (draft, approve, send, sign) -> hired -> hire record -> onboarding plan (tasks) -> preboarding portal -> Day 1 -> 30/60/90 -> feedback and analytics
                                         |
                                         +-> events, webhooks, API, MCP -> HRIS, IT, payroll, Slack
```

| Step | What happens | Human or rule | Phase |
| --- | --- | --- | --- |
| Offer draft | A recruiter fills an offer from a template for an application | Human | 2 |
| Approval | Named approvers approve or reject | Human | 2 |
| Send and sign | The candidate signs through a private link, then a company signer countersigns | Human sends, candidate signs | 3 |
| Hired | `applications.status` becomes `hired` (exists, `applications.hire`) | Human | exists |
| Hire record | A `hires` row is created for the application | Human, or a rule an admin switched on | 1 |
| Plan | A plan is generated from a template, then reviewed | Human picks or confirms the template | 4 |
| Preboarding | The new hire gets a portal link and completes their tasks | Human releases the link | 6 |
| Day 1 | Status moves to `active` | Human confirms, or a rule an admin switched on | 1 |
| 30/60/90 | Goals and feedback requests | Human configured | 9 |

## What exists today (audit)

Checked against the repository at the time of writing. Paths are relative to the repo root.

| Area | Existing code | How the onboarding suite uses it |
| --- | --- | --- |
| Permissions | `apps/web/src/lib/permissions.ts`: `PERMISSION_GROUPS` (43 permissions), `ROLE_PRESETS` (8), `JOB_SCOPED_PERMISSIONS`, `TEAM_ROLE_PRESETS`, `can(actor, permission, { jobId })` | New permissions are added here. Job-scoped ones also go into `JOB_SCOPED_PERMISSIONS` and the team role presets. |
| Role resolution | `lib/role-rules.ts` (`effectivePermissions`), `lib/roles.ts` (`listRoles`, `roleKeysWith`), `roles` table (custom roles from #99) | Task owners of type `role` resolve through `roleKeysWith`, so custom roles work. |
| Matrix test | `apps/web/src/lib/permissions-matrix.test.ts` | Gains one row per new permission, written by hand. |
| Job access | `lib/hiring.ts` (`visibleJobIds`, `canSeeJob`, `canSeeCandidate`), `lib/auth.ts` (`requireJobAccess`, `requireApplicationAccess`, `requireCandidateAccess`), `job_team` and `team_role` | New `requireHireAccess` and `requireOfferAccess` follow the same shape and answer 404 outside scope. |
| Confidential jobs | `jobs.confidential`, `jobs.view_confidential`, left out of `visibleJobIds` | A hire or offer on a confidential job is visible only to that job's team and to roles with `jobs.view_confidential`. Inherited through job visibility, no new rule. |
| Sensitive data | #97: `jobs.view_compensation`, `jobs.edit_compensation`, phone screen read and write split | Offer compensation reuses both. See [Compensation rules](#compensation-rules). |
| RLS | `packages/db/migrations/0026_row_level_security.sql` (`pennyats_actor`, `pennyats_flag`, `pennyats_is_system`, `pennyats_can_see_job`, `pennyats_can_see_application`, `pennyats_can_read_phone_screens`), `0031` (integrity policies), `lib/db-context.ts` (`actorFlags`, `asSystem`), `apps/web/tests/integration/rls.spec.ts` | Each new table copies a named policy. See [RLS approach per table](#row-level-security). |
| Audit log | `audit_log` with `actor_type` (user, api_key, agent, system) and `apiKeyId`, `lib/audit.ts` (`AUDIT_ACTION_LABELS`) | Configuration and access changes. New actions are added to the labels. |
| Activity | `activity` table and `logActivity` in `lib/hiring.ts` | Candidate timeline entries for offers and hire creation. |
| Notifications | `notifications` table, `notify()` in `lib/notifications.ts`, `NOTIFICATION_KINDS` in `lib/personal-settings.ts` (`application`, `stage_changed`, `interview_assigned`) | New kinds for task assignment and due dates (Phase 5). The table has `application_id` and `interview_id` only, so Phase 5 adds nullable `hire_id` and `task_id` columns. |
| Email layer | `lib/smtp.ts`, `lib/candidate-email.ts` (records every attempt in `emails`, `trigger_key` keeps one automatic email per key), `lib/email-templates.ts` (`sanitizeEmailHtml`, `renderEmailHtml`, `mergeValues`), `email_templates` | Welcome and reminder emails, offer letters, signature links. |
| Token patterns | `lib/booking.ts` (`bookingToken`: 32 random bytes base64url; `bookingTokenHash`: SHA-256 hex), `interview_booking_links`, `candidate_availability_links`, `candidate_email_verifications`, `sessions` (hash of cookie token) | New-hire portal and signing links. See [Token design](#token-design). |
| Private uploads | `lib/resume-upload.ts` (validate, content check, scan, store), `lib/storage.ts` and `lib/s3-storage.ts`, `lib/file-encryption.ts` (sealed bytes), `lib/malware-scan.ts`, `docs/secure-uploads.md`, `apps/web/scripts/storage-gc.mts` | Onboarding documents and signed PDFs. The GC script must learn the new key columns first (see [Mechanisms that must change](#mechanisms-that-must-change)). |
| Encryption | `lib/field-encryption.ts`, `lib/secret-encryption.ts`, `docs/encryption.md` | Sealed document bytes. Link tokens are hashed, not encrypted. |
| API and webhooks | `lib/api/routes.ts`, `lib/api/schemas.ts`, `lib/api/scopes.ts` (`SCOPES`, `SCOPE_PERMISSIONS`, `READ_SCOPES`), `apiHandler`, `lib/webhooks.ts` (`queueWebhookEvent`), `lib/webhook-events.ts` (`WEBHOOK_EVENT_NAMES`), `docs/api.md`, `pnpm api:spec` | New scopes and events. Payloads stay thin: ids, enums, dates, short labels. |
| MCP | `packages/mcp/src/tools.ts` with kinds `read`, `write`, `destructive`; `docs/mcp.md`; `apps/web/tests/integration/mcp.spec.ts` | New tools call only the public API. |
| Integrations | `docs/integrations.md`, `examples/`, `apps/web/tests/integration/examples.spec.ts` | Phase 8 recipes. |
| Open data format | `packages/schema/src/coverage.ts` (`COVERAGE`, `NOT_IN_V1`) | Each new table needs a decision there or CI fails. |
| Privacy | `lib/privacy.ts` (`exportCandidate`, `deleteCandidates`, `expiredCandidateIds`), `lib/privacy-rules.ts`, `apps/web/scripts/privacy-purge.mts` | New tables cascade, are exported, and get their own retention rule. |
| Demo mode | `lib/demo.ts` (`isDemoMode`) | Email, AI, and outward webhooks stay off. The portal and signing links work only against synthetic data. |
| Synthetic data | `packages/db/src/seed-synthetic.ts`, `pnpm db:seed` | Phase 10 adds synthetic hires and plans. |
| Job fields | `lib/job-fields.ts`: `EMPLOYMENT_TYPES` (`full_time`, `part_time`, `contract`, `internship`, `temporary`), `WORKPLACE_TYPES` (`onsite`, `hybrid`, `remote`); `lib/org-lists.ts`: `org_departments`, `org_locations` settings | Hire types and work arrangement reuse these value sets. |
| Applications | `applications.status` enum `application_status` (`active`, `hired`, `rejected`, `withdrawn`), unique `(candidate_id, job_id)` | A hire is one-to-one with an application. |

Not present today: any offer or signature table, any hire or onboarding table, a candidate-facing session, document upload by a candidate after apply, scheduled jobs for anything but webhooks, scheduling mail, retention, and backups.

### Naming collision

The repo already uses "onboarding" for the staff product tour and setup checklist: the `user_onboarding` table, `apps/web/src/lib/onboarding.ts`, `apps/web/src/app/(app)/onboarding-actions.ts`, and `components/product-tour.tsx`. To avoid import ambiguity and confusion:

- New code lives in `apps/web/src/lib/new-hire/` (not `lib/onboarding/`, which would sit next to `lib/onboarding.ts`).
- New app routes use `/hires` for staff and `/welcome/[token]` for the new-hire portal. Staff-facing copy says "new hire onboarding", never bare "onboarding".
- Table and permission names keep the `onboarding_` and `onboarding.` prefixes from the epic. They do not touch `user_onboarding`.
- Pure logic goes into a new `packages/onboarding` (`@pennyats/onboarding`), following `packages/integrity`: no imports from `@pennyats/db`, Next.js, or `@pennyats/ai`, enforced by a unit test. It holds due date math, plan generation from a template, the hire status machine, the offer and signature state machines, and document hashing.

## Data model

All proposed tables use the conventions already in `packages/db/src/schema.ts`: `uuid` primary keys with `defaultRandom()`, `timestamp(..., { withTimezone: true })`, `text` columns constrained by `CHECK (... in (...))` instead of Postgres enums (the schema has only four `pgEnum`s: `job_status`, `team_role`, `application_status`, `recommendation`, and the integrity tables set the newer precedent), `date(..., { mode: "string" })` for calendar dates, and `index`/`uniqueIndex` names of the form `<table>_<columns>_idx`. `application_status` is reused unchanged.

Foreign key rules follow the existing pattern: anything about a person cascades on candidate delete (via `applications`), user references use `onDelete: "set null"` so deleting a user keeps the record, and workspace configuration is not tied to a candidate.

### Summary

| Table | Purpose | Candidate data | RLS | Phase |
| --- | --- | --- | --- | --- |
| `hires` | The hire record | yes | yes | 1 |
| `onboarding_events` | Per-hire timeline | yes | yes | 1 |
| `offer_templates` | Offer letter templates | no | no (config) | 2 |
| `offers` | One offer to one candidate for one application | yes | yes | 2 |
| `offer_approvals` | Approval steps for an offer | yes | yes | 2 |
| `signature_requests` | One signer, one document, one link | yes | yes | 3 |
| `signature_events` | Append-only evidence trail | yes | yes | 3 |
| `onboarding_plan_templates` | Plan blueprints | no | no (config) | 4 |
| `onboarding_template_tasks` | Tasks inside a blueprint | no | no (config) | 4 |
| `onboarding_plans` | A hire's plan | yes | yes | 4 |
| `onboarding_tasks` | A hire's tasks | yes | yes | 4 |
| `hire_portal_links` | The new hire's portal link | yes | yes (system only) | 6 |
| `hire_portal_sessions` | Portal cookie sessions | yes | yes (system only) | 6 |
| `onboarding_documents` | Files and acknowledgements for a hire | yes | yes | 6 |
| `onboarding_feedback` | New hire feedback by milestone | yes | yes | 9 |
| `onboarding_goals` | 30/60/90 goals | yes | yes | 9 |

Totals: 16 tables, 13 permissions, 6 API scopes, 28 webhook events. The epic's sketch had 14 tables. This design adds `hire_portal_links` and `hire_portal_sessions` because the portal needs revocable links and a cookie session (see [Token design](#token-design)). It adds no table for timed emails: they reuse `emails` and `onboarding_tasks` (see `kind = 'send_email'` below).

Phase 1 ships `onboarding_events` along with `hires` because hire creation and cancellation must be recorded from day one. One migration-adding agent runs at a time, in the phase order above.

### `hires`

The hinge. One row per hired application.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `application_id` | uuid not null | FK `applications.id`, `onDelete: cascade`. Unique. |
| `candidate_id` | uuid not null | FK `candidates.id`, `onDelete: cascade`. Redundant with the application, kept so privacy tooling and `pennyats_can_see_candidate` do not need a join. |
| `job_id` | uuid not null | FK `jobs.id`, `onDelete: cascade`. Used by the RLS policy, as `applications.job_id` is. |
| `offer_id` | uuid | FK `offers.id`, `onDelete: set null`. Phase 1 creates the column without the constraint because `offers` does not exist yet; the Phase 2 migration adds the foreign key. |
| `status` | text not null default `pending` | `pending`, `preboarding`, `active`, `completed`, `cancelled`, `no_show`. |
| `hire_type` | text not null | `full_time`, `part_time`, `contract`, `internship`, `temporary`. Same keys as `EMPLOYMENT_TYPES`. The epic says "contractor" and "intern"; this design reuses the keys the job form already writes so a job's employment type can prefill the hire. |
| `full_name` | text not null | Snapshot from `candidates.full_name` at creation. Needed because task owners who cannot see the candidate record still need a name (see RLS). |
| `preferred_name` | text | Optional. |
| `contact_email` | text | Where portal and welcome emails go. Defaults to `candidates.email`; the recruiter can change it (many people use a personal address before Day 1). |
| `job_title` | text not null | Defaults to `jobs.title`. |
| `department` | text | Defaults to `jobs.department`. Free text, with the `org_departments` list as suggestions. |
| `location` | text | Defaults to `jobs.location`. |
| `work_arrangement` | text | `onsite`, `hybrid`, `remote`. Same keys as `WORKPLACE_TYPES`. |
| `time_zone` | text | IANA name, optional. Used to decide when "start date" begins for reminders. Null means the workspace default. |
| `start_date` | date | Null while the date is not agreed. Required before `preboarding`. |
| `manager_user_id` | uuid | FK `users.id`, `onDelete: set null`. Defaults to `jobs.hiring_manager_id`. May differ from the job's hiring manager. |
| `work_email` | text | Optional, set by the HRIS or IT handoff. |
| `external_ref` | text | Optional id in the HRIS, set through the API. |
| `started_at` | timestamptz | Set when Day 1 is confirmed. |
| `completed_at` | timestamptz | Set when status becomes `completed`. |
| `cancelled_at` | timestamptz | |
| `cancel_reason_code` | text | `offer_declined`, `offer_rescinded`, `withdrew`, `no_show`, `other`. Code only; goes in events. |
| `cancel_note` | text | Free text for staff. Never sent in events. |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at`, `updated_at` | timestamptz | |

Indexes: unique `hires_application_idx (application_id)`, `hires_status_start_idx (status, start_date)`, `hires_manager_idx (manager_user_id)`, `hires_job_idx (job_id)`. Checks: `hires_status_check`, `hires_hire_type_check`, `hires_work_arrangement_check`, `hires_preboarding_needs_start_check` (`status <> 'preboarding' or start_date is not null`).

Relationships: one application, one candidate, one job, optionally one offer, optionally one plan (`onboarding_plans.hire_id`), many events, tasks, documents, goals, feedback rows.

Status machine (enforced in `@pennyats/onboarding`, tested as a table of allowed transitions):

| From | To | Who or what |
| --- | --- | --- |
| (none) | `pending` | A person with `onboarding.manage_hires` creates the hire, or an admin-enabled rule does it when an application becomes `hired` (setting `onboarding_settings.autoCreateHire`, default off). |
| `pending` | `preboarding` | The plan is started (Phase 4). Requires `start_date`. |
| `pending` or `preboarding` | `active` | A person confirms Day 1, or an admin-enabled rule does it on the start date (`autoStartOnStartDate`, default off). |
| `active` | `completed` | The plan finishes (all required tasks done or skipped) and a person confirms, or an admin-enabled rule does it. |
| `pending`, `preboarding` | `cancelled` | A person cancels with a reason code. Revokes the portal link. |
| `preboarding`, `pending` | `no_show` | A person marks it after the start date passed. Revokes the portal link. |
| `cancelled`, `no_show` | `pending` | A person reopens it with `onboarding.manage_hires`; audited. |

Invariants:

- Moving the application out of `hired` is refused while its hire is not `cancelled` or `no_show`. The message tells the person to cancel the hire first. No automatic cancel.
- Creating a hire requires `applications.status = 'hired'`.
- Candidate retention does not remove a hired candidate: `expiredCandidateIds` skips anyone with an `active` or `hired` application. Hire detail has its own retention rule (see [Retention and deletion](#retention-and-deletion)).

### `onboarding_events`

Per-hire timeline, append-only, the counterpart of `activity` for hires. `activity` stays the candidate-profile timeline for pipeline events. The `audit_log` keeps configuration and access changes.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `hire_id` | uuid not null | FK `hires.id`, `onDelete: cascade`. |
| `task_id` | uuid | FK `onboarding_tasks.id`, `onDelete: set null`. Constraint added in Phase 4. |
| `type` | text not null | The event name without webhooks' prefix rules, for example `hire.created`, `onboarding.task.completed`. Same catalog as [Event catalog](#event-catalog). |
| `actor_type` | text not null | `user`, `new_hire`, `external`, `api_key`, `agent`, `system`. |
| `actor_user_id` | uuid | FK `users.id`, `onDelete: set null`. |
| `api_key_id` | uuid | FK `api_keys.id`, `onDelete: set null`. |
| `data` | jsonb not null default `{}` | Ids, enums, and dates only. Never names, emails, or note text. Same rule as `activity.data` and webhook payloads. |
| `created_at` | timestamptz | |

Index: `onboarding_events_hire_idx (hire_id, created_at)`. Check: `onboarding_events_actor_type_check`.

### `offer_templates`

Workspace configuration, like `email_templates`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `name` | text not null | |
| `hire_type` | text | Optional filter, same values as `hires.hire_type`. |
| `body_html` | text not null | Rich text sanitized with `sanitizeEmailHtml` before storing, merged with `mergeValues`. |
| `merge_fields` | text[] not null default `[]` | The merge fields the template uses, for validation. Any compensation field requires the editor to hold `jobs.view_compensation`. |
| `active` | boolean not null default true | |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at`, `updated_at` | timestamptz | |

Index: `offer_templates_active_idx (active, name)`.

### `offers`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `application_id` | uuid not null | FK `applications.id`, `onDelete: cascade`. |
| `job_id` | uuid not null | FK `jobs.id`, `onDelete: cascade`. For RLS. |
| `template_id` | uuid | FK `offer_templates.id`, `onDelete: set null`. |
| `version` | integer not null default 1 | A revised offer is a new row with a higher version and `supersedes_offer_id`; the old row becomes `superseded`. |
| `supersedes_offer_id` | uuid | FK `offers.id`, `onDelete: set null`. |
| `status` | text not null default `draft` | `draft`, `pending_approval`, `approved`, `sent`, `accepted`, `declined`, `expired`, `withdrawn`, `superseded`. |
| `job_title` | text not null | |
| `hire_type` | text not null | |
| `proposed_start_date` | date | |
| `comp_currency` | text | Same shape as `jobs.comp_currency`. |
| `comp_period` | text | `year` or `hour`, as `jobs.comp_period`. |
| `comp_amount` | integer | Whole units, as `jobs.comp_min`. |
| `bonus_note` | text | |
| `equity_note` | text | As `jobs.equity_note`. |
| `body_html` | text | The rendered, sanitized letter at the time it was sent. Null in `draft`; set at send and then frozen. |
| `body_sha256` | text | SHA-256 of the frozen letter, used by signatures. |
| `expires_at` | timestamptz | Offer expiry. |
| `sent_at`, `responded_at` | timestamptz | |
| `response_source` | text | `signature` or `manual`. Phase 2 allows a recruiter to record acceptance by hand when e-signature is not in use; Phase 3 sets `signature`. |
| `decline_note` | text | Free text, staff only. |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at`, `updated_at` | timestamptz | |

Indexes: `offers_application_idx (application_id, version)`, partial unique `offers_one_open_idx (application_id) where status in ('draft','pending_approval','approved','sent')` (one live offer per application; the scorecards table already uses partial unique indexes), `offers_status_idx (status, expires_at)`, `offers_job_idx (job_id)`. Checks: `offers_status_check`, `offers_hire_type_check`, `offers_comp_period_check`, `offers_response_source_check`.

Compensation columns live on `offers` the same way `jobs` keeps its pay fields: hidden by the application layer, not by the database (`docs/rls.md` says RLS works on rows, not columns). See the question in [Open questions](#open-questions) about a stricter split.

### `offer_approvals`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `offer_id` | uuid not null | FK `offers.id`, `onDelete: cascade`. |
| `step` | integer not null | Steps run in order; approvers inside a step are parallel. |
| `approver_user_id` | uuid | FK `users.id`, `onDelete: set null`. |
| `approver_role_id` | uuid | FK `roles.id`, `onDelete: set null`. Any active holder of the role who has `offers.approve` can decide. Exactly one of `approver_user_id` or `approver_role_id` is set. |
| `status` | text not null default `pending` | `pending`, `approved`, `rejected`, `skipped`. |
| `decided_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `decided_at` | timestamptz | |
| `comment` | text | |
| `created_at` | timestamptz | |

Indexes: `offer_approvals_offer_idx (offer_id, step)`, `offer_approvals_pending_idx (approver_user_id, status)`. Checks: exactly-one-approver, status values.

Rules: the person who created or last edited the offer cannot decide its approval. Any edit to compensation, start date, title, or hire type after approval resets every approval to `pending` and moves the offer back to `pending_approval`. Approval needs `offers.approve` on the offer's job. These rules live in `@pennyats/onboarding` and are unit tested.

### `signature_requests`

One row per signer per document.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `offer_id` | uuid | FK `offers.id`, `onDelete: cascade`. |
| `onboarding_document_id` | uuid | FK `onboarding_documents.id`, `onDelete: cascade`. Exactly one of `offer_id` or `onboarding_document_id` is set (check constraint). |
| `signer_role` | text not null | `candidate` or `company`. |
| `signer_name` | text not null | |
| `signer_email` | text | Null for a signed-in company signer. |
| `signer_user_id` | uuid | FK `users.id`, `onDelete: set null`. For company signers. |
| `signing_order` | integer not null default 1 | The candidate signs at 1, the company at 2. |
| `status` | text not null default `draft` | `draft`, `sent`, `viewed`, `consented`, `signed`, `declined`, `expired`, `voided`. |
| `token_hash` | text | SHA-256 of the link token. Null for company signers (they sign inside the app after re-authentication). |
| `expires_at` | timestamptz | |
| `document_sha256` | text not null | Hash of the exact document the signer sees. Set when the request is created. |
| `signed_name` | text | The typed name the signer entered. |
| `consent_text_version` | text | Version label of the electronic records disclosure the signer saw. |
| `consented_at`, `signed_at`, `declined_at`, `voided_at` | timestamptz | |
| `void_reason` | text | |
| `sealed_copy_key` | text | Storage key of the sealed final copy (a PDF with the evidence page). Same private storage as resumes. |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at` | timestamptz | |

Indexes: unique `signature_requests_token_idx (token_hash)` (nulls allowed multiple times), `signature_requests_offer_idx (offer_id, signing_order)`, `signature_requests_document_idx (onboarding_document_id)`, `signature_requests_status_idx (status, expires_at)`.

### `signature_events`

Append-only evidence trail for each request.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `signature_request_id` | uuid not null | FK `signature_requests.id`, `onDelete: cascade`. |
| `type` | text not null | `created`, `sent`, `reminder_sent`, `viewed`, `consent_given`, `consent_declined`, `signed`, `declined`, `expired`, `voided`, `copy_downloaded`. |
| `actor_type` | text not null | `user`, `signer`, `system`. |
| `actor_user_id` | uuid | FK `users.id`, `onDelete: set null`. |
| `ip_address` | text | Raw address, kept because it is evidence of attribution. This is a deliberate difference from `integrity_submission_events`, which stores only keyed hashes. Retained and deleted with the signed record. |
| `user_agent` | text | Truncated to 300 characters. |
| `document_sha256` | text | The hash the signer saw at this event. |
| `prev_hash` | text | `event_hash` of the previous event for this request. |
| `event_hash` | text not null | SHA-256 over `prev_hash` plus a canonical JSON of the other columns. Makes tampering detectable. It is not tamper-proof: someone with owner access to the database can rewrite the chain. The document says so. |
| `created_at` | timestamptz | |

Index: `signature_events_request_idx (signature_request_id, created_at)`. The application role gets no update or delete policy (see RLS), so the trail is append-only for the app.

### `onboarding_plan_templates`

Workspace configuration.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `name` | text not null | |
| `description` | text | |
| `match_hire_type`, `match_department`, `match_location`, `match_work_arrangement` | text | Optional selectors. A null selector matches anything. |
| `is_default` | boolean not null default false | At most one default (partial unique index). |
| `active` | boolean not null default true | |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at`, `updated_at` | timestamptz | |

Indexes: partial unique `onboarding_plan_templates_default_idx (is_default) where is_default`, `onboarding_plan_templates_active_idx (active, name)`.

Template choice at hire time: the matching function ranks active templates by the number of selectors that match and returns the best one as a suggestion. A person confirms or picks another. Ties return no suggestion. Nothing is chosen silently.

### `onboarding_template_tasks`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `template_id` | uuid not null | FK `onboarding_plan_templates.id`, `onDelete: cascade`. |
| `position` | integer not null | |
| `title` | text not null | |
| `description` | text | |
| `kind` | text not null default `todo` | `todo`, `upload` (the new hire uploads a file), `form` (short structured answers), `acknowledge` (read and confirm), `read_and_sign` (signature request), `meeting`, `send_email` (a message to the new hire), `external` (completed by an outside system or person). |
| `phase` | text not null | `preboarding`, `day_one`, `week_one`, `day_30`, `day_60`, `day_90`. Groups tasks in the portal and reports. |
| `owner_type` | text not null | See [Task owner model](#task-owner-model). |
| `owner_user_id` | uuid | FK `users.id`, `onDelete: set null`. |
| `owner_role_id` | uuid | FK `roles.id`, `onDelete: set null`. |
| `owner_email` | text | For `external_email`. |
| `due_offset_days` | integer not null default 0 | Days relative to `hires.start_date`. Negative is before. |
| `required` | boolean not null default true | |
| `body_html` | text | For `acknowledge` and `read_and_sign`: the document text, sanitized. |
| `email_template_id` | uuid | FK `email_templates.id`, `onDelete: set null`. For `send_email`. |
| `auto_run` | boolean not null default false | For `send_email` only: send when due without a person. Off by default; the task is a to-do with a one-click send otherwise. |
| `portal_visible` | boolean not null default false | Show read-only in the new hire's portal even when someone else owns it (for example "Your manager will set up your laptop"). |

Index: `onboarding_template_tasks_template_idx (template_id, position)`. Checks on `kind`, `phase`, `owner_type`, and "owner fields match owner_type".

### `onboarding_plans`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `hire_id` | uuid not null | FK `hires.id`, `onDelete: cascade`. Unique, one plan per hire. |
| `job_id` | uuid not null | FK `jobs.id`, `onDelete: cascade`. For RLS. |
| `template_id` | uuid | FK `onboarding_plan_templates.id`, `onDelete: set null`. |
| `status` | text not null default `draft` | `draft` (tasks exist, nothing is notified or visible to the new hire), `active`, `completed`, `cancelled`. |
| `started_at`, `completed_at` | timestamptz | |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at` | timestamptz | |

Index: unique `onboarding_plans_hire_idx (hire_id)`.

### `onboarding_tasks`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `plan_id` | uuid not null | FK `onboarding_plans.id`, `onDelete: cascade`. |
| `hire_id` | uuid not null | FK `hires.id`, `onDelete: cascade`. Denormalized for RLS and queries. |
| `job_id` | uuid not null | FK `jobs.id`, `onDelete: cascade`. |
| `template_task_id` | uuid | FK `onboarding_template_tasks.id`, `onDelete: set null`. Template edits never rewrite existing tasks, as interviews copy name and stage so plan edits do not rewrite history. |
| `position` | integer not null | |
| `title`, `description`, `kind`, `phase`, `required`, `body_html`, `email_template_id`, `auto_run`, `portal_visible` | | Copied from the template task. |
| `owner_type` | text not null | |
| `owner_user_id` | uuid | FK `users.id`, `onDelete: set null`. The resolved owner. |
| `owner_role_id` | uuid | FK `roles.id`, `onDelete: set null`. |
| `owner_email` | text | |
| `due_offset_days` | integer not null | |
| `due_date` | date | Computed from the start date. Null when the hire has no start date. |
| `due_overridden` | boolean not null default false | A person set `due_date` by hand; start date changes no longer recompute it. |
| `status` | text not null default `pending` | `pending`, `in_progress`, `blocked`, `completed`, `skipped`. |
| `completed_at` | timestamptz | |
| `completed_by_user_id` | uuid | FK `users.id`, `onDelete: set null`. |
| `completed_by_type` | text | `user`, `new_hire`, `external`, `api_key`, `agent`. |
| `skip_note` | text | |
| `link_token_hash` | text | For `external_email` owners: SHA-256 of a one-task link. |
| `link_expires_at` | timestamptz | |
| `last_reminded_at` | timestamptz | Phase 5 reminders use it to avoid repeats. |
| `created_at`, `updated_at` | timestamptz | |

Indexes: `onboarding_tasks_plan_idx (plan_id, position)`, `onboarding_tasks_owner_idx (owner_user_id, status, due_date)`, `onboarding_tasks_due_idx (status, due_date)`, `onboarding_tasks_hire_idx (hire_id)`, unique `onboarding_tasks_link_idx (link_token_hash)`.

#### Task owner model

`owner_type` has seven values:

| `owner_type` | Resolves to | Notes |
| --- | --- | --- |
| `new_hire` | The hire, through the portal | No account. Completes through a portal session. |
| `manager` | `hires.manager_user_id` | Re-resolved if the manager changes. |
| `recruiter` | `jobs.recruiter_id` | The epic's "recruiter". |
| `coordinator` | The job's `job_team` member with `team_role = 'coordinator'` | If there are zero or several, the task is unresolved and shows on a "Needs an owner" list. |
| `user` | A named user (`owner_user_id`) | |
| `role` | Any active user whose role is `owner_role_id` | The first person to open it claims it (sets `owner_user_id`). Custom roles work because resolution goes through `lib/roles.ts`. |
| `external_email` | A person with no account (HR, IT, a vendor) | Gets a one-task link (see tokens). They can mark that single task done and nothing else. |

Due dates are `start_date + due_offset_days` in calendar days. Changing `start_date` recomputes every task with `due_overridden = false` and queues `hire.updated` and one `onboarding.task.updated` per changed task. Business-day offsets are an open question.

### `hire_portal_links` and `hire_portal_sessions`

See [Token design](#token-design) for behavior.

`hire_portal_links`: `hire_id` (pk, FK `hires.id`, cascade), `token_hash` (text not null, unique), `expires_at`, `revoked_at`, `created_by`, `created_at`, `last_opened_at`, `open_count`. This copies `interview_booking_links` (one row per subject, regenerated by replacing the row).

`hire_portal_sessions`: `id` (text pk, SHA-256 of the cookie token, as `sessions.id`), `hire_id` (FK, cascade), `created_at`, `expires_at`, `last_seen_at`. Index `hire_portal_sessions_hire_idx (hire_id)`. Expired rows are removed by `pnpm privacy:purge` (Phase 6 adds that step).

### `onboarding_documents`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `hire_id` | uuid not null | FK `hires.id`, cascade. |
| `job_id` | uuid not null | FK `jobs.id`, cascade. |
| `task_id` | uuid | FK `onboarding_tasks.id`, `onDelete: set null`. |
| `category` | text not null | `company_document`, `signed_document`, `photo`, `other`. There is deliberately no category for identity or tax documents. |
| `name` | text not null | Display name, reduced like resume names on download. |
| `storage_key` | text not null | Sealed object key, same storage as resumes. |
| `content_type` | text not null | |
| `size_bytes` | integer not null | |
| `sha256` | text not null | |
| `scan_status` | text | `clean`, `quarantined`, `failed`, `skipped`, same check as `candidates.resume_scan_status`. |
| `uploaded_by_type` | text not null | `new_hire` or `user`. |
| `uploaded_by_user_id` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at` | timestamptz | |

Indexes: `onboarding_documents_hire_idx (hire_id, created_at)`, `onboarding_documents_key_idx (storage_key)`. Uploads go through the validate, content check, scan, store path in `lib/resume-upload.ts`, generalized to take an allowlist per use. Files are served only as downloads with `no-sniff`, as resumes are.

### `onboarding_feedback`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `hire_id` | uuid not null | FK `hires.id`, cascade. |
| `job_id` | uuid not null | FK `jobs.id`, cascade. |
| `milestone` | text not null | `day_1`, `week_1`, `day_30`, `day_60`, `day_90`. |
| `requested_at` | timestamptz | |
| `submitted_at` | timestamptz | Null until the new hire answers. |
| `responses` | jsonb not null default `{}` | Question key to `{ rating?: 1-4, text?: string }`. Ratings use the same 1 to 4 scale as scorecards. |
| `created_at` | timestamptz | |

Index: unique `onboarding_feedback_hire_milestone_idx (hire_id, milestone)`. Free text is personal data and is read only by holders of `onboarding.view_feedback`; reports show aggregates.

### `onboarding_goals`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid pk | |
| `hire_id` | uuid not null | FK `hires.id`, cascade. |
| `job_id` | uuid not null | FK `jobs.id`, cascade. |
| `milestone` | text not null | `day_30`, `day_60`, `day_90`. |
| `title` | text not null | |
| `description` | text | |
| `status` | text not null default `not_started` | `not_started`, `in_progress`, `achieved`, `missed`, `dropped`. |
| `due_date` | date | |
| `review_note` | text | |
| `position` | integer not null default 0 | |
| `created_by` | uuid | FK `users.id`, `onDelete: set null`. |
| `created_at`, `updated_at` | timestamptz | |

Index: `onboarding_goals_hire_idx (hire_id, milestone, position)`.

### Other storage

- `settings` key `onboarding_settings` (existing `settings` table, saved through `saveAuditedSetting`): `autoCreateHire`, `autoStartOnStartDate`, `portalLinkDays`, `signingLinkDays`, `reminderLeadDays`, `retentionMonths`, `consentText` and its version label. All defaults are "off" or conservative.
- `emails` (existing): the welcome and reminder messages are rows here, with `candidate_id` set to the hire's candidate and `trigger_key` set to `task:<task id>` so each one is sent once. Bodies that contain a link store the link masked, as `lib/email-verification.ts` already does ("[confirmation link removed from the record]").
- `activity` (existing): `offer_sent`, `offer_signed`, `hire_created` rows on the application timeline.

## Permissions

13 new permissions, in two new groups in `PERMISSION_GROUPS`. Names follow the existing `area.action` shape.

| Permission | Meaning |
| --- | --- |
| `offers.view` | See offers and their approval and signature status on jobs the user can see. Without `jobs.view_compensation` the pay fields and the rendered letter are hidden. |
| `offers.edit` | Create and edit draft offers; change non-pay fields. Editing pay also needs `jobs.edit_compensation`. |
| `offers.approve` | Decide an approval step on an offer, when named as the approver. Cannot decide an offer one created or last edited. |
| `offers.send` | Send an approved offer for signature, record a manual response, withdraw an offer, void a signature request. |
| `offers.countersign` | Sign for the company after the candidate. Requires a recent re-authentication (`currentSessionReauthenticatedAt` in `lib/auth.ts`). |
| `offers.manage_templates` | Create and edit offer templates and the electronic records disclosure text. |
| `onboarding.view` | See hires and plans on jobs the user can see, or where they are the hire's manager. |
| `onboarding.manage_hires` | Create, edit, cancel, and reopen hires; set start date; confirm Day 1; start a plan; create and revoke portal links. |
| `onboarding.manage_templates` | Create and edit plan templates and their tasks. |
| `onboarding.manage_tasks` | Edit a plan's tasks, reassign owners, complete or skip tasks owned by others. |
| `onboarding.complete_own_tasks` | See and complete tasks assigned to you (and role-owned tasks you can claim), with only the hire fields needed to do them. |
| `onboarding.view_feedback` | Read new hire feedback text and goal reviews. |
| `onboarding.view_reports` | See onboarding analytics (counts, completion rates, time to complete), aggregates only. |

Job scoping:

- Add to `JOB_SCOPED_PERMISSIONS`: `offers.view`, `offers.edit`, `offers.approve`, `offers.send`, `onboarding.view`, `onboarding.manage_hires`, `onboarding.manage_tasks`.
- Add to `TEAM_ROLE_PRESETS` (grants on that one job): `hiring_manager`: `offers.view`, `offers.approve`, `onboarding.view`. `recruiter`: `offers.view`, `offers.edit`, `offers.send`, `onboarding.view`, `onboarding.manage_hires`, `onboarding.manage_tasks`. `coordinator`: `offers.view`, `onboarding.view`, `onboarding.manage_tasks`. `interviewer` and `viewer`: none.
- `offers.countersign`, both `manage_templates`, `view_feedback`, `view_reports`, and `complete_own_tasks` are role-level only.
- A hire's `manager_user_id` gets `onboarding.view` on that hire even when not on the job's team (the RLS policy checks it).

`complete_own_tasks` goes into the `MEMBER` list (everyone signed in), so every preset has it. A task assigned to an Interviewer or Executive therefore works, and what they see is limited to the task and the hire's name, title, start date, and manager. They do not see the offer, pay, other tasks, documents, or feedback.

API scope mapping (new entries in `SCOPES` and `SCOPE_PERMISSIONS`; every route still declares its own permission, as `apiHandler` requires):

| Scope | Permission it maps to |
| --- | --- |
| `offers:read` | `offers.view` |
| `offers:write` | `offers.edit` |
| `hires:read` | `onboarding.view` |
| `hires:write` | `onboarding.manage_hires` |
| `onboarding:read` | `onboarding.view` |
| `onboarding:write` | `onboarding.manage_tasks` |

`offers:read` is left out of `READ_SCOPES` so it is not ticked by default on the new-key form, the same call made for `integrity:read`, because offers carry pay. `hires:read` and `onboarding:read` are ticked by default only if the maintainer agrees (open question).

### Role by permission matrix

All eight presets as they exist in `ROLE_PRESETS` today: Admin, Head of Talent, Talent Acquisition Manager, Recruiter, Recruiting Coordinator, Hiring Manager, Interviewer, Executive. Y means the preset grants it directly. "Job" means it is granted only through a hiring team role or the hire's manager link on that job (not by the preset). "-" means no.

| Permission | Admin | Head of Talent | TA Manager | Recruiter | Coordinator | Hiring Manager | Interviewer | Executive |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `offers.view` | Y | Y | Y | Y | Y | Job | - | - |
| `offers.edit` | Y | Y | Y | Y | - | - | - | - |
| `offers.approve` | Y | Y | Y | - | - | Job | - | - |
| `offers.send` | Y | Y | Y | Y | - | - | - | - |
| `offers.countersign` | Y | Y | - | - | - | - | - | - |
| `offers.manage_templates` | Y | Y | Y | - | - | - | - | - |
| `onboarding.view` | Y | Y | Y | Y | Y | Job | - | - |
| `onboarding.manage_hires` | Y | Y | Y | Y | - | - | - | - |
| `onboarding.manage_templates` | Y | Y | Y | Y | Y | - | - | - |
| `onboarding.manage_tasks` | Y | Y | Y | Y | Y | - | - | - |
| `onboarding.complete_own_tasks` | Y | Y | Y | Y | Y | Y | Y | Y |
| `onboarding.view_feedback` | Y | Y | Y | - | - | - | - | - |
| `onboarding.view_reports` | Y | Y | Y | - | - | - | - | Y |

How presets get them: `ta_manager` and `recruiter` are built from the shared `HIRING` list plus `pick(...)`, and `HIRING` also feeds the integrity reviewer lists, so the new permissions are not added to `HIRING`. Phase 1 and later phases add small named lists next to `INTEGRITY_REVIEWER` in `permissions.ts` (for example one for offer drafting and sending, one for offer approval and templates, one for plan management) and `pick` them into the presets in the matrix above. `MEMBER` gets `onboarding.complete_own_tasks`. Admin and Head of Talent pick them up automatically.

Notes on the choices:

- Admin gets everything because `ROLE_PRESETS.admin.permissions` is `PERMISSIONS`. Head of Talent gets everything except `INSTANCE_ADMIN`, so it gets all 13.
- The Recruiter is Y for `offers.view` and `offers.edit` at role level, matching the preset's role-level `jobs.view_all` and `jobs.edit_compensation`. Recruiters do not approve offers, so the person who drafts is not the person who approves.
- The Coordinator preset has no `jobs.view_compensation`, so `offers.view` shows status, dates, and signature progress but never pay or the letter text. Coordinators have `onboarding.manage_tasks` because plan logistics are their usual work, and `onboarding.manage_templates` because the preset already has `templates.manage`.
- The Hiring Manager has no role-level offers or onboarding rights. On their own jobs the team role grants `offers.view`, `offers.approve`, and `onboarding.view`. They already hold `jobs.view_compensation` on those jobs, so they see pay. They cannot edit pay, matching `jobs.edit_compensation`.
- The Interviewer has only `onboarding.complete_own_tasks`.
- The Executive has no individual candidate or hire records (`candidates.view` is not granted), only `onboarding.view_reports` for aggregates and `complete_own_tasks` for tasks assigned to them.
- `offers.countersign` is Admin and Head of Talent because a company signature binds the employer. A workspace can grant it to a custom role (#99).
- Custom roles can be given any of these in Settings > Roles. The "cannot grant what you lack" rule in `canAssignRole` and the last-admin protection apply unchanged.

The matrix test (`permissions-matrix.test.ts`) gets 13 hand-written rows in the same column order. Phase 1 adds the `onboarding.view`, `onboarding.manage_hires`, and `onboarding.complete_own_tasks` rows together with those permissions; later phases add theirs the same way. Nothing is added to the matrix test before its permission exists.

### Compensation rules

- Offer pay fields (`comp_*`, `bonus_note`, `equity_note`) and the rendered letter are visible only to someone who holds `jobs.view_compensation` on the offer's job (`can(user, "jobs.view_compensation", { jobId })`).
- Changing them needs `jobs.edit_compensation` on that job and `offers.edit`.
- The API serializer, the MCP tools (through `redactValue`), CSV exports, webhook payloads, `emails` rows, `activity` data, and `audit_log` data never include pay values. Events say `comp_changed: true`, not the number.
- A merge field that reads pay in an offer template is refused when the template's editor cannot view compensation.
- The candidate sees their own pay in their offer, because it is their offer. That is the one place pay leaves the staff permission model, and it is reached only through the signing link.

## Row-level security

Every table that holds candidate or hire data gets RLS in the migration that creates it, plus a case in `apps/web/tests/integration/rls.spec.ts`, exactly as `docs/rls.md` and CLAUDE.md require. New policy helpers are `SECURITY DEFINER` with `search_path = public`, like the existing ones.

New helper functions (created in Phase 1, extended later):

- `pennyats_hire_job(h uuid)`: returns `hires.job_id`. Copies `pennyats_application_job` (0026).
- `pennyats_can_see_hire(h uuid)`: `pennyats_is_system()` or `pennyats_can_see_job(pennyats_hire_job(h))` or the hire's `manager_user_id = pennyats_actor()` or the actor owns a task on that hire. Copies `pennyats_can_see_application` (0026) and adds the manager and task-owner paths.
- `pennyats_can_read_offers(job uuid)`: `pennyats_is_system()` or (`pennyats_can_see_job(job)` and (`pennyats_flag('offers_view')` or `pennyats_team_role(job)` in (`hiring_manager`, `recruiter`, `coordinator`))). Copies the shape of `pennyats_can_read_phone_screens` (0026).
- New flags in `actorFlags` (`lib/db-context.ts`): `offers_view`, `offers_edit`, `onboarding_view`, `onboarding_manage`, `onboarding_feedback`, each set from the matching `can(user, ...)`.

Per table:

| Table | Policy approach | Copies |
| --- | --- | --- |
| `hires` | Select: `pennyats_can_see_hire(id)`. Insert and update: job visible and `onboarding_manage` flag or a recruiter team role. Delete: system only (deleting happens through candidate delete cascade or retention). | `applications_job` for the job path (0026); `phone_screen` flag-and-team-role pattern for writes |
| `onboarding_events` | Select: `pennyats_can_see_hire(hire_id)`. Insert: system only, written by server code after a permission check. No update or delete policy, so the app role cannot change history. | `integrity_check_runs_system` and `_view` (0031) |
| `offers` | Select: `pennyats_can_read_offers(job_id)`. Write: job visible and (`offers_edit` flag or recruiter team role). | `pennyats_can_read_phone_screens` (0026) |
| `offer_approvals` | Select: through the offer (`pennyats_can_read_offers(pennyats_offer_job(offer_id))`) or `approver_user_id = pennyats_actor()`. Update: the named approver or system. | `integrity_reviews_view` and `_insert` (0031, a reviewer writes under their own name) |
| `signature_requests` | Select: through the offer or the hire. Insert and update: system only. | `integrity_findings_system` and `_view` (0031) |
| `signature_events` | Select: same as requests. Insert: system only. No update or delete policy. | `integrity_check_runs_system` and `_view` (0031) |
| `onboarding_plans` | Select and write: `pennyats_can_see_hire(hire_id)` plus `onboarding_manage` for writes. | `applications_job` (0026) |
| `onboarding_tasks` | Select: `pennyats_can_see_hire(hire_id)` or `owner_user_id = pennyats_actor()`. Update: managers, or the owner for completing their own task. | `applications_job` (0026), plus the "your own, or all with a flag" shape of `pennyats_can_see_scorecard` |
| `onboarding_documents` | Select: `pennyats_can_see_hire(hire_id)` and `onboarding_view`. Insert: system (portal uploads) or `onboarding_manage`. | `application_notes` visibility (0026) |
| `onboarding_feedback`, `onboarding_goals` | Feedback select: `onboarding_feedback` flag only (a task owner or manager without it sees nothing). Goals select: `pennyats_can_see_hire(hire_id)`. Writes: system for feedback (portal), managers for goals. | `pennyats_can_read_phone_screens` for the flag-gated read (0026) |
| `hire_portal_links`, `hire_portal_sessions` | System only. Staff create and revoke links through a server action that checks `onboarding.manage_hires` first, then runs `asSystem`. | `candidate_email_verifications`-style link rows and the "code that writes on others' behalf after its own permission check uses `asSystem`" rule in `docs/rls.md` |
| `offer_templates`, `onboarding_plan_templates`, `onboarding_template_tasks` | No RLS. Workspace configuration gated by `offers.manage_templates` and `onboarding.manage_templates` in code. | `email_templates`, `interview_templates` (not in the 0026 policy list) |

Public access (the new-hire portal, signing links, external task links) has no acting user. Like the careers page and booking links today, those paths run with the `system` flag after the token is verified, which means RLS does not protect them. Their isolation is application code plus tests. To keep that small:

- All portal and signing reads and writes go through one module, `apps/web/src/lib/new-hire/portal.ts`, whose functions take a `hireId` that comes only from a verified session or token, never from a request parameter.
- An integration test opens a portal session for hire A and attempts to read and write hire B's tasks, documents, goals, and feedback, expecting no data, and does the same for a signing token for another offer.

The `onboarding_tasks.owner_user_id` read path shows a task owner the row, so the serializer for that path returns only the minimal hire fields (name, title, start date, manager). RLS cannot hide columns; this is the same limitation `docs/rls.md` states for pay, and a test covers the serializer.

## Event catalog

Events go through the existing webhook pipeline: `queueWebhookEvent(tx, ...)` inside the transaction that makes the change, `deliverDueWebhooks()` after commit, names added to `WEBHOOK_EVENT_NAMES` and `WEBHOOK_EVENT_DESCRIPTIONS` in `lib/webhook-events.ts`. The envelope is the existing one:

```json
{ "id": "…", "type": "hire.created", "created_at": "2026-12-05T18:04:11.201Z", "data": { } }
```

Rules carried over from `docs/api.md`: payloads hold ids, enums, dates, and short organization labels only. They never carry names, email addresses, phone numbers, pay, note text, file names, or free text. A receiver that needs more fetches it through the API with its own scoped key. The same events are written to `onboarding_events` (hires and onboarding) or to `activity` (offers), so the timeline and the webhooks agree.

28 events, grouped by the phase that adds them. Fields marked `?` can be null.

### Hire (Phase 1)

| Event | `data` |
| --- | --- |
| `hire.created` | `hire_id`, `application_id`, `candidate_id`, `job_id`, `status`, `hire_type`, `start_date?`, `manager_user_id?`, `department?`, `work_arrangement?` |
| `hire.updated` | `hire_id`, `changed` (array of field names), `start_date?`, `previous_start_date?` (only when the date changed), `manager_user_id?` |
| `hire.started` | `hire_id`, `application_id`, `job_id`, `start_date?`, `started_at`, `via` (`user`, `rule`, `api`) |
| `hire.completed` | `hire_id`, `application_id`, `job_id`, `completed_at` |
| `hire.no_show` | `hire_id`, `application_id`, `job_id`, `start_date?` |
| `hire.cancelled` | `hire_id`, `application_id`, `candidate_id`, `job_id`, `reason_code` |

### Offers (Phases 2 and 3)

All offer events carry `offer_id`, `application_id`, `candidate_id`, `job_id`, `version`, and `status`. Pay is never included. Extras:

| Event | Extra `data` |
| --- | --- |
| `offer.created` | `template_id?`, `hire_type` |
| `offer.approval_requested` | `steps` (count) |
| `offer.approved` | none |
| `offer.approval_rejected` | `step` |
| `offer.sent` | `expires_at?`, `signature_request_id?` |
| `offer.viewed` | `signature_request_id` |
| `offer.signed` | `signature_request_id`, `signed_at`, `signer_role` (`candidate`) |
| `offer.countersigned` | `signature_request_id`, `signed_at`, `signer_role` (`company`) |
| `offer.declined` | `declined_at`, `via` (`signature`, `manual`) |
| `offer.expired` | `expired_at` |
| `offer.withdrawn` | `withdrawn_at` |

### Plans and tasks (Phase 4, with Phase 5 for `overdue`)

| Event | `data` |
| --- | --- |
| `onboarding.plan.created` | `plan_id`, `hire_id`, `job_id`, `template_id?`, `task_count` |
| `onboarding.plan.started` | `plan_id`, `hire_id`, `job_id` |
| `onboarding.plan.completed` | `plan_id`, `hire_id`, `job_id`, `tasks_total`, `tasks_completed`, `tasks_skipped` |
| `onboarding.task.created` | `task_id`, `plan_id`, `hire_id`, `job_id`, `kind`, `phase`, `owner_type`, `owner_user_id?`, `due_date?`, `required` |
| `onboarding.task.updated` | `task_id`, `hire_id`, `changed` (field names), `owner_type?`, `owner_user_id?`, `due_date?`, `status?` |
| `onboarding.task.completed` | `task_id`, `plan_id`, `hire_id`, `job_id`, `kind`, `completed_by_type`, `completed_by_user_id?`, `completed_at` |
| `onboarding.task.overdue` | `task_id`, `hire_id`, `job_id`, `owner_type`, `owner_user_id?`, `due_date`. Queued once per task by a scheduled script (`pnpm onboarding:tick`, a new script with the same pattern as `pnpm webhooks:deliver`). |

### Portal, documents, feedback, goals (Phases 6 and 9)

| Event | `data` |
| --- | --- |
| `onboarding.document.uploaded` | `document_id`, `hire_id`, `task_id?`, `category`, `uploaded_by_type` |
| `onboarding.document.signed` | `document_id`, `signature_request_id`, `hire_id`, `signed_at` |
| `onboarding.feedback.submitted` | `feedback_id`, `hire_id`, `milestone` |
| `onboarding.goal.updated` | `goal_id`, `hire_id`, `milestone`, `status` |

### Not events

- A portal link being opened does not fire an event; it updates `hire_portal_links.last_opened_at` and writes `onboarding_events` only.
- Link and token values never appear in any event.
- Events are not sent in demo mode (`isDemoMode()` already switches off webhooks).

## API and MCP surface

Each route is declared once in `lib/api/routes.ts` with zod schemas, built with `apiHandler`, and listed in `docs/api/openapi.json` through `pnpm api:spec`. Keys act as a user, so every route runs the same `lib/new-hire/*` functions the UI uses and the same visibility rules. Every API test goes in `tests/integration/api.spec.ts` with an allowed and a denied call. Nothing is written inside a route or action file.

| Phase | Endpoints (sketch) | Scope |
| --- | --- | --- |
| 1 | `GET /hires`, `GET /hires/{id}`, `POST /hires` (from an application), `PATCH /hires/{id}`, `POST /hires/{id}/start`, `POST /hires/{id}/cancel`, `GET /hires/{id}/events` | `hires:read`, `hires:write` |
| 2 | `GET /offers`, `GET /offers/{id}`, `POST /offers`, `PATCH /offers/{id}`, `POST /offers/{id}/approvals/{approval_id}/decision`, `POST /offers/{id}/send`, `POST /offers/{id}/withdraw` | `offers:read`, `offers:write` |
| 3 | `GET /offers/{id}/signatures`, `POST /offers/{id}/signatures/{id}/void`, `GET /offers/{id}/signed-copy` | `offers:read`, `offers:write` |
| 4 | `GET /onboarding/templates`, `POST /hires/{id}/plan`, `GET /hires/{id}/tasks`, `PATCH /onboarding/tasks/{id}`, `POST /onboarding/tasks/{id}/complete` | `onboarding:read`, `onboarding:write` |
| 6 | `POST /hires/{id}/portal-link`, `DELETE /hires/{id}/portal-link`, `GET /hires/{id}/documents` | `hires:write`, `hires:read` |
| 9 | `GET /hires/{id}/goals`, `GET /hires/{id}/feedback`, `GET /reports/onboarding` | `onboarding:read`, `reports:read` |

Routes that email or sign are never a side effect of a read. The signing and portal flows themselves have no API route: a signer or new hire uses the link, never a key.

MCP tools (added to `packages/mcp/src/tools.ts`, calling only the public API, results through `redactValue`):

| Kind | Tools |
| --- | --- |
| `read` | `list_hires`, `get_hire`, `list_onboarding_tasks`, `get_offer` |
| `write` (hidden in read-only mode, the default) | `create_hire`, `update_hire`, `complete_onboarding_task`, `create_offer_draft`, `request_offer_approval` |
| `destructive` (needs `confirm: true` and a `preview`) | `send_offer`, `withdraw_offer`, `cancel_hire`, `start_hire` (it can trigger notifications) |

Requests that carry `X-PennyATS-Agent` are logged as agent activity in `audit_log`, as today.

## Token design

Existing precedent: booking and availability links store `token_hash` (SHA-256 hex of a 32-byte random token, `bookingToken` and `bookingTokenHash` in `lib/booking.ts`), have `expires_at` and `revoked_at`, and are validated against a 43-character base64url pattern before any lookup. The new links keep that and add a cookie session for the portal.

### New-hire portal link

- Token: `randomBytes(32).toString("base64url")`, shown once, stored only as SHA-256 hex in `hire_portal_links.token_hash`. Shape-checked with `^[A-Za-z0-9_-]{43}$` before any query.
- One link per hire. Regenerating replaces the row, which invalidates the old link.
- Lifetime: set by `onboarding_settings.portalLinkDays` (default: until the start date plus 14 days, never more than 90 days), fixed at creation. Expiry and revocation are checked on every use.
- A staff member with `onboarding.manage_hires` creates or revokes it. Creating it does not send it. Sending is a separate human action (or a plan task with `auto_run` that an admin enabled).
- The link is revoked when the hire becomes `cancelled` or `no_show`. This is a protective default, not a consequence for the person.
- Exchange: `GET /welcome/{token}` renders a plain page with no hire data and a button. The button `POST`s the token, the server verifies it, creates a `hire_portal_sessions` row, sets a cookie, and redirects to `/welcome` with no token in the URL. A mail scanner that fetches the link therefore gets nothing and cannot start a session.
- Session cookie: random 32-byte value, stored as its SHA-256 hash (as `sessions.id`), `HttpOnly`, `SameSite=Lax`, `Secure` when the app is served over https (`secureCookie` in `lib/auth.ts`), `Path=/welcome`, 8 hours absolute and 2 hours idle. Not shared with staff sessions; a staff cookie gives no portal access and the reverse.
- Pages send `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`.
- Rate limiting: `createRateLimiter` from `lib/rate-limit.ts` on token exchange, per IP. It is in memory and per process (a known gap in CLAUDE.md), so the 256-bit token entropy is the real protection, not the limiter.
- Scope: a portal session reads and writes only that hire's `new_hire`-owned tasks, `portal_visible` read-only tasks, documents it uploaded or that were released to it, its own goals and feedback, and the manager's name and work email. It never sees the offer's pay, other staff data, or other hires.
- Emails that contain the link store a masked body in `emails` and are not retried from a stored copy of the link.

### Signing links

- A separate token per signature request, same generation and hashing, stored in `signature_requests.token_hash`. Never the same token as the portal link, so a portal link cannot sign and a signing link cannot open the portal.
- Lifetime: `onboarding_settings.signingLinkDays` (default 14, maximum 30). Expires when the offer expires, is withdrawn, or the request is voided.
- The link opens a view of the exact frozen document (`document_sha256` is shown and checked). Viewing, consent, and signing are separate steps, each recorded in `signature_events`.
- Single signer per link. Signing after consent requires an explicit action and a typed name. After `signed`, the link only allows downloading the sealed copy until it expires.
- Optional step-up (off by default): a six-digit code emailed to `signer_email` before the document is shown. Whether to make it the default is an open question.
- Company signers have no token. They sign in the app with `offers.countersign` and a recent re-authentication.
- If the signer's email address on the record changes after sending, the open request is voided and must be resent.

### External task links

- For `external_email` owners: a per-task token, same generation, stored as `onboarding_tasks.link_token_hash` with `link_expires_at` (default: due date plus 14 days). The link can mark that single task done (and optionally add a short note). It exposes the task title, the hire's first name and start date, and nothing else. It does not create a session.

## Security and privacy

### What is stored and what is not

Stored: the hire record (name, contact email, title, department, location, work arrangement, start date, manager), the offer (title, hire type, pay, start date, letter text), signature evidence (typed name, timestamps, IP address, user agent, document hash), plan and task state, files the employer chooses to collect, feedback, and goals.

Deliberately not stored, and not collected through any form, field, upload category, API route, or MCP tool in this suite:

- Social Security numbers and other tax identifiers.
- Bank account and routing numbers, payment cards.
- Government ID numbers and images (passport, driver's license, national ID).
- I-9 and equivalent work authorization documents and their images, and immigration status. If an employer wants PennyATS to track that "Form I-9 section 1 is complete", that is a task a person ticks (`kind = 'external'`, completed by the HRIS or a person), with no document attached.
- Tax withholding forms, benefits elections, medical, disability, and accommodation details, dependents, emergency contacts' medical details.
- Demographic data of any kind. The EEO table on the application side stays separate and system-only; no onboarding table joins it, and the open data export keeps excluding it.
- Background check reports and results (out of scope; a later provider-neutral issue gated on legal research, like #220).

How this is enforced:

1. The schema has no such columns, and `onboarding_documents.category` has no value for them.
2. The upload UI says in plain words what not to upload. The category list is the allowlist.
3. A review checklist item, added to `.github/PULL_REQUEST_TEMPLATE.md` by the Phase 1 PR, for any change touching this suite: "adds no field or upload that holds a government ID, tax, banking, or immigration document". Phase 10 documents this in `docs/compliance.md`.
4. A unit test over the schema file fails if a column name in the new tables matches a denylist (`ssn`, `tax_id`, `routing`, `account_number`, `passport`, `license_number`, `i9`, `national_id`). This is a tripwire for honest mistakes, not a guarantee, and the document says so.
5. Free text fields (task notes, feedback, goal notes) can contain anything a person types. The UI warns. Nothing in the suite can promise that free text is free of sensitive data.

### Encryption and storage

- Uploaded files and sealed signed copies are written through `lib/storage.ts` with `lib/file-encryption.ts`, on local disk or an S3-compatible private bucket. The bucket must stay private (`docs/secure-uploads.md`).
- Link tokens, session cookies, and portal sessions are hashed, never recoverable.
- Contact email, names, task text, and goals are plaintext in Postgres so search and reports work, the same classification `docs/encryption.md` gives to candidate contact details. Host disk encryption and TLS remain the operator's job.
- No new secret is added. Webhook secrets and the AI key follow existing rules.

### Retention and deletion

- Candidate delete (`deleteCandidates` in `lib/privacy.ts`) cascades through `applications` to `hires` and everything under them, because every new table carries a cascading foreign key. The function today deletes only `candidates.resume_key` objects after the transaction. Phase 1 must extend it to collect and remove `onboarding_documents.storage_key` and `signature_requests.sealed_copy_key` objects too.
- `exportCandidate` includes the hire, offers (pay only if the exporter may see it, otherwise the export notes that it is withheld), signature requests and events for that person's own signatures, plan, tasks about them, documents (metadata, with the file under the same rules as resumes), feedback, and goals.
- Retention: `expiredCandidateIds` never purges a candidate with an `active` or `hired` application, so hires survive the current retention setting. The proposal adds `onboarding_settings.retentionMonths` (default null, never): hires in `completed`, `cancelled`, or `no_show` older than that have their plan, tasks, documents (and objects), feedback, goals, and portal rows deleted by `pnpm privacy:purge`. The `hires` row and signed offers stay until the candidate is deleted, because they are the record of the hire. Whether signed offers should have their own retention is an open question.
- Legal hold: deleting a candidate also deletes their signed offer. An employer that must keep signed employment documents for a legal period needs to export them before deleting. The doc and the delete confirmation say so. A hold flag is an open question.
- `audit_log` never receives a deleted person's details. Hire and offer ids and enums only, as for candidates today.
- Portal sessions and expired links are purged on a schedule; revoked links are kept until the hire is deleted so the log shows when access ended.

### EEO separation

Voluntary EEO answers stay in `candidate_eeo_responses` (system-only RLS, encrypted fields). Onboarding never reads or copies them. Analytics (Phase 9) reports only on onboarding process data and never splits by any demographic field, because none is collected here.

### Other controls

- Offers, hires, and tasks inherit confidential job visibility. A confidential job's hire does not appear in anyone's lists unless the person is on the job's team or has `jobs.view_confidential`.
- Audit entries (`audit_log`) for: offer template changes, sending an offer, withdrawing, voiding a signature, countersigning, creating and revoking a portal link, changing a hire's manager or start date after preboarding began, cancelling and reopening a hire, changing `onboarding_settings`, and any change made by an API key or agent.
- Demo mode: no email, no webhooks, no AI; portal and signing links are created but cannot be emailed; seeded data is synthetic. `pnpm demo:reset` guards already refuse real databases and stay as they are.
- Threat model: Phase 10 adds the portal, signing links, and external task links to `docs/threat-model.md` as new anonymous-visitor surfaces, with the tests that check each.

## E-signature legal posture

This section says what the software is built to support. It is not legal advice, PennyATS does not certify that any signature is valid or enforceable in any place, and the employer decides with their own counsel which documents may be signed electronically and under which rules.

In the United States, the federal ESIGN Act and the state UETA laws are the usual starting point. They generally ask for these elements, and the design supports each:

| Element | What the software does | What the employer still does |
| --- | --- | --- |
| Intent to sign | A distinct sign step with a typed name and an explicit "I agree to sign this document" action, recorded as `signed` | Decide that a typed name is acceptable for the document type |
| Consent to do business electronically | A consent step before the document is shown to a candidate or new hire, using a configurable disclosure (`consent_text_version` is recorded). A decline path is recorded as `consent_declined` and leaves the paper route open | Write the disclosure with counsel; decide whether the consumer-style disclosure rules apply; offer a paper alternative |
| Association of the signature with the record | `document_sha256` is fixed when the request is created, shown to the signer, and stored on the request and every event. Changing the document means a new version and a new request | Review the final document content |
| Attribution (who signed) | A single-signer link sent to the signer's email, optional emailed code, typed name, timestamp, IP address, user agent, event hash chain | Decide whether email-link attribution is enough for the document type |
| Record retention and accurate reproduction | A sealed final copy in private storage, a downloadable copy for the signer, and an evidence page generated from `signature_events` | Set retention, back up storage and keys, and keep copies as the law requires |

Also stated plainly:

- Some documents or jurisdictions require other methods or formal steps (notarization, wet ink, a specific form, or a specific electronic process such as the one that applies to work authorization forms, which this suite does not handle). The product does not decide that and does not claim to.
- Outside the United States other regimes apply (for example eIDAS in the EU, which distinguishes simple, advanced, and qualified electronic signatures). This design produces simple electronic signatures only. It makes no claim about advanced or qualified signatures.
- The evidence trail is tamper-evident through a hash chain, not tamper-proof. A person with owner access to the database could rewrite it.
- The UI and docs use "e-signature" and "signature record". They do not use "legally binding", "compliant", or "certified".

## Mechanisms that must change

Reusing existing mechanisms is not free. These existing behaviors would break or leak without changes in the first phases:

| Existing code | Problem for the new tables | Where it is fixed |
| --- | --- | --- |
| `apps/web/scripts/storage-gc.mts` (`pnpm storage:gc --apply`) | It deletes every stored object not referenced by `candidates.resume_key` or the branding `logoKey`. New document and sealed-copy keys would be deleted as orphans. | Phase 1 changes it to also read `onboarding_documents.storage_key` and `signature_requests.sealed_copy_key`, before any object is written (Phase 3 and 6 depend on it). A test fails if a table with a storage key column is not read by it. |
| `deleteCandidates` in `lib/privacy.ts` | Removes only the resume object after delete. | Phase 1, as above. |
| `packages/schema/src/coverage.ts` | A test fails when a table is added without a decision. | Each new table goes in `NOT_IN_V1` with a reason ("planned for a later minor version" for hire data, "workspace configuration" for templates) in the phase that adds it. |
| `lib/notifications.ts` and `notifications` | Rows reference `application_id` and `interview_id` only. | Phase 5 adds nullable `hire_id` and `task_id` columns (cascade) and new kinds. |
| `lib/resume-upload.ts` | Built for resumes: fixed allowlist and column writes. | Phase 6 extracts a function that validates, scans, and stores a file for a given allowlist, with resumes as its first caller. |
| `lib/webhook-events.ts` | Three events. | Each phase appends its events and updates `docs/api.md` and the OpenAPI document. |
| `lib/privacy.ts` `expiredCandidateIds` | Skips hired candidates, so retention never touches hires. | Phase 1 adds the separate onboarding retention rule in `privacy-purge.mts`. |
| `docs/rls.md` | Lists the covered tables. | Each phase adds its tables to the list in the same PR. |
| Setup checklist and nav | `lib/settings-nav.ts` `SETTINGS_PAGES` lists every settings page with its permission, and `access-ui.spec.ts` opens every nav link for every preset. | New settings pages and nav items (Hires, offer templates, plan templates) are added there with the right permission, and must pass `access-ui.spec.ts`. |

## Phase plan

The epic's phases, with what each builds from this document. "Starts from" means the sections an agent should be able to work from without asking.

| Phase | Builds | Starts from |
| --- | --- | --- |
| 0 | This document and ROADMAP section 9 | the epic |
| 1 | `hires`, `onboarding_events`, RLS helpers and flags, `hire.*` events, `hires:*` scopes, `onboarding.view` / `manage_hires` / `complete_own_tasks`, MCP read and write tools, GC and delete fixes, Hires list and detail page | Data model, Permissions, RLS, Events, Mechanisms that must change |
| 2 | `offer_templates`, `offers`, `offer_approvals`, `offers.*` except `countersign`, `offer.*` events through `offer.withdrawn`, `offers:*` scopes, manual response recording | Data model, Compensation rules |
| 3 | `signature_requests`, `signature_events`, signing page, sealed copy, `offers.countersign`, `offer.signed` and `offer.countersigned` | Token design, E-signature legal posture |
| 4 | Plan templates, template tasks, plans, tasks, `onboarding.manage_templates` / `manage_tasks`, `onboarding:*` scopes, `onboarding.plan.*` and `onboarding.task.*` events | Task owner model, Data model |
| 5 | Task views, reminders, `onboarding.task.overdue`, notification kinds and columns, `pnpm onboarding:tick` | Event catalog, Mechanisms that must change |
| 6 | `hire_portal_links`, `hire_portal_sessions`, `onboarding_documents`, portal pages, upload generalization | Token design, Security and privacy |
| 7 | Timed communications: `send_email` tasks and `auto_run`, welcome email, using `emails` and `trigger_key` | Data model (`onboarding_template_tasks`) |
| 8 | HRIS, IT, payroll handoff recipes in `examples/` using events and API | Event catalog, API surface |
| 9 | `onboarding_feedback`, `onboarding_goals`, `onboarding.view_feedback`, `onboarding.view_reports`, reports | Data model, Permissions |
| 10 | Compliance docs, demo data, threat model additions, hiring-cycle test (#125 style), proof | all |

Run one migration-adding agent at a time to avoid Drizzle numbering conflicts. Phase 1 must merge first.

Every phase that adds a permission, table, route, or event updates, in the same PR: `permissions-matrix.test.ts`, `rls.spec.ts`, `api.spec.ts`, `packages/schema/src/coverage.ts`, `docs/api.md`, `docs/mcp.md`, `docs/rls.md`, `docs/api/openapi.json`, and this document where a decision was made or changed. PRs touching permissions, migrations, or candidate data carry the `run-integration` label.

## Testing plan

- Unit (`@pennyats/onboarding`): hire status transitions, due date math with start date changes and overrides, template matching and ties, approval rules (self-approval blocked, reset on edit), signature state machine, hash chain verification, denylist tripwire.
- Permissions: one hand-written row per new permission in `permissions-matrix.test.ts`; scope mapping test; `can(...)` with job-scoped team roles.
- RLS (`rls.spec.ts`, as `pennyats_app`): cross-job reads and writes denied for every new table, manager and task-owner paths, no update or delete on events, confidential job isolation, system-only tables return nothing to a signed-in user.
- Portal and signing: token shape, expiry, revocation, regenerate invalidates, exchange via POST only, cross-hire isolation, no staff access from a portal cookie and the reverse.
- API and MCP: every route with an allowed and a denied call; read-only mode hides write tools; destructive tools need `confirm`.
- Privacy: candidate delete removes rows and stored objects; export includes the new data; retention rule; storage GC leaves referenced objects alone.
- End to end (#125 style, synthetic data, demo mode and a fresh Compose install): offer, approval, signature, hire, plan, preboarding, Day 1. Sign in as each role preset and confirm what each can and cannot see.

## Open questions

Items marked `decision` block work and need the maintainer. The others have a stated default the phase agent can use unless told otherwise.

1. `decision` (blocks Phase 1): Create the hire automatically when an application becomes `hired`? Default in this design: no. A person creates it, and `autoCreateHire` is an admin setting, off by default.
2. `decision` (blocks Phase 1): `hire_type` values. This design reuses `EMPLOYMENT_TYPES` (`full_time`, `part_time`, `contract`, `internship`, `temporary`) instead of the epic's four. Confirm, or ask for a separate list.
3. `decision` (blocks Phase 2): Should offer pay be split into a separate table with its own RLS flag, so the database (not only the app) hides it from people without `jobs.view_compensation`? Default: no, same as `jobs`, to stay consistent with `docs/rls.md`.
4. `decision` (blocks Phase 2): Who can approve offers by default? This design: Admin, Head of Talent, TA Manager, and a job's hiring manager on their job. Should the Executive preset also approve (it has no candidate record access today)?
5. `decision` (blocks Phase 3): Raw IP address and user agent in `signature_events`, as signature evidence, kept as long as the signed record. Acceptable, or store only hashes like `integrity_submission_events`?
6. `decision` (blocks Phase 3): Emailed step-up code before showing a signing document: off by default (this design) or on by default?
7. `decision` (blocks Phase 3): Delivery of the final signed copy to the signer: a link on the signing page (this design) or an attached PDF in an email?
8. `decision` (blocks Phase 6): Portal sign-in model: link plus cookie session (this design) versus also allowing a one-time emailed code as a second way back in after the link expires.
9. Business-day versus calendar-day due offsets in plan templates. Default: calendar days.
10. Who is the company countersigner when `offers.countersign` has several holders: any of them, or a named signer per offer? Default: any holder, recorded by name.
11. Retention for signed offers and signature evidence separate from candidate deletion, and whether a legal hold flag should block candidate delete. Default: none, with a warning in the delete confirmation.
12. Should the new-hire feedback be anonymous to managers by default (aggregate only, free text visible to `onboarding.view_feedback` holders)? Default: yes.
13. Whether `hires:read` and `onboarding:read` are ticked by default on the new API key form. Default: not ticked, the same as `integrity:read`.
14. Should task-owning Executives and Interviewers see the new hire's name at all, or only a title and start date? Default: name, title, start date, manager.
15. Whether the portal and signing pages need translations. Default: English only for the first release, with strings kept in one module.
16. A shared code location for portal and signing pages: `/welcome` and `/sign/[token]` under `app/(public)` or under their own top-level route like `book/`. Default: top-level, so they get their own layout and headers.

## Verification of this document

Read against `packages/db/src/schema.ts`, `apps/web/src/lib/permissions.ts`, and the files named in [What exists today](#what-exists-today-audit). Every existing table, column, enum value, permission, role preset, helper, script, and file named here was checked to exist at the time of writing. Everything else is marked as proposed. Phase 1 and Phase 4 agents should be able to start from this file; where they cannot, the gap is a bug in this document and should be fixed here in the same PR.
