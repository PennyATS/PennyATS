# Operational health endpoints

This is the first provider-neutral readiness slice under [#179](https://github.com/PennyATS/PennyATS/issues/179). Use `GET /api/live` for process liveness. Use `GET /api/ready` for readiness: it checks a database query and a private storage write/read/delete round trip. It returns HTTP 200 when both succeed and 503 when either fails. Its response contains only component names and booleans; exception text, addresses, file paths, secrets, and candidate data are never returned. Set a short timeout and alert on repeated 503 responses in the operator's monitoring system.

`GET /api/health` remains a database-only compatibility endpoint for existing deployment checks. Point new traffic routing or startup gates at `/api/ready` after ensuring the configured `STORAGE_DIR` is mounted and writable. A successful storage probe checks current access, not persistence across redeploys or whether the right volume is mounted. Test that separately by uploading a synthetic resume, redeploying, and downloading it.

This slice does not report scanner availability, backup age/integrity, or background-job progress. Those depend on scanner and scheduled-backup implementation in #180 and #177 and remain open in #179. No external telemetry service is required by these endpoints.
