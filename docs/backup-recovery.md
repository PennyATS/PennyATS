# Backup sets and isolated recovery

This is the first portable backup-set slice for [#177](https://github.com/PennyATS/PennyATS/issues/177). It packages a PostgreSQL custom-format dump, an upload archive, and an operator-encrypted configuration/secrets artifact with a SHA-256 manifest. The package and verifier detect missing, extra, or changed files. A weekly CI drill restores a set with synthetic PennyATS records into a separate PostgreSQL container and checks record relationships, an upload, and sealed configuration. This **does not** schedule production backups, encrypt the dump or upload archive, prove a production backup can restore, or establish an RPO/RTO. Those steps remain open in #177.

## What belongs in one recovery set

- `database.dump`: a consistent `pg_dump -Fc` of the PennyATS database, including migrations and relationships.
- `uploads.tar.gz`: every resume and attachment from the configured persistent storage path.
- `config.sealed`: an already encrypted copy of the runtime configuration, integration settings, `AUTH_SECRET`, any field encryption keys, and other secrets needed to decrypt restored records and reconnect services. Keep the decryption key outside the backup set.
- `manifest.json`: creation time, application revision or package version, the latest migration bundled with the code, byte lengths, and SHA-256 hashes. The migration field describes the **code** used to create the set; it is not proof that the source database applied it.

The pack command requires all three inputs and refuses to overwrite an existing output directory. It accepts a configuration artifact ending in `.age`, `.gpg`, or `.enc`, but cannot prove that the artifact is actually encrypted. Verify that with the tool that produced it. The resulting directory still contains plaintext database and upload copies: stage it on protected storage, transfer it only to an encrypted backup destination, restrict access, and remove temporary source files according to your retention policy. Encrypt off-host copies and back up their decryption keys separately.

## Capture and verify

Pause application writes, including public applications and background jobs, before capturing the database and uploads. Without a write pause or a tested snapshot protocol, the two cannot be assumed to describe the same point in time. The [Compose deployment guide](deploy.md#persistent-data-and-backups) shows how to create the dump and upload archive; managed PostgreSQL operators can use equivalent `pg_dump -Fc` and storage export commands. Use a `pg_dump` client compatible with the server version.

```bash
# Inputs are created by pg_dump, the upload archive command, and your secret manager.
pnpm backup:pack --db pennyats.dump --uploads pennyats-uploads.tar.gz --sealed-config config.age --out backup-2026-11-30
pnpm backup:verify backup-2026-11-30
```

Set `PENNYATS_REVISION` to the deployed commit SHA before packing if available; otherwise the manifest records the package version with a `package:` prefix. The verifier checks every component without reading candidate data or needing database credentials. A matching checksum proves that the files have not changed since packaging; it does not prove the original dump, archive, or configuration was valid. Monitor the last successful capture, last verification, backup age, and failures in your scheduler. Retain and expire sets according to the organization's data-retention policy; deleting a candidate from the live app does not erase older backups.

## Restore drill

Use only synthetic candidate data for automated or development drills. Choose a fresh isolated database and empty uploads directory, never a production destination. Verify the set first; separately inspect the PostgreSQL dump with `pg_restore --list` and the upload archive with `tar -tzf`. Decrypt `config.sealed` into a protected temporary location using its matching key. Recreate the deployment at the manifest's application revision, restore the dump with `pg_restore --no-owner --no-acl` into the empty database, and extract uploads into its empty private storage path. Keep restored services disconnected from real email, webhooks, calendars, and AI providers while testing.

Verify candidate/application/interview/scorecard counts and relationships, download several synthetic resumes with authorized accounts, confirm unauthorized downloads fail, check an access export and any encrypted fields with the restored keys, and run application health checks. Record elapsed restore time and the age of the chosen set. Only publish RPO/RTO objectives after repeated measured drills on each supported deployment configuration. Never automate a restore over a production database.

The synthetic drill can also be run locally with Docker, pnpm, and OpenSSL: `bash scripts/backup-restore-drill.sh`. It uses only generated test data, packs an app-sealed upload fixture (`paef1`), restores into a fresh container, decrypts with the drill `AUTH_SECRET`, and deletes its containers and temporary files when done. CI runs it on pull requests, main pushes, and weekly. It does not check a production backup or browser download permissions; those live in `security-recovery.spec.ts` and the security suite.

## Scheduled capture, encryption, and retention (#177, second slice)

`pnpm backup:capture` does the whole job in one command, so a scheduler can run it unattended. It takes a `pg_dump -Fc`, archives local uploads, seals the configuration secrets, builds and verifies the checksummed set above, packs it into one tar, encrypts the whole archive (AES-256-GCM in 1 MiB authenticated chunks, so edits, reordering, and truncation are detected), writes it to an off-host destination, applies retention, and records the result in a status file. It never restores anything and never writes to the production database.

Required environment:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Database to dump. Passed to `pg_dump` through `PG*` variables so the password is not in the process list. |
| `PENNYATS_BACKUP_KEY` | 32 random bytes, base64url (`openssl rand -base64 32 \| tr '+/' '-_' \| tr -d '=
'`). **Keep it off the database host and back it up separately. A backup without its key cannot be opened.** |
| `PENNYATS_BACKUP_STATUS_FILE` | JSON status read by `/api/ready` (see [operations readiness](operations-readiness.md)). |
| `PENNYATS_BACKUP_DEST_DIR` and/or `PENNYATS_BACKUP_UPLOAD_COMMAND` | Where the encrypted archive goes. The directory can be any mounted or synced path on another host. The command runs with `PENNYATS_BACKUP_FILE` set to the archive, for example `rclone copyto "$PENNYATS_BACKUP_FILE" remote:bucket/$(basename "$PENNYATS_BACKUP_FILE")` or `aws s3 cp`. The command is yours; PennyATS does not ship cloud SDKs. At least one is required. |

Optional: `PENNYATS_BACKUP_ALERT_WEBHOOK` (a JSON POST on failure), `PENNYATS_BACKUP_KEEP_DAILY` / `_WEEKLY` / `_MONTHLY` (defaults 7, 4, 6), `PENNYATS_BACKUP_CONFIG_VARS` (extra variable names to seal), `PENNYATS_PG_DUMP` (path to a matching `pg_dump`), `STORAGE_DIR`.

Behavior worth knowing:

- **Consistency without a write pause.** The dump runs first and the uploads archive second. Every file the dump references already existed when the dump began, so it is in the archive unless someone permanently deleted it in between. The restore check counts referenced uploads missing from the archive and warns. Files uploaded after the dump are extra and harmless (`pnpm storage:gc` can remove orphans). This is a documented trade-off, not an atomic snapshot; for a stricter point in time, use a storage or database snapshot.
- **What is sealed.** `config.sealed` holds `AUTH_SECRET` and the field, file, secret, and MFA keyrings, plus AI, SMTP, and S3 settings that are set. Without those keys, restored sealed data (resumes, EEO answers, integration secrets, MFA secrets) cannot be read.
- **Retention** applies only to a destination directory: the newest backup of each of the last N days, ISO weeks, and months is kept, and the single newest backup is never removed. Files that are not backup archives are never touched. For `UPLOAD_COMMAND` destinations, set a lifecycle rule on the bucket. Deleting a candidate from the live app does not erase older backups.
- **Uploads in S3-compatible storage** are not archived by this command, and it refuses to run in that mode with a message. Protect the bucket with the provider's versioning or replication and keep its credentials in the sealed configuration.
- **Failures** write `lastFailureAt` and a short `lastFailureCode` to the status file, exit non-zero, and POST `{ event, code, at, text }` to the alert webhook. The payload never contains paths, host names, error text, or candidate data. `/api/ready` reports `backup: false` when the latest run failed or the last success is older than `PENNYATS_BACKUP_MAX_AGE_HOURS`.

Example cron entry (daily at 03:15, from the repository root):

```text
15 3 * * * cd /opt/pennyats && pnpm backup:capture >> /var/log/pennyats-backup.log 2>&1
```

## Opening and restore-checking a real backup

`pnpm backup:open <archive.tar.enc> --out <new-directory>` decrypts and unpacks an archive and verifies its checksums. It refuses an existing output directory.

`pnpm backup:restore-check --restore-url postgres://.../pennyats_restore --dir <backup directory>` restores the newest archive (or `--archive <file>`) into an isolated database and checks it. The target must be empty, its name must end in `_restore` or `_test`, and it must not be the live database; the command refuses otherwise. It verifies checksums, restores with `pg_restore --exit-on-error`, checks for broken application relationships, compares applied migrations to the code, counts referenced resumes present in the uploads archive, and prints counts only. On success it records `lastVerifiedRestoreAt` in the status file. Set `PENNYATS_BACKUP_VERIFY_MAX_AGE_HOURS` to make `/api/ready` fail when restores have not been verified recently, and schedule the check (for example weekly) against a throwaway database. Use `PENNYATS_PG_RESTORE` to point at a `pg_restore` matching your server version.

CI runs this whole path on every pull request against synthetic data: capture, an encrypted archive with no plaintext, rejection of a flipped byte and of a wrong key, an isolated restore check, and refusal to restore into the live database (`scripts/backup-restore-drill.sh`).

## Still open in #177

Measured RPO/RTO on each supported deployment, provider-specific runbooks (Compose, Render, Railway, managed PostgreSQL), a timed restore of a real production-sized backup, and an upload-archive path for S3-compatible storage. Do not publish recovery objectives until they are measured.
