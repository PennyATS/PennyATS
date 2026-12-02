# Encryption at rest and key custody

This documents application-level encryption for [#118](https://github.com/PennyATS/PennyATS/issues/118) and the host controls operators must still configure. Ciphertext alone is not a substitute for TLS, access control, or backups.

## Classification

| Data | App-level encryption | Notes |
| --- | --- | --- |
| Voluntary EEO gender and race/ethnicity | Yes (`pae1.` envelopes) | Bound to candidate id and field name. Excluded from hiring views, public API, AI, and workspace transfer. |
| Webhook signing secrets | Yes (`pas1.` envelopes; legacy three-part still readable) | Recoverable so deliveries can be signed. |
| Google Calendar refresh tokens | Yes (`pas1.` envelopes; legacy readable) | Bound to the connecting user id on new seals. |
| Scheduling mail bodies | Yes (`pas1.` envelopes; legacy readable) | Recoverable for send retries. |
| TOTP MFA secrets | Yes (`pam1.` envelopes) | See [account security](account-security.md). |
| Resume and branding upload bytes | Yes (`paef1` binary envelopes) | Sealed before write to `STORAGE_DIR`; callers receive plaintext. |
| Candidate email, phone, name, notes, scorecards, searchable resume text | No | Kept searchable and exportable under role/job access and RLS. Protect with host disk/volume encryption and access control. |
| Session tokens, password reset tokens, API keys | Hashed, not encrypted | Not recoverable by design. |
| Database pages and disk volumes | Host/operator | See [deployment guide](deploy.md#database-and-upload-encryption-at-rest). |

Authorized individual candidate access export decrypts EEO answers. Retention purge and candidate delete still remove encrypted rows and sealed upload objects. Losing an encryption key makes the matching ciphertext unrecoverable from the database or uploads alone.

## Host database and upload encryption

PennyATS does not encrypt PostgreSQL pages or the host filesystem. Operators must:

1. Terminate TLS at a reverse proxy and keep Postgres off the public internet ([HTTPS guidance](deploy.md#https-and-network-access)).
2. Enable disk or volume encryption for the Postgres data directory and the uploads volume (or managed “encryption at rest” on the provider).
3. Restrict OS and cloud IAM access to those volumes, backups, and secret files.
4. Store `AUTH_SECRET` and optional keyrings outside the database, backed up separately, and never in git.

Compose named volumes (`pennyats_pgdata`, `pennyats_uploads`) inherit whatever encryption the Docker host provides. Managed Postgres and object storage usually expose a provider toggle; turn it on and record who holds the provider keys.

## Application keyrings

With no extra configuration, each feature derives a domain-separated key from the required random `AUTH_SECRET` and labels it `auth1`. Keep `AUTH_SECRET` backed up and stable.

For independently rotatable keys:

```text
PENNYATS_FIELD_KEYS=key2026=<32 random bytes encoded as base64url>
PENNYATS_FIELD_ACTIVE_KEY=key2026

PENNYATS_SECRET_KEYS=sec2026=<32 random bytes encoded as base64url>
PENNYATS_SECRET_ACTIVE_KEY=sec2026

PENNYATS_FILE_KEYS=file2026=<32 random bytes encoded as base64url>
PENNYATS_FILE_ACTIVE_KEY=file2026

PENNYATS_MFA_KEYS=mfa2026=<32 random bytes encoded as base64url>
PENNYATS_MFA_ACTIVE_KEY=mfa2026
```

Each value is a comma-separated list of `id=key` entries. IDs use lowercase letters, digits, underscores, and hyphens and may not be `auth1`. Generate 32 random bytes with a trusted tool; do not copy example values, commit keys, or put them in logs. Store them in a secret manager or protected environment file. The active ID must appear in the list. Prior IDs stay until every row or file using them has been re-encrypted and verified, and until retained backups that need them have expired or remain paired with a key backup. Key material is not stored in PostgreSQL.

If a key for an encrypted value is lost, restore the matching key backup. Do not treat changing `AUTH_SECRET` as recovery for dedicated keyrings. Losing `AUTH_SECRET` breaks default-key ciphertext for fields, secrets, files, and MFA.

## Rotation

Take a complete encrypted backup, pause application writes, then run the matching command. Each prints counts only:

```bash
pnpm fields:reencrypt
pnpm fields:reencrypt --apply
pnpm fields:reencrypt

pnpm secrets:reencrypt
pnpm secrets:reencrypt --apply
pnpm secrets:reencrypt

pnpm files:reencrypt
pnpm files:reencrypt --apply
pnpm files:reencrypt
```

The first and last runs are read-only. The last run should report zero items needing re-encryption. Spot-check a synthetic candidate export, a webhook delivery, and a resume download. Commands validate ciphertext authentication and can be rerun after interruption. Never run them with real candidate data in a shared development environment.

To rotate a dedicated key, add the new key beside every old key, set the active key on every app and script process, deploy, back up, pause writes, and re-encrypt. Before removing an old key from live configuration, verify nothing still needs re-encryption and that retained backups either expired or keep that key available for restore.

## Limits

- Search and reports continue to use plaintext contact details and notes; encrypting those without blind indexes would break hiring workflows.
- Resume malware scanning and content checks run on plaintext bytes in memory before sealing to disk.
- Host encryption, TLS, key custody, and off-host encrypted backups remain operator duties. Application encryption does not certify a deployment.
