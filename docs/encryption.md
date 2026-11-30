# Field encryption and key custody

This documents the first application-level encryption slice in [#118](https://github.com/PennyATS/PennyATS/issues/118). Voluntary EEO gender and race/ethnicity answers are sealed with AES-256-GCM before storage. Each value has a random nonce, a key ID, and authenticated context for its candidate and field. An authorized individual candidate access export decrypts the answers; hiring views, the public API, AI requests, and workspace transfer still exclude them. Other candidate contact details, searchable resume text, notes, resume files, and the database as a whole are **not** encrypted by this feature. Database and volume encryption at rest remain the host operator's responsibility.

## Keys

With no new configuration, field encryption derives a separate key from the required random `AUTH_SECRET` and identifies it as `auth1`. Keep `AUTH_SECRET` backed up and stable: it also protects existing calendar, webhook, and scheduling secrets. For an independently rotatable field key, set:

```text
PENNYATS_FIELD_KEYS=key2026=<32 random bytes encoded as base64url>
PENNYATS_FIELD_ACTIVE_KEY=key2026
```

The first value is a comma-separated list of `id=key` entries. IDs use lowercase letters, digits, underscores, and hyphens and may not be `auth1`. Generate 32 random bytes with a trusted system tool; do not copy the example value, commit keys, or put them in logs. Store them in a secret manager or a protected environment file, restrict operator access, and back them up separately from the database and upload storage. The active ID must appear in the list. Prior IDs stay in the list until every row using them has been re-encrypted and verified. Key material is not stored in PostgreSQL. An external key manager is a future option, not a current integration.

If a key for an encrypted value is lost, that value cannot be recovered from the database or a backup alone. Restore the matching key backup; do not treat changing `AUTH_SECRET` as a recovery method. Losing `AUTH_SECRET` can also break the other encrypted integration secrets described in [the deployment guide](deploy.md).

## Existing records and rotation

The access-export reader accepts legacy plaintext EEO rows so upgrades remain readable, but those rows remain plaintext on disk until migrated. Take a complete encrypted backup, pause application writes, and run the command below with the database owner connection. It prints counts only, never answer values:

```bash
pnpm fields:reencrypt
pnpm fields:reencrypt --apply
pnpm fields:reencrypt
```

The first and last runs are read-only. The last run should report zero rows needing re-encryption. Check a synthetic candidate's authorized access export and inspect a raw test row to confirm it starts with `pae1.`. The command validates ciphertext authentication and can be rerun after interruption. Never run it with real candidate data in a development or test environment.

To rotate a dedicated key, add the new key alongside every old key, set `PENNYATS_FIELD_ACTIVE_KEY` to the new ID on every app and script process, deploy, take a backup, pause writes, and repeat the re-encryption sequence. Retain old keys in backup sets needed for recovery. Before removing an old key from live configuration, verify that no live row needs re-encryption and that the oldest retained backup using that key has expired or has its key available for restore. The `auth1` fallback still depends on the original `AUTH_SECRET`; rotating that secret requires separate migration of existing calendar, webhook, and scheduling secrets and is not covered here.

Ciphertext is versioned and tied to the candidate ID and field name. Copying ciphertext to another candidate or field, changing bytes, using the wrong key, or encountering an unknown format causes decryption to fail. An operator should treat such a failure as a key/configuration or data-integrity incident and restore from a verified backup rather than overwriting the affected value.
