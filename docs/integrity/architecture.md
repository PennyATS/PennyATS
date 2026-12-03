# Candidate Integrity: architecture proposal

Tracking: parent [#214](https://github.com/PennyATS/PennyATS/issues/214). Phase issues: [#216](https://github.com/PennyATS/PennyATS/issues/216) (this document), [#215](https://github.com/PennyATS/PennyATS/issues/215) (native engine), [#217](https://github.com/PennyATS/PennyATS/issues/217) (UI and local analysis), [#218](https://github.com/PennyATS/PennyATS/issues/218) (optional AI), [#220](https://github.com/PennyATS/PennyATS/issues/220) (verification providers), [#219](https://github.com/PennyATS/PennyATS/issues/219) (analytics).

Status: proposal. Nothing here is shipped until its issue closes and its verification passes.

## Principles

1. **Findings are observations, not determinations.** The suite never rejects a candidate, moves a stage, sends a message to a candidate, or changes a hiring decision. A person reviews every finding.
2. **Native first.** The deterministic engine needs no AI key, no paid API, and no cloud service. AI and third-party verification are optional layers that only add evidence.
3. **Explainable.** Every finding states the rule, the evidence, and what the rule can and cannot establish.
4. **No scores.** Severity is `info` or `needs_review`. There is no fraud probability, no ranking, and no unexplained risk number.
5. **This workspace only.** No cross-organization matching and no shared blacklists. PennyATS is one workspace per deployment, so this holds by construction and must stay true.
6. **Naming.** The product surface says "Integrity" and "observation". It never says "fraud" or "fake" about a person. The tracking issue keeps the requested title.

Not built: AI-generated-resume detectors, facial expression or emotion analysis, accent analysis, protected-characteristic inference, hidden candidate surveillance.

## What exists today (audit)

| Area | Existing code | Use for integrity |
| --- | --- | --- |
| Candidates | `candidates` table: unique lowercased `email`, non-unique `phone` and `linkedin_url`, `resume_text`, `resume_key`, scan status | Source of match data. Same email is already the same candidate row, so email findings are about behavior (many applications, unverified address), not duplicate rows. |
| Uploads | `lib/resume-upload.ts` (validate, content check, malware scan, store), `lib/storage.ts`, `lib/s3-storage.ts`, `lib/malware-scan.ts` | Single choke point to compute a document fingerprint. Quarantined or failed files are not fingerprinted for matching. |
| Rate limiting | `lib/rate-limit.ts` (in memory, per process, 5 per hour per IP on apply) and a honeypot field | Stays as the first line of defense. Durable counters are added for review and reporting. |
| Import | `lib/candidate-import.ts` (dedupes by email and job) | Must call the same integrity hooks as apply (#20). |
| Audit | `lib/audit.ts`, `audit_log` with `actor_type` | Record check runs, reviews, and rule configuration changes. Never write a deleted person's details. |
| Privacy | `lib/privacy.ts` (`exportCandidate`, cascade rule, retention purge) | Every new candidate-data table cascades and is exported. |
| Access | `lib/permissions.ts`, `lib/auth.ts`, `lib/hiring.ts` (`canSeeCandidate`, `visibleJobIds`), RLS migrations and `rls.spec.ts` | New permissions and policies. Related-candidate evidence respects `canSeeCandidate`. |
| Events | `lib/notifications.ts`, `lib/webhooks.ts`, `lib/webhook-events.ts` | Notify reviewers. Webhook payloads carry ids only. |
| API and MCP | `lib/api/routes.ts`, `packages/mcp` | Read-only endpoints and tools for findings, scoped to a new permission. |
| Open data format | `packages/schema` coverage test | Each new table is mapped or excluded with a reason. |
| AI | `packages/ai`, `packages/redact`, `getAiFor(feature)` | Phase 3 only, through the existing path. |
| Rejection reasons | `lib/candidate-review.ts` includes a fraud-related reason (#71) | Stays a manual human choice. A finding never sets it. |

Not present today: document hash, phone and profile URL normalization, durable submission counters, email ownership verification, any `pg_trgm` use.

## Layers

```
          +---------------------------------------------+
          | apps/web  (UI, actions, API routes, RLS)    |
          |   lib/integrity/  adapter: data, persistence |
          +----------------------+----------------------+
                                 |  ports (interfaces)
          +----------------------v----------------------+
          | packages/integrity  (pure TypeScript)        |
          |   normalizers, rules, engine, fingerprints,  |
          |   similarity, explanations, provider types   |
          +---------------------------------------------+
   Layer 1: native rules (always on)
   Layer 2: optional AI claim analysis (via @pennyats/ai only)
   Layer 3: optional verification providers (adapters)
```

### `packages/integrity`

Follows the monorepo conventions: `@pennyats/integrity`, consumed from source, `tsx --test`, listed in `transpilePackages`.

- No imports from `@pennyats/db`, Next.js, or `@pennyats/ai`. A unit test fails if any of those appear.
- Pure functions plus a small set of ports the host provides:
  - `IntegrityLookup`: find candidate snapshots by normalized phone, profile URL, or document fingerprint; count recent submissions. The adapter implements it with RLS-aware queries.
  - `Clock` and `FindingKeyFactory` for deterministic tests.
- Core types: `IntegritySubject` (a normalized snapshot of one candidate and application), `Rule`, `Finding`, `Evidence`, `RuleMeta` (id, version, title, `canEstablish`, `cannotEstablish`, default severity).
- `runRules(subject, lookup, config)` returns findings. It is deterministic and has no side effects.
- Because it holds no PennyATS UI or schema knowledge, it can be reused by another project.

### Adapter in `apps/web/src/lib/integrity/`

- Builds `IntegritySubject` from rows, implements `IntegrityLookup`, persists runs and findings, and applies permission checks.
- Entry points: `runIntegrityCheck(candidateId, trigger)` for manual rechecks, and hooks after apply, add candidate, and import commit. Hooks never throw into the apply flow and never block an application.
- Lives in `lib/` rather than a `"use server"` file so helpers are not callable as endpoints.
- Calls nothing that mutates application status, stage, rejection, or candidate email. A test greps the integrity modules for imports of pipeline and email mutators.

## Phase 1 rules

Each rule has an id, a version, and the "can establish / cannot establish" text published in `docs/integrity/checks.md`.

| Rule id | Signal | Can establish | Cannot establish |
| --- | --- | --- | --- |
| `phone.shared` | Same normalized phone on different candidate records | The same number was entered for two records | That they are the same person, or that anyone lied (households, agencies, and recruiters share numbers) |
| `profile_url.shared` | Same canonical professional profile URL on different records | The same profile was entered twice | Ownership of the profile |
| `candidate.possible_duplicate` | Same normalized name plus one shared contact signal, or near-identical email | Records worth merging or reviewing | That it is deliberate; reapplications are normal |
| `document.identical` | Same SHA-256 of the stored resume on different records | The same file bytes were uploaded twice | Who authored it; common templates alone do not match because bytes differ |
| `document.identical_other_identity` | Same file bytes, different names | The same file was submitted under different names | Intent; a recruiter sourcing for several people or a shared template may explain it |
| `submission.rate` | Application count per email, IP hash, or workspace over a configurable window | Unusual volume | That the applicant is a bot; a person may apply to many roles |
| `email.unverified` | Email ownership link not confirmed (only when SMTP is configured) | That the address has not been confirmed | That the address is wrong. This is a neutral status, not a finding, unless an admin makes it one |

Email exact match is not a duplicate-record rule, because the unique index already merges them. Reapplication to the same or another job is logged as a submission event and is never a finding by itself.

### Idempotency

A finding key is the hash of `ruleId`, `ruleVersion`, `subjectId`, and a canonical evidence fingerprint (sorted related ids plus matched values, hashed). Persistence uses `insert ... on conflict (key) do update set last_seen_at`. Running a check twice yields the same rows. A run that no longer observes a finding marks it `not_observed`, not deleted, so review history is preserved.

### Scoping and visibility

- Rows are scoped to the single workspace. Finding rows are visible through the same job visibility rules as candidates (RLS policies in a migration, a case per table in `rls.spec.ts`).
- A finding that references another candidate shows that record's identity only if the viewer can see that candidate. Otherwise it says a related record exists without identifying it.
- New permissions: `integrity.view`, `integrity.review`, `integrity.configure`. They are added to `ROLE_PRESETS` and the permissions matrix test. Interviewers and executives get none by default. Reviewing needs the job visibility the viewer already has.

### Data model (Phase 1)

All tables cascade on candidate delete, are included in `exportCandidate`, have RLS policies, and are mapped or excluded in `packages/schema` coverage.

- `integrity_check_runs`: candidate, trigger (`apply`, `import`, `manual`, `add`), rule set version, started and finished timestamps, status, error code (no raw errors).
- `integrity_findings`: key, rule id and version, candidate, application (nullable), severity, status (`open`, `reviewed`, `dismissed`, `resolved`, `not_observed`), `first_seen_at`, `last_seen_at`.
- `integrity_finding_evidence`: finding, kind, structured payload (matched field, normalized value hash, related candidate id). Raw matched values are not duplicated when a hash is enough.
- `integrity_reviews`: finding, reviewer, action, note, timestamp. Dismissal can carry "remember for this pair".
- `candidate_document_fingerprints`: candidate, SHA-256, size, created. The file itself is never copied.
- `integrity_submission_events`: candidate, job, hashed IP, timestamp. IPs are hashed with a per-instance secret and purged on a short retention.

Organization rule settings live in the existing `settings` table under key `integrity_rules` (enabled flags, thresholds, severity ceiling).

### Document fingerprints

Computed in `storeResumeUpload` after validation and the malware scan, from the bytes already in memory. Phase 2 adds a normalized text fingerprint (lowercased, whitespace and punctuation collapsed) and shingled MinHash for similarity.

## Similarity decision (Phase 2)

Evaluate in this order and record the outcome in the Phase 2 issue:

1. SHA-256 for identical files (Phase 1, no dependency).
2. Normalized-text hash for the same text with different formatting.
3. Shingled MinHash or SimHash in pure TypeScript, compared in the adapter against a bounded candidate set from an indexed band table. No extension required.
4. Optional `pg_trgm` as a retrieval accelerator, detected at runtime, with the pure path as the fallback. Managed hosts differ on extensions, and RLS plus bring-your-own Postgres must keep working, so the extension is never required.

Outcome (#217): 1 to 3 shipped (MinHash, 64 values, 16 bands of 4, over five-word shingles; band hashes in `candidate_text_fingerprints`). `pg_trgm` was not needed: on the seed a full check takes under 120 ms. Details and measurements in `checks.md`.

## Triggers

- Apply form, candidate add, and import commit call `scheduleIntegrityCheck` after the transaction commits, so a failure cannot break the application.
- Manual recheck from the candidate profile.
- A scheduled reconcile script (`pnpm integrity:run`, same pattern as `privacy:purge`) can re-run checks and purge old submission events.
- Failure handling: a failed run is recorded with a short code, retried a bounded number of times, and shown as "check could not run". It never blocks and never silently passes as clean.

## Optional AI (Phase 3)

`getAiFor("integrity")`, off by default. The model extracts and compares claims and suggests neutral questions. Output is schema validated and every item must cite candidate-provided evidence or it is dropped. There are no score, probability, ranking, or decision fields in the schema. Resume text is untrusted: prompts are pure functions in `lib/ai-rules.ts` with data framing, and an injection test corpus runs in CI.

## Verification providers (Phase 4)

A provider-neutral interface for identity, employment, education and credential, and reference checks, plus a local fake for tests. Nothing is enabled until `docs/integrity/legal-research.md` is written and reviewed. Consent is captured before any call, callbacks are signed and replay protected, results are minimized, retention is configurable, and candidates can dispute a result.

## Analytics (Phase 5)

Built with the existing `reportTables()` pattern so the page and CSV agree. Workspace and authorized jobs only. Includes dismissal rate by rule for false-positive tuning.

## Testing plan

- Unit tests per rule, including false-positive regression fixtures: shared household email, reapplication to a new job, common resume template, overlapping employment dates.
- Database integration tests: idempotency, RLS isolation, permission denial, cascade on delete, retention purge, export.
- Playwright coverage for review, dismiss, resolve, recheck, filters (Phase 2).
- Malicious documents and prompt injection corpus (Phase 3).
- Failure and retry handling.
- Full suite passes with no AI environment variables set.
- All data is synthetic.

## Build order and PR plan

1. This document, ROADMAP Section 8, issues on the board (#216).
2. PR A: `packages/integrity` skeleton, normalizers (email, phone, profile URL, name), rule interface, `phone.shared`, `profile_url.shared`, unit tests and false-positive fixtures.
3. PR B: migration and RLS, adapter, persistence, idempotency, apply and import hooks, permissions.
4. PR C: document fingerprints in the upload path, document rules, submission events and rate rule, email verification.
5. PR D: organization rule settings, API read endpoints, audit entries, docs.
6. Phase 2 and later as separate issues and PRs.

## Open questions

- Retention default for submission events (proposal: 90 days).
- ~~Whether email verification is required for any workflow or only recorded.~~ Decided in PR D ([#215](https://github.com/PennyATS/PennyATS/issues/215)): recorded only, never required, and the automatic link after an application is off by default.
- ~~Whether `integrity.view` should be granted to the hiring manager role on their own jobs.~~ Decided ([#216](https://github.com/PennyATS/PennyATS/issues/216)): yes by default, view only, and a workspace can change which roles see and review observations on Settings > Integrity.
- ~~Default severity ceiling for `phone.shared` (proposal: `info` until combined with another signal).~~ Decided ([#216](https://github.com/PennyATS/PennyATS/issues/216)): stays `info`.
