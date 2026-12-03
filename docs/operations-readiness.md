# Operational readiness signals

Provider-neutral liveness and readiness for [#179](https://github.com/PennyATS/PennyATS/issues/179). Responses are booleans only: no paths, hostnames, credentials, queue depths, or candidate data.

## Endpoints

| Path | Purpose |
| --- | --- |
| `GET /api/live` | Process liveness (`{ ok: true }`). |
| `GET /api/ready` | Dependency readiness. HTTP 200 when every check is true, otherwise 503. |
| `GET /api/health` | Existing database ping that returns only `{ ok: true/false }`. |

`/api/ready` body:

```json
{
  "ok": true,
  "checks": {
    "database": true,
    "storage": true,
    "scanner": true,
    "backup": true,
    "jobs": true
  }
}
```

## Checks

- **database**: `select 1` through the app database connection.
- **storage**: private write/read/delete probe on the configured local or S3 backend.
- **scanner**: `off` / `builtin` always pass. `command` mode requires `PENNYATS_MALWARE_SCAN_COMMAND`; missing absolute binaries fail only when `PENNYATS_MALWARE_SCAN_ON_UNAVAILABLE=fail-closed`.
- **backup**: optional. When `PENNYATS_BACKUP_MAX_AGE_HOURS` is set, `PENNYATS_BACKUP_STATUS_FILE` must show a success newer than that age and the latest run must not have failed. `pnpm backup:capture` writes the JSON status (see [backup recovery](backup-recovery.md)); a file holding one ISO timestamp is still accepted, and `pnpm backup:verify` refreshes it only in that legacy form. Set `PENNYATS_BACKUP_VERIFY_MAX_AGE_HOURS` to also require a recent `pnpm backup:restore-check`.
- **jobs**: optional. When `PENNYATS_JOBS_MAX_AGE_HOURS` is set, `PENNYATS_JOBS_STATUS_FILE` must be fresh. `pnpm webhooks:deliver` refreshes the file when configured. Point other cron scripts at the same file if you want a shared heartbeat.

Unset age limits leave backup/jobs checks green so single-node demos stay simple.

## Wiring alerts

Point your monitor at `/api/ready` and alert on non-200. Examples:

- **Compose / host cron**: `curl -fsS https://ats.example.com/api/ready >/dev/null`
- **Render / Railway**: use the platform HTTP health check on `/api/ready` (or `/api/live` for restarts only)
- **Customer Prometheus/Blackbox**: probe `/api/ready` and page on failure

No external telemetry agent is required. Keep alert payloads free of response bodies if your notifier might forward them to a shared channel; the JSON already omits secrets, but operators should still avoid pasting production URLs with credentials into tickets.

Schedule `pnpm backup:pack` / `pnpm backup:verify`, `pnpm webhooks:deliver`, and `pnpm privacy:purge` on the host. After verify and webhook delivery succeed, readiness can enforce freshness via the status files above.
