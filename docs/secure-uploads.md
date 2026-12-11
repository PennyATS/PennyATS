# Resume upload security

Hardening for [#180](https://github.com/PennyATS/PennyATS/issues/180) and the malware-scan slice [#205](https://github.com/PennyATS/PennyATS/issues/205).

## Validation and private storage

Public applications, recruiter-added candidates, and profile resume replacement apply the 5 MB extension allowlist and check file signatures and basic content before storage. PDF requires a header and trailing EOF marker; legacy DOC requires its OLE signature; DOCX requires a ZIP container with Word document and content-type entries, bounded entry count and declared expansion, and no macro project entry; RTF requires an RTF header; TXT must be UTF-8 text without binary controls. A rejected file is not stored.

Resumes use random storage keys, remain in the private `STORAGE_DIR` volume, and are returned only after an access check with attachment and no-sniff headers. The download filename is reduced to a leaf name and stripped of control and bidirectional override characters. Operators must keep `STORAGE_DIR` on persistent private storage, include it in backups, restrict filesystem access, and enable encrypted disks or volumes on their host.

## Malware scanning (optional)

Scanning is **off by default**. The app stays usable with no scanner and no cloud dependency.

| `PENNYATS_MALWARE_SCANNER` | Behavior |
| --- | --- |
| unset / `off` | Mark uploads `skipped` and allow download. |
| `builtin` | Detect the synthetic [EICAR](https://www.eicar.org/) test signature only (for CI and local drills). |
| `command` | Run `PENNYATS_MALWARE_SCAN_COMMAND` with the temp file path as the only argument (for example `clamscan --no-summary`). Exit `0` = clean, `1` = infected, anything else = unavailable. |

When the configured scanner cannot run:

- `PENNYATS_MALWARE_SCAN_ON_UNAVAILABLE=fail-open` (default): status `skipped`, download allowed.
- `PENNYATS_MALWARE_SCAN_ON_UNAVAILABLE=fail-closed`: status `failed`, download blocked.

Statuses live on the candidate row (`resume_scan_status`, `resume_scanned_at`). Download and further processing — including [local resume parsing](resume-parsing.md) — refuse `quarantined` and `failed` files and record `resume_download_denied` in the audit log. Quarantine and scan-failure events record `resume_scan_quarantined` / `resume_scan_failed` without file bytes. Legacy rows with a null status remain downloadable.

## Portable private storage

Local disk is the default (`STORAGE_DIR`). For an S3-compatible private bucket (MinIO, Cloudflare R2, Garage, AWS S3), set:

```text
S3_ENDPOINT=https://minio.example.com
S3_BUCKET=pennyats-uploads
S3_REGION=us-east-1
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_FORCE_PATH_STYLE=true
```

When those four required values are present, the app uses the bucket instead of `STORAGE_DIR`. Objects are still sealed with the file encryption keyring before upload. Keep the bucket **private** (block public ACLs/policies), restrict IAM to the app credentials, enable provider encryption at rest, and include the bucket in backup/export procedures. Path-style addressing is the default (`S3_FORCE_PATH_STYLE=false` for virtual-hosted-style endpoints that require it).

## Orphan cleanup

Replaced resumes and branding logos leave unreferenced objects. Dry-run, then delete:

```bash
pnpm storage:gc
pnpm storage:gc --apply
```

The command lists storage keys and removes those not referenced by `candidates.resume_key` or careers branding `logoKey`. Quarantined files stay until the candidate row is updated or deleted. Candidate delete already removes the referenced object; backups retain older copies until they expire.

These checks identify obvious format spoofing, malformed containers, and (when configured) scanner verdicts; they do **not** guarantee a file is safe. Cross-instance upload throttling remains open in #180. Treat every downloaded resume as untrusted and use endpoint protection before opening it.
