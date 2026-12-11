# PennyATS roadmap

This is the in-repo copy of the roadmap, written so people and AI agents (Claude, ChatGPT Codex, Cursor) can read it without opening GitHub Projects. The GitHub issues and the project board are the live source of truth for status. This file explains direction and links to the issues. Umbrella issue: #113.

## Where this is headed

PennyATS aims to be a near one-to-one open source alternative to Ashby and Greenhouse that a founder can run on their own Postgres, so the monthly ATS bill is no longer a budget question for early-stage teams. The goal is to match the everyday experience, then differ where a hosted product is structurally different: PennyATS is open source, self-hosted on the company's own Postgres, has no per-seat pricing, and its code can be audited by anyone. An agent-ready API and MCP server are table stakes, not a moat: Ashby and Greenhouse both offer public APIs and official MCP servers, so PennyATS has to match them there rather than claim an advantage.

## Principles

- **Agent-ready first.** The API and agent interface are a core product surface, not an add-on. Anything a person can do in the UI should be doable through the API.
- **Proof over claims.** Publish test results, a threat model, screenshots, and demo videos instead of asking people to trust a badge.
- **Built for compliance, not certified.** Code cannot hold a certification. Document what the software helps with and what the deployer must do. No HIPAA claims; hiring data is not normally protected health information (#122).
- **Security from the start.** Retrofitting security is expensive, so these items come early.
- **Original design.** Match the flow and features of Ashby and Greenhouse, never their branding or code.
- **AI stays optional.** Every AI feature is off by default and uses the admin's own key.

## 1. Agent-ready platform (crucial)

- [#115](https://github.com/PennyATS/PennyATS/issues/115) Public REST API with OpenAPI spec, scoped API keys, and webhooks. **Shipped** in [#127](https://github.com/PennyATS/PennyATS/pull/127): see [docs/api.md](docs/api.md).
- [#116](https://github.com/PennyATS/PennyATS/issues/116) MCP server so Claude, ChatGPT, and Cursor can operate PennyATS (read-only mode, confirmation for destructive actions, audit logged). **Shipped**: see [docs/mcp.md](docs/mcp.md). Follow-up: OAuth on the HTTP endpoint for clients that can't send an API key header.
- [#114](https://github.com/PennyATS/PennyATS/issues/114) Open, versioned data schema the ecosystem can build on. **Shipped**: see [docs/schema](docs/schema/README.md) (JSON Schema, compatibility policy, workspace export and import). Follow-ups from [#253](https://github.com/PennyATS/PennyATS/issues/253) exit-path review: portable binary attachment bundle ([#291](https://github.com/PennyATS/PennyATS/issues/291)), email history / interview plans / hire records in `1.x` ([#292](https://github.com/PennyATS/PennyATS/issues/292)), and custom role definitions / organization lists in `1.x` ([#293](https://github.com/PennyATS/PennyATS/issues/293)).
- [#117](https://github.com/PennyATS/PennyATS/issues/117) Integration points for sourcing tools, schedulers, and AI assistants (relates to #26 and #43). **Shipped**: see [docs/integrations.md](docs/integrations.md) and the reference integrations in [`examples/`](examples).

## 2. Security and access

Already planned: permission model and role presets ([#94](https://github.com/PennyATS/PennyATS/issues/94), [#95](https://github.com/PennyATS/PennyATS/issues/95)), job-level access and confidential jobs ([#96](https://github.com/PennyATS/PennyATS/issues/96)), sensitive data rules ([#97](https://github.com/PennyATS/PennyATS/issues/97)), audit log for access changes ([#102](https://github.com/PennyATS/PennyATS/issues/102)), sessions, password policy, and two-factor ([#103](https://github.com/PennyATS/PennyATS/issues/103)), and single sign-on ([#104](https://github.com/PennyATS/PennyATS/issues/104)). The role-based access epic is [#93](https://github.com/PennyATS/PennyATS/issues/93).

- #94 permission model: **shipped**. Every check is `can(user, permission)` from `apps/web/src/lib/permissions.ts`, shared by the UI, the API, and the MCP server, with a role x permission snapshot test.
- #95 role presets: **shipped**. Admin, Head of Talent, Talent Acquisition Manager, Recruiter, Recruiting Coordinator, Hiring Manager, Interviewer, and Executive, stored in a `roles` table, described on the Users page, with one demo user each.
- #96 job-level access: **shipped**. Hiring team roles (hiring manager, recruiter, coordinator, interviewer, viewer) grant permissions on that job only; confidential jobs are visible only to their team and to Admin and Head of Talent; "My jobs" filters on the jobs list and jobs dashboard.
- #97 sensitive data: **shipped**. Pay needs `jobs.view_compensation` (and `jobs.edit_compensation` to change it), phone screen notes have separate read and write permissions (also applied to search), scorecard breakdowns need `scorecards.view_all`, and executives get aggregates only.

Added:

- [#119](https://github.com/PennyATS/PennyATS/issues/119) Postgres row-level security as defense in depth. **Shipped**: see [docs/rls.md](docs/rls.md); the integration suite runs the whole app as the restricted role.
- [#118](https://github.com/PennyATS/PennyATS/issues/118) Encryption at rest and field-level encryption for sensitive data
- [#120](https://github.com/PennyATS/PennyATS/issues/120) Signed releases, SBOM, provenance, and supply-chain scanning in CI. **Shipped**: see [SECURITY.md](SECURITY.md#verifying-a-release).
- [#121](https://github.com/PennyATS/PennyATS/issues/121) Published threat model and security test results. **Shipped**: see [docs/threat-model.md](docs/threat-model.md); results are published by CI. Encryption at rest ([#118](https://github.com/PennyATS/PennyATS/issues/118)) is listed there as planned.

## 3. Compliance

- [#122](https://github.com/PennyATS/PennyATS/issues/122) Built-for-compliance features and honest documentation: EEO self-identification kept apart from reviewers, request tracking, GDPR and CCPA guidance for self-hosters, readiness notes for AI hiring rules such as New York City Local Law 144

Builds on the privacy tools that already ship: notice and consent, export, permanent deletion, retention purge, and the audit log.

## 4. Candidate experience and careers page

- [#123](https://github.com/PennyATS/PennyATS/issues/123) Near one-to-one parity with the Ashby and Greenhouse apply flow, served from the company's own domain or subpath (for example acme.com/careers), with job posting structured data for search
- [#333](https://github.com/PennyATS/PennyATS/issues/333) Separate public careers origin from staff origin: careers on acme.com/careers (or careers.acme.com) while the ATS runs on its own host, enforced by host and covered by a proxy scenario test
- Related: custom branding [#25](https://github.com/PennyATS/PennyATS/issues/25) (careers company name, accent with contrast checks, logo), local PDF/DOCX resume parsing [#315](https://github.com/PennyATS/PennyATS/issues/315) (see [docs/resume-parsing.md](docs/resume-parsing.md); OCR is out of scope)

## 5. Proof and credibility

- [#125](https://github.com/PennyATS/PennyATS/issues/125) End-to-end hiring-cycle test matrix with published screenshots and a demo video
- [#124](https://github.com/PennyATS/PennyATS/issues/124) Why switch: dated, cited cost comparison, tradeoffs, and a migration guide (uses CSV import [#20](https://github.com/PennyATS/PennyATS/issues/20) and ATS migration importers [#253](https://github.com/PennyATS/PennyATS/issues/253))
- [#253](https://github.com/PennyATS/PennyATS/issues/253) Migration importers for Ashby and Lever exports, full-history import (stage transitions, rejection reasons, notes, batch tags, dry-run preview), and switching guide ([docs/migrating.md](docs/migrating.md)): **in progress** in [#288](https://github.com/PennyATS/PennyATS/pull/288)

## 6. Onboarding for non-technical founders

The target user is often a founder or founding recruiter adopting their first ATS, without a terminal or a database background.

- [#10](https://github.com/PennyATS/PennyATS/issues/10) Public demo with fictional data that resets automatically. Demo mode and the scheduled reset are built and tested in CI ([docs/demo.md](docs/demo.md)); the demo is not hosted yet because that needs a hosting account.
- [#131](https://github.com/PennyATS/PennyATS/issues/131) One-click deploy buttons for hosts that bundle a database, with generated secrets, persistent uploads, and a plain-language guide. Render blueprint, Railway config, and the one-click image are built and smoke tested in CI ([docs/deploy-one-click.md](docs/deploy-one-click.md)); still needs a clean-account run on each host, the Railway template, and screenshots.
- [#132](https://github.com/PennyATS/PennyATS/issues/132) First-run setup wizard for email, calendar, and AI, with Test buttons and skippable steps. The checklist (Admin, Setup checklist, and a card on Home) is built with a browser test; a timed run by a first-time user is still to do.
- [#146](https://github.com/PennyATS/PennyATS/issues/146) First-sign-in product tour and hiring steps on the setup checklist, replayable from Help and Settings.

## 7. Production readiness and long-term support

[#176](https://github.com/PennyATS/PennyATS/issues/176) coordinates evidence-backed security and disaster recovery work for self-hosted deployments with real candidate data. It extends encryption [#118](https://github.com/PennyATS/PennyATS/issues/118) and account security [#103](https://github.com/PennyATS/PennyATS/issues/103), and adds focused tracks for [secure uploads and private storage #180](https://github.com/PennyATS/PennyATS/issues/180), [complete backups and verified recovery #177](https://github.com/PennyATS/PennyATS/issues/177), [operational readiness #179](https://github.com/PennyATS/PennyATS/issues/179), and [integrated security and recovery evidence #178](https://github.com/PennyATS/PennyATS/issues/178). The [production-readiness gap analysis](docs/production-readiness.md) records current evidence and limits. The hiring-cycle proof matrix remains in [#125](https://github.com/PennyATS/PennyATS/issues/125); compliance support in [#122](https://github.com/PennyATS/PennyATS/issues/122) is shipped.

Work ships in separately reviewed PRs. A capability is described as implemented and verified only after its code, tests, and deployment assumptions are checked. Self-hosters retain control of keys, storage, backup destinations, and monitoring. No cloud provider, external telemetry, or AI service is required.

### Status and evidence, 30 November 2026

Use **planned** for an issue without merged implementation, **in progress** for active work, **implemented on a branch** for an open PR, **merged** for code on `main`, **verified** only for a stated passing test and environment, and **production ready** only after the applicable operational evidence is complete. These states are not interchangeable. [The gap matrix](docs/production-readiness.md) is a starting inventory; it does not certify a deployment.

- [#102](https://github.com/PennyATS/PennyATS/issues/102): access and configuration audit logging, filters, CSV export, and retention **merged** in [#188](https://github.com/PennyATS/PennyATS/pull/188); a browser selector fix **merged** in [#192](https://github.com/PennyATS/PennyATS/pull/192). Deployment-specific verification remains an operator task.
- [#103](https://github.com/PennyATS/PennyATS/issues/103): session revocation **merged** in [#184](https://github.com/PennyATS/PennyATS/pull/184). Optional TOTP and recovery codes **merged** in [#187](https://github.com/PennyATS/PennyATS/pull/187) with green browser CI. Required MFA, password policy, and configurable timeouts are **implemented on a branch** ([#234](https://github.com/PennyATS/PennyATS/issues/234), draft PR [#248](https://github.com/PennyATS/PennyATS/pull/248)); #103 is closed.
- [#118](https://github.com/PennyATS/PennyATS/issues/118): voluntary EEO field encryption and key rotation **merged** in [#182](https://github.com/PennyATS/PennyATS/pull/182). Resume/file sealing, rotatable integration secrets, and host at-rest docs are on [#207](https://github.com/PennyATS/PennyATS/pull/207). Contact details stay plaintext for search; host volume encryption remains an operator duty.
- [#125](https://github.com/PennyATS/PennyATS/issues/125): hiring-cycle Playwright coverage **merged** in [#170](https://github.com/PennyATS/PennyATS/pull/170). Published screenshots, video, and coverage matrix remain outstanding. The issue stays open.
- [#177](https://github.com/PennyATS/PennyATS/issues/177): portable backup-set tooling and an isolated synthetic restore drill **merged** in [#183](https://github.com/PennyATS/PennyATS/pull/183). Production scheduling, encrypted off-host retention, alerts, provider runbooks, and measured recovery objectives remain open.
- [#179](https://github.com/PennyATS/PennyATS/issues/179): database and storage readiness probes **merged** in [#186](https://github.com/PennyATS/PennyATS/pull/186). Scanner, backup, background-job, logging, and alert signals remain open.
- [#180](https://github.com/PennyATS/PennyATS/issues/180): resume content validation **merged** in [#185](https://github.com/PennyATS/PennyATS/pull/185); malware scan and quarantine gating **merged** in [#206](https://github.com/PennyATS/PennyATS/pull/206). Portable private object storage, scanner-outage policy polish, and orphan cleanup remain open.
- [#178](https://github.com/PennyATS/PennyATS/issues/178) integrated security and recovery evidence is **in progress** (`docs/security-trust.md`, `security-recovery.spec.ts`, sealed restore drill). [#176](https://github.com/PennyATS/PennyATS/issues/176) stays open until its child tracks and operational evidence are complete.

### Security launch requirements

- Account protection ([#103](https://github.com/PennyATS/PennyATS/issues/103), [#190](https://github.com/PennyATS/PennyATS/issues/190)): verify optional TOTP MFA and single-use recovery codes; add enforceable organization-wide or role-based MFA, configurable minimum and common-password policies across every password flow, and configurable absolute session expiration and idle timeouts. Test enrollment, recovery, lockout, revocation, and privilege boundaries.
- Data protection ([#118](https://github.com/PennyATS/PennyATS/issues/118)): classify candidate contact details, notes, resumes, EEO answers, and recoverable integration secrets; encrypt selected sensitive candidate data while preserving authorized search, export, retention, and deletion. Document key custody, versioning, rotation, migration, recovery, and lost-key limits. Require host-level PostgreSQL and storage encryption guidance without tying the app to a provider.
- Uploads ([#180](https://github.com/PennyATS/PennyATS/issues/180)): make resume and attachment storage private and durable across local and S3-compatible backends; validate every upload path, add configurable malware scanning and quarantine before access or processing, define scanner-outage behavior, and clean up rejected or orphaned objects.
- Assurance ([#178](https://github.com/PennyATS/PennyATS/issues/178), [#196](https://github.com/PennyATS/PennyATS/issues/196)): maintain authorization and RLS regression tests, automated secret and dependency vulnerability scanning, and a documented vulnerability disclosure and remediation process. Obtain an independent penetration test or security assessment and track remediation before making a security-launch claim. CI checks and a threat model are evidence, not a certification.

### Reliability and disaster recovery

- Backups ([#177](https://github.com/PennyATS/PennyATS/issues/177)): schedule complete database and attachment backup sets with encrypted off-host storage, manifests and integrity checks; automate isolated restoration drills using synthetic data and verify relational links, files, and keys. Define and measure recovery point and recovery time objectives for supported deployments before publishing targets.
- Deployments ([#177](https://github.com/PennyATS/PennyATS/issues/177), [#179](https://github.com/PennyATS/PennyATS/issues/179)): document migration and rollback strategies, safe upgrade sequencing, and provider-neutral runbooks for Compose and managed PostgreSQL/storage. Restoration must never silently overwrite production.
- Operations ([#179](https://github.com/PennyATS/PennyATS/issues/179)): provide uptime/liveness and readiness monitoring, database and storage capacity alerts, scanner and background-job monitoring, backup freshness and failure alerts, and privacy-preserving error reports and structured logs. Test degraded states without leaking candidate data or secrets. Run performance and load tests against stated deployment sizes.

### Long-term support

Track supported release versions, security patch and disclosure timelines, dependency maintenance, upgrade and compatibility guidance, release automation, incident-response runbooks, and reproducible performance evidence in [#197](https://github.com/PennyATS/PennyATS/issues/197). Automate routine operational maintenance where practical while leaving key custody, backup destinations, and incident decisions with the self-hoster. A [maintenance policy](docs/maintenance-policy.md) (supported releases, disclosure and patch handling, dependency maintenance, upgrade and rollback guidance, incident-response outline, self-hoster duties) is **merged** as documentation only. The #197 items it marks **planned** remain open: severity-based fix targets, a named maintenance owner and failure path, disposable upgrade/rollback drills, per-release evidence, and load-test evidence. Current [supported-version guidance](SECURITY.md#supported-versions) is pre-1.0 and does not promise an SLA.

### Product verification and public proof

Complete [#125](https://github.com/PennyATS/PennyATS/issues/125) across the full hiring cycle, then publish a reproducible matrix and screenshots. Follow-up issues cover [cross-browser and mobile #171](https://github.com/PennyATS/PennyATS/issues/171), [role-specific workflows #172](https://github.com/PennyATS/PennyATS/issues/172), [fresh-install and Docker #173](https://github.com/PennyATS/PennyATS/issues/173), [external service integrations #174](https://github.com/PennyATS/PennyATS/issues/174), and [demo video #175](https://github.com/PennyATS/PennyATS/issues/175). Host and verify a public demo and website before describing them as available; [#10](https://github.com/PennyATS/PennyATS/issues/10) remains a non-hosted demo implementation. Use synthetic data in public artifacts.

## 8. Candidate integrity

Parent: [#214](https://github.com/PennyATS/PennyATS/issues/214), under the umbrella [#113](https://github.com/PennyATS/PennyATS/issues/113). A native, privacy-conscious application integrity suite for self-hosted deployments. Findings are observations that need human review, never determinations of fraud, and nothing in this suite rejects a candidate or changes a hiring decision. The deterministic engine needs no AI key, paid API, or cloud service; AI and third-party verification are optional layers. No cross-organization matching, no shared blacklists, no unexplained risk scores. Design: [docs/integrity/architecture.md](docs/integrity/architecture.md).

- [#216](https://github.com/PennyATS/PennyATS/issues/216) Phase 0: audit, architecture proposal, this section. **Merged** ([#221](https://github.com/PennyATS/PennyATS/pull/221)).
- [#215](https://github.com/PennyATS/PennyATS/issues/215) Phase 1: native deterministic engine in `packages/integrity` (shared contact details, normalized profile URLs, possible duplicate records, identical document fingerprints, submission rate, email confirmation, configurable rules, API and MCP read). **Merged** ([#222](https://github.com/PennyATS/PennyATS/pull/222), [#223](https://github.com/PennyATS/PennyATS/pull/223), [#224](https://github.com/PennyATS/PennyATS/pull/224)).
- [#217](https://github.com/PennyATS/PennyATS/issues/217) Phase 2: Integrity tab on the candidate profile, review list, and local resume text analysis. **Merged** ([#225](https://github.com/PennyATS/PennyATS/pull/225), [#226](https://github.com/PennyATS/PennyATS/pull/226), [#227](https://github.com/PennyATS/PennyATS/pull/227)). Employment-date and claimed-experience checks are not built because PennyATS stores no structured data for them.
- [#218](https://github.com/PennyATS/PennyATS/issues/218) Phase 3: optional AI-assisted factual discrepancy analysis through the existing bring-your-own-key layer. **Planned.**
- [#220](https://github.com/PennyATS/PennyATS/issues/220) Phase 4: provider-neutral verification integrations, gated on legal research. **Planned.**
- [#219](https://github.com/PennyATS/PennyATS/issues/219) Phase 5: integrity analytics. **Planned.**

Builds on and must not duplicate: [#20](https://github.com/PennyATS/PennyATS/issues/20) CSV import (runs the same checks), [#71](https://github.com/PennyATS/PennyATS/issues/71) rejection reasons (a finding never sets one), [#97](https://github.com/PennyATS/PennyATS/issues/97) sensitive data permissions, [#117](https://github.com/PennyATS/PennyATS/issues/117) integration points, [#118](https://github.com/PennyATS/PennyATS/issues/118) encryption, [#119](https://github.com/PennyATS/PennyATS/issues/119) row-level security, [#122](https://github.com/PennyATS/PennyATS/issues/122) compliance, [#176](https://github.com/PennyATS/PennyATS/issues/176) production readiness, and [#180](https://github.com/PennyATS/PennyATS/issues/180) secure uploads.

## 9. Hire to Day 1: offers and onboarding

Parent: [#265](https://github.com/PennyATS/PennyATS/issues/265), under the umbrella [#113](https://github.com/PennyATS/PennyATS/issues/113). Ashby sells People Workflows and Greenhouse sells Greenhouse Onboarding as paid add-ons; PennyATS aims to match the everyday flow from offer to a new hire's first 90 days on the company's own Postgres. Today the pipeline ends at the final interview, and offers and e-signatures are only deferred ideas ([#21](https://github.com/PennyATS/PennyATS/issues/21)). Everything in this section is **planned** until its issue closes and its verification passes.

Flow: offer (draft, approve, send, sign) then hire record, onboarding plan, preboarding portal, Day 1, 30/60/90 goals, feedback and analytics. The hire record is the hinge: everything after the hire reads from it, and anything outside PennyATS (HRIS, IT tickets, payroll, Slack) is handed off through events, the API and MCP rather than rebuilt.

Principles for this suite:

- **Handoff over replacement.** PennyATS is not an HRIS. Payroll, benefits and tax forms stay in the HRIS.
- **Do not store what is not needed.** No SSN, bank details, government ID numbers or I-9 images. Link out or leave to the HRIS.
- **Everything is an API.** Anything doable in the onboarding UI is doable through REST and MCP, with scoped keys, read-only mode and confirmation for destructive actions.
- **Permissions and row-level security first.** New permissions go through `can(user, permission)`; every new table gets RLS and a restricted-role test.
- **No automatic consequences.** Nothing emails a new hire, creates an account elsewhere, or marks someone as started without a human-configured rule. AI is optional and off by default.
- **Honest legal posture.** E-signature and onboarding documents are described as software that helps, never as legal advice or certification ([#122](https://github.com/PennyATS/PennyATS/issues/122)).

| Phase | Issue | Depends on | Status |
|---|---|---|---|
| 0. Architecture, data model, permissions, design doc | [#267](https://github.com/PennyATS/PennyATS/issues/267) | none | **Merged** ([#279](https://github.com/PennyATS/PennyATS/pull/279)) |
| 1. Hired handoff: hire record, events, API, MCP | [#268](https://github.com/PennyATS/PennyATS/issues/268) | 0 | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278)): hire record, `onboarding_events`, hire API and MCP tools, hire webhooks, Hire details step. No plans, tasks, or emails yet |
| 2. Offers: templates, drafts, approvals, tracking | [#266](https://github.com/PennyATS/PennyATS/issues/266) | 0 | planned |
| 3. Native e-signatures | [#269](https://github.com/PennyATS/PennyATS/issues/269) | 2 | planned |
| 4. Onboarding plan templates and task engine | [#270](https://github.com/PennyATS/PennyATS/issues/270) | 1 | planned |
| 5. Task views, reminders, notifications | [#271](https://github.com/PennyATS/PennyATS/issues/271) | 4 | planned |
| 6. Preboarding portal for new hires | [#273](https://github.com/PennyATS/PennyATS/issues/273) | 1, 4 | planned |
| 7. Timed communications and welcome emails | [#272](https://github.com/PennyATS/PennyATS/issues/272) | 4 | planned |
| 8. HRIS, IT, payroll and Slack handoff recipes | [#275](https://github.com/PennyATS/PennyATS/issues/275) | 1 | in progress ([#281](https://github.com/PennyATS/PennyATS/pull/281): handoff contract, Gusto/BambooHR/Slack/Jira examples, webhook test-event button, and CSV/JSON export/import module; `/hires` route binding follows #268) |
| 9. Analytics, new-hire feedback, 30/60/90 goals | [#274](https://github.com/PennyATS/PennyATS/issues/274) | 4, 6 | planned |
| 10. Compliance, sensitive data, demo data, end-to-end proof | [#276](https://github.com/PennyATS/PennyATS/issues/276) | all | planned |

Build order: Phases 0 and 1 are the foundation. Phase 4 follows Phase 1. Phases 2 and 3 can run in parallel once the Phase 1 schema has merged. Only one agent should add a database migration at a time, to avoid Drizzle migration numbering conflicts.

The design for this suite (data model, permissions, event catalog, token design, security and privacy, open questions) is in [docs/onboarding/architecture.md](docs/onboarding/architecture.md). It is a proposal; nothing in it is built until its phase issue closes.

Out of scope for this suite: payroll, benefits administration, tax forms, background-check provider integrations (a later provider-neutral issue, gated on legal research like [#220](https://github.com/PennyATS/PennyATS/issues/220)), learning management and IT device management.

## 10. Keyboard-first navigation

Parent: [#249](https://github.com/PennyATS/PennyATS/issues/249), under the umbrella [#113](https://github.com/PennyATS/PennyATS/issues/113). Recruiters live in lists; a command palette and safe bulk actions make everyday hiring feel fast without copying another product's branding or code.

| Phase | Issue | Status |
|---|---|---|
| 1. Command palette (Ctrl/Cmd+K, permission-aware destinations, jobs, candidate search, shortcut sheet) | [#249](https://github.com/PennyATS/PennyATS/issues/249) Phase 1 | **Merged** ([#290](https://github.com/PennyATS/PennyATS/pull/290)) |
| 2. Bulk candidate actions (multi-select, tag/stage/reject/export, API and MCP) | [#249](https://github.com/PennyATS/PennyATS/issues/249) Phase 2 | planned (separate PR after Phase 1) |

## CI velocity (pre-launch)

[#295](https://github.com/PennyATS/PennyATS/issues/295) / [#301](https://github.com/PennyATS/PennyATS/issues/301): every PR runs the fast gate (typecheck, unit tests, build, dependency review, CodeQL, secret scan). Deep suites (Docker, demo, Playwright integration, restore) run nightly, on demand, or on ready PRs labelled `run-deep-ci` / `run-integration` — not on every push to `main`. Agents merge on the fast gate, do not auto-label deep CI, and do not babysit CI. See `AGENTS.md`.

## Already on the roadmap

- Access and administration: [#93](https://github.com/PennyATS/PennyATS/issues/93) to [#105](https://github.com/PennyATS/PennyATS/issues/105)
- Scheduling suite: [#43](https://github.com/PennyATS/PennyATS/issues/43)
- Before launch: [#8](https://github.com/PennyATS/PennyATS/issues/8), [#6](https://github.com/PennyATS/PennyATS/issues/6) (the public demo, #10, is in section 6)
- [Agency portal #24](https://github.com/PennyATS/PennyATS/issues/24) gives external firms access to assigned jobs and limited progress on their own submissions. Delivery order is [external identities and RLS #358](https://github.com/PennyATS/PennyATS/issues/358), [admin setup, fee terms and assigned jobs #359](https://github.com/PennyATS/PennyATS/issues/359), [submission and time-limited ownership #360](https://github.com/PennyATS/PennyATS/issues/360), then [progress tracking and end-to-end verification #361](https://github.com/PennyATS/PennyATS/issues/361).
- Proposals still to scope: sourcing extension [#26](https://github.com/PennyATS/PennyATS/issues/26), expanded analytics [#28](https://github.com/PennyATS/PennyATS/issues/28)

## For agents

- Before planning or proposing work, read this file and the linked issue.
- Create or update a GitHub issue for any new request, as `AGENTS.md` requires, and link it here when it changes the direction.
- Do not describe an item as shipped until its issue is closed and its verification passes.
- Move your issue to In Progress on the roadmap board as soon as you are assigned it, before writing code, and to Done when its pull request merges. Do not leave an issue in Todo while you work on it.

## Ranked candidate search (#250)

- [#250](https://github.com/PennyATS/PennyATS/issues/250): Phase 1 lexical relevance, explanations, sort control, REST/MCP parity and GIN-indexed search columns are implemented in [#287](https://github.com/PennyATS/PennyATS/pull/287). The original branch passed restricted-role integration and measured 266.7 ms median for the 10,000-candidate search in on-demand CI. See the PR for verification after rebasing. Phase 2 optional embeddings remains planned in a separate PR. No AI provider or pgvector is required for Phase 1.

## Talent pool rediscovery (#251)

- [#251](https://github.com/PennyATS/PennyATS/issues/251): Phase 1 deterministic talent pool rediscovery (no AI key required) reuses #250's GIN-indexed `search_vector` columns and adds per-job dismissals with RLS ([#259](https://github.com/PennyATS/PennyATS/issues/259), [#356](https://github.com/PennyATS/PennyATS/pull/356)), the Suspense-streamed **"Past candidates who may fit"** panel on the job page with URL filters, Silver medalists, idempotent Add/Dismiss/Undo, and bulk confirm ([#257](https://github.com/PennyATS/PennyATS/issues/257), [#363](https://github.com/PennyATS/PennyATS/pull/363)), read-only `GET /api/v1/jobs/{id}/rediscovery` and `suggest_past_candidates` MCP tool ([#256](https://github.com/PennyATS/PennyATS/issues/256), [#364](https://github.com/PennyATS/PennyATS/pull/364)), and the 10,000-candidate performance benchmark and compliance notes ([#258](https://github.com/PennyATS/PennyATS/issues/258)).
- [#365](https://github.com/PennyATS/PennyATS/issues/365): Phase 2 optional AI re-ranking with grounded excerpts behind `getAiFor` remains **planned**.
