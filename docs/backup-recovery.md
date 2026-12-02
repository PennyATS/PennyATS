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

The next #177 PR must add scheduled production capture and failure alerts, test the latest real backup in an isolated environment, and document host-specific procedures for Compose, Render, Railway, and managed PostgreSQL. Keep the backup set and configuration portable across providers.
