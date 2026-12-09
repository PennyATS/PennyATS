# Production readiness: evidence and gaps

This is a starting inventory for [#176](https://github.com/PennyATS/PennyATS/issues/176), not a production certification or a promise of uptime. It records what the repository currently shows and what still needs implementation or an isolated deployment test. [The threat model](threat-model.md) and [security policy](../SECURITY.md) remain the source for threat assumptions and private vulnerability reporting. Do not put exploit details in public issues.

## Coordination

- [#122](https://github.com/PennyATS/PennyATS/issues/122) is closed. Its EEO isolation, request tracking, and [compliance guide](compliance.md) are existing work to preserve.
- [#125](https://github.com/PennyATS/PennyATS/issues/125) owns the hiring-cycle browser scenario, screenshots, and its coverage matrix. Security and recovery tests belong in their own files and PRs. Shared CI or documentation edits need coordination with that PR.
- [#157](https://github.com/PennyATS/PennyATS/issues/157) is closed; the nonce-based CSP extends the existing security headers. Review its behavior on supported deployment paths when the integrated suite runs.

## Sensitive data and recovery assets

| Data or asset | Why it needs protection | Current protection and decision to make |
| --- | --- | --- |
| Candidate contact details and searchable resume text | Identifies applicants and appears in search, exports, and integrations | Role/job access and RLS apply. Left plaintext at the app layer so search and export keep working; protect with host encryption (see [encryption.md](encryption.md)). |
| Resume and attachment bytes | Untrusted content and personal data on persistent storage | Sealed at rest before write (`paef1` envelopes). #180 still covers S3-compatible storage and orphan cleanup. |
| Interview notes, phone screens, scorecards, and compensation | Sensitive hiring decisions and pay information | Named permissions and RLS apply. Classified as not app-encrypted so reporting and review stay usable. |
| Voluntary EEO responses | Special-purpose, sensitive responses | Encrypted with rotatable field keys; kept out of hiring views, API, AI, and workspace transfer. |
| Sessions, reset tokens, API keys, OAuth tokens, and webhook secrets | Can grant access or act on connected systems | Session/reset/API tokens are hashed; recoverable secrets use versioned envelopes with optional `PENNYATS_SECRET_KEYS` rotation. |
| Database, uploads, configuration, keys, and exports | Together form the recoverable instance | Manual backup guidance exists. #177 must define a complete consistent set and verify restoration. |

## Capability matrix

“Implemented; verification pending” means code or a documented path exists, but this initiative has not completed an isolated end-to-end check. “Host/operator responsibility” identifies a deployment control that application code cannot supply by itself.

| Capability | Current state | Evidence and next check |
| --- | --- | --- |
| Named permissions and job-scoped access | Implemented; verification pending | `apps/web/src/lib/permissions.ts`, `apps/web/src/lib/auth.ts`, and `apps/web/tests/integration/security.spec.ts`; exercise role and job boundaries after new features. |
| PostgreSQL row-level security | Implemented; verification pending | [RLS guide](rls.md), `packages/db/migrations/0026_row_level_security.sql`, and `apps/web/tests/integration/rls.spec.ts`; check each new data table and restricted app-role run. |
| Security headers and Content Security Policy | Implemented; verification pending | `apps/web/src/middleware.ts`, `apps/web/next.config.ts`, [#157](https://github.com/PennyATS/PennyATS/issues/157), and the security suite. |
| Supply-chain release evidence | Implemented; verification pending | [Release verification](../SECURITY.md#verifying-a-release) and CI workflows; inspect an actual published release artifact. |
| Privacy tools and EEO isolation | Implemented; verification pending | `apps/web/src/lib/privacy.ts`, [compliance guide](compliance.md), and [#122](https://github.com/PennyATS/PennyATS/issues/122); rerun disposable-database isolation tests after encryption changes. |
| TLS in transit and database/disk encryption at rest | Host/operator responsibility | [Deployment guide](deploy.md#https-and-network-access) and [encryption.md](encryption.md#host-database-and-upload-encryption) document TLS plus volume encryption duties. |
| Selective candidate field encryption and key rotation | Implemented; verification pending | EEO fields, integration secrets, and upload bytes seal with rotatable keyrings ([encryption.md](encryption.md)). Contact details stay plaintext for search. [#118](https://github.com/PennyATS/PennyATS/issues/118). |
| MFA, session inventory, revocation controls, configurable expiry | Partially implemented; optional MFA verified | [#184](https://github.com/PennyATS/PennyATS/pull/184) session revocation and [#187](https://github.com/PennyATS/PennyATS/pull/187) optional TOTP/recovery codes are merged with green browser CI. Required MFA, password rules, and timeouts are implemented on a branch in [#234](https://github.com/PennyATS/PennyATS/issues/234) and verified locally; status becomes merged when its PR lands. |
| Upload validation and private downloads | Implemented; verification pending | `apps/web/src/lib/validation.ts`, `apps/web/src/lib/resume-content.ts`, `apps/web/src/lib/storage.ts`, and resume download route; retest every upload entry point after scanner changes. |
| Malware scanning and quarantine gating | Implemented; verification pending | Provider-neutral scanner and download gating in [#205](https://github.com/PennyATS/PennyATS/issues/205) / `apps/web/src/lib/malware-scan.ts`. |
| S3-compatible private uploads and orphan GC | Implemented; verification pending | `S3_*` backend in `s3-storage.ts` / `storage.ts`; `pnpm storage:gc`. Cross-instance upload throttling still open on [#180](https://github.com/PennyATS/PennyATS/issues/180). |
| Database connectivity health | Implemented; verification pending | `apps/web/src/app/api/health/route.ts` returns only `ok` and checks `select 1`; simulate failure without exposing infrastructure details. |
| Storage, scanner, backup, and job readiness/alerts | Implemented; verification pending | `/api/ready` checks database, storage, scanner, optional backup/job freshness ([operations-readiness.md](operations-readiness.md)). Structured security log sinks and pager integrations beyond HTTP probes remain open on [#179](https://github.com/PennyATS/PennyATS/issues/179). |
| Complete scheduled backup with verified restore | Portable set and synthetic drill merged; production operation planned | [#183](https://github.com/PennyATS/PennyATS/pull/183) added checksummed backup tooling and an isolated synthetic restore drill. [#177](https://github.com/PennyATS/PennyATS/issues/177) remains open for scheduling, encrypted off-host retention, alerts, provider runbooks, and measured RPO/RTO. |
| Integrated security and recovery evidence | Implemented; verification pending CI | [security-trust.md](security-trust.md), `security-recovery.spec.ts`, and sealed-upload restore drill for [#178](https://github.com/PennyATS/PennyATS/issues/178). |

## Dependencies and verification order

1. Extend [#118](https://github.com/PennyATS/PennyATS/issues/118) with a field inventory and key design before migrating data. Decide which fields must remain searchable, reportable, or exportable. Version ciphertext and test old-key reads, rotation, and lost-key limits.
2. Extend [#103](https://github.com/PennyATS/PennyATS/issues/103) without changing the permission model or blocking future SSO. Test MFA enrollment/recovery, revocation, password reset, and privilege boundaries with disposable accounts.
3. Implement [#180](https://github.com/PennyATS/PennyATS/issues/180) before downstream resume parsing or indexing depends on unscanned uploads. Test with synthetic files and EICAR only.
4. Implement [#177](https://github.com/PennyATS/PennyATS/issues/177) against a fresh isolated instance. Include database, upload bytes, schema/app version, configuration, and recoverable keys in a manifest; verify relationships and file hashes after restore. Measure RPO and RTO before publishing targets. Never automatically overwrite production.
5. Expose only safe operational signals from [#179](https://github.com/PennyATS/PennyATS/issues/179), then run [#178](https://github.com/PennyATS/PennyATS/issues/178) across the completed controls.

Each focused PR should record its test command, environment, CI result, and known limitation on its issue. Production operators must configure TLS, private database and storage access, encryption at rest, off-host encrypted backup destinations, key custody, retention, alerts, and restore drills for their own infrastructure. The application must remain usable without an external AI, scanner, key manager, or telemetry provider; where a configured safety check is required and unavailable, its failure behavior must be explicit.
