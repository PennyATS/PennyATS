# Security & Trust capability matrix

Evidence inventory for [#178](https://github.com/PennyATS/PennyATS/issues/178). This is not a certification, penetration-test report, or uptime promise. Claims below cite merged code and automated checks. Host/operator duties stay with the deployer. Hiring-cycle screenshots and demo video belong to [#125](https://github.com/PennyATS/PennyATS/issues/125); this matrix does not duplicate them.

Status labels: **implemented and verified** (merged code plus named automated check), **implemented awaiting verification** (merged, isolated check still open), **planned**, **hosting configuration**, **self-hoster responsibility**.

| Capability | Status | Evidence |
| --- | --- | --- |
| Named permissions and job-scoped access | Implemented and verified | `apps/web/src/lib/permissions.ts`; `apps/web/tests/integration/security.spec.ts` (T4), `api.spec.ts`, `sensitive-data.spec.ts` |
| PostgreSQL row-level security | Implemented and verified | [rls.md](rls.md); `rls.spec.ts`; CI runs the app under `APP_DATABASE_URL` |
| Security headers and CSP nonces | Implemented and verified | `security.spec.ts` (T1); middleware / Next config |
| Session cookie hardening and revocation | Implemented and verified | `security.spec.ts` (T3); [#184](https://github.com/PennyATS/PennyATS/pull/184) |
| Optional TOTP MFA and recovery codes | Implemented and verified | [#187](https://github.com/PennyATS/PennyATS/pull/187); `account-mfa.spec.ts` |
| Required org or role MFA with grace period, password policy (length and common-password check), idle/absolute timeouts | Implemented on a branch; verified by `account-security.test.ts` and `account-security-policy.spec.ts` on local Postgres (not yet in CI on `main`) | [#234](https://github.com/PennyATS/PennyATS/issues/234); [docs/account-security.md](account-security.md) lists what is not verified |
| Voluntary EEO field encryption + rotation | Implemented and verified | [encryption.md](encryption.md); `field-encryption.test.ts`; `zz-careers-apply.spec.ts` export/rekey path |
| Integration secret encryption + rotation | Implemented and verified | `secret-encryption.test.ts`; webhooks / calendar / scheduling callers; `pnpm secrets:reencrypt` |
| Upload bytes encrypted at rest | Implemented and verified | `file-encryption.test.ts`; `storage.put` seals before write; `pnpm files:reencrypt` |
| Host DB/volume encryption and TLS | Hosting configuration / self-hoster responsibility | [deploy.md](deploy.md#database-and-upload-encryption-at-rest), [encryption.md](encryption.md#host-database-and-upload-encryption) |
| Resume validation, malware scan, quarantine gating | Implemented and verified | `secure-uploads.spec.ts`; `malware-scan.test.ts`; [#206](https://github.com/PennyATS/PennyATS/pull/206). Portable S3 storage still [#180](https://github.com/PennyATS/PennyATS/issues/180) |
| Health / readiness probes | Implemented awaiting verification | `/api/health`, `/api/ready` ([#186](https://github.com/PennyATS/PennyATS/pull/186)); remaining scanner/backup/job signals in [#179](https://github.com/PennyATS/PennyATS/issues/179) |
| Portable backup pack + checksum verify | Implemented and verified | `backup-set.test.ts`; `pnpm backup:pack` / `backup:verify` |
| Isolated synthetic restore drill | Implemented and verified | `scripts/backup-restore-drill.sh`; `.github/workflows/backup-restore.yml` (PR, main, weekly) |
| Integrated authz + encryption + scan + backup evidence | Implemented and verified | This document; `security-recovery.spec.ts`; restore drill with sealed upload fixture |
| Independent penetration test | Planned | [#196](https://github.com/PennyATS/PennyATS/issues/196) |
| Long-term support / patch policy | Planned | [#197](https://github.com/PennyATS/PennyATS/issues/197) |

## How to re-run evidence

```bash
pnpm test
pnpm test:integration
bash scripts/backup-restore-drill.sh   # needs Docker
```

Record the commit SHA, commands, pass/fail, and environment on the issue when claiming a new capability. Do not describe unverified work as production ready.
