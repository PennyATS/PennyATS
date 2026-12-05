# Hire handoffs: HRIS, IT, identity, and chat recipes

Tracking: [#275](https://github.com/PennyATS/PennyATS/issues/275), Phase 8 of [#265](https://github.com/PennyATS/PennyATS/issues/265).

Status note (following [ROADMAP.md](../../ROADMAP.md) section 7): Phase 1 (`/api/v1/hires`, the `hires:read` scope, and live `hire.*` webhook emissions, [#268](https://github.com/PennyATS/PennyATS/issues/268)) is **merged** in [#278](https://github.com/PennyATS/PennyATS/pull/278). The reference scripts in `examples/`, the **Send test** webhook button in **Settings > API and webhooks**, and the CSV/JSON hire export and import serializer (`apps/web/src/lib/new-hire/handoff-files.ts`) are implemented in [#281](https://github.com/PennyATS/PennyATS/pull/281); wiring the `/hires` page export/import buttons and HTTP endpoints remains **planned** on `#275`.

PennyATS is an applicant tracking and new-hire onboarding coordinator, not an HRIS, payroll engine, or identity provider. When a candidate is hired, PennyATS records the hire logistics once and hands the hire off to the systems that own payroll, tax forms, accounts, hardware, and team chat.

## Privacy and credential rules

1. **No sensitive HRIS or tax fields in PennyATS.** Social Security numbers, tax withholding elections, bank routing/account numbers, government ID numbers, and I-9 document images are never collected, stored, imported, or emitted by PennyATS. Your HRIS collects them directly from the new hire during self-onboarding.
2. **Thin webhook payloads.** Webhook events carry identifiers, status values, start dates, and field-name change lists only — never names, personal emails, phone numbers, department/location free text, compensation, or staff cancellation notes. Receivers fetch `GET /api/v1/hires/{hire_id}` using their own scoped API key.
3. **Compensation is never included in hire webhooks or CSV/JSON exports.** Consistent with [`docs/onboarding/architecture.md`](architecture.md), neither `GET /api/v1/hires`, `hire.*` webhooks, nor hire CSV/JSON exports carry salary, bonus, or equity.
4. **No third-party HRIS or directory credentials in PennyATS.** Gusto, BambooHR, Slack, Jira, Google Workspace, and Microsoft 365 tokens live in the environment of your receiving integration or workflow runner, never in PennyATS. PennyATS stores only the outgoing webhook's HMAC signing secret (sealed with `secret-encryption` from [#118](https://github.com/PennyATS/PennyATS/issues/118)).

---

## Event and payload contract (`1.0.0`)

Onboarding handoff payloads follow the same semantic versioning policy as the [open data format](../schema/README.md) ([#114](https://github.com/PennyATS/PennyATS/issues/114)):

- **Minor revisions (`1.x.0`)** may add optional fields to `data` or `Hire`, or add new event names. Receivers must ignore unknown fields and unknown event types.
- **Breaking changes (`2.0.0`)** — removing, renaming, or changing the type of an existing field — require a major version bump.
- Live API routes and `x-webhooks` entries are machine-checked against [`docs/api/openapi.json`](../api/openapi.json) (`apps/web/src/lib/new-hire/handoff-contract.test.ts`).

### Webhook envelope

Every webhook `POST` sends:

- `PennyATS-Event`: event name (for example `hire.created`)
- `PennyATS-Event-Id`: UUID matching `body.id` (use this to deduplicate retries)
- `PennyATS-Delivery`: UUID of this delivery attempt
- `PennyATS-Signature`: `t=<unix_seconds>,v1=<hex_hmac_sha256_of_"<t>.<body>">`

```json
{
  "id": "d290f1ee-6c54-4b01-90e6-d701748f0851",
  "type": "hire.created",
  "created_at": "2026-12-05T01:00:00.000Z",
  "data": {
    "hire_id": "11111111-2222-3333-4444-555555555555",
    "application_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "candidate_id": "22222222-3333-4444-5555-666666666666",
    "job_id": "33333333-4444-5555-6666-777777777777",
    "status": "pending",
    "start_date": "2027-02-01",
    "manager_id": "44444444-5555-6666-7777-888888888888",
    "missing_fields": [],
    "source": "hired"
  }
}
```

Use **Send test** next to any active webhook in **Settings > API and webhooks** (with `hire.created` selected by default) to deliver a signed synthetic `hire.created` event (`data.test: true` with all-zero synthetic UUIDs) and verify your receiver's signature handling before hiring a real candidate. Receivers that act on live hires ignore events where `data.test === true`.

### Onboarding webhook events

| Event | Status | `data` fields |
| --- | --- | --- |
| `hire.created` | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278), [#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `application_id`, `candidate_id`, `job_id`, `status`, `hire_type`, `start_date`, `manager_user_id`, `department`, `work_arrangement`, optional `test` (`true` on synthetic test deliveries) |
| `hire.updated` | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278), [#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `changed` (array of changed field names), `start_date`, `manager_user_id`, optional `previous_start_date` |
| `hire.started` | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278), [#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `application_id`, `job_id`, `start_date`, `started_at`, `via` (`user`, `rule`, `api`) |
| `hire.completed` | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278), [#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `application_id`, `job_id`, `completed_at` |
| `hire.no_show` | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278), [#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `application_id`, `job_id`, `start_date` |
| `hire.cancelled` | **Merged** ([#278](https://github.com/PennyATS/PennyATS/pull/278), [#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `application_id`, `candidate_id`, `job_id`, `reason_code`. Staff cancellation notes (`cancel_note`) are never included |
| `onboarding.task.completed` | **Planned** (Phase 4, [#270](https://github.com/PennyATS/PennyATS/issues/270)) | `task_id`, `plan_id`, `hire_id`, `job_id`, `kind`, `completed_by_type`, `completed_by_user_id`, `completed_at` |
| `onboarding.plan.completed` | **Planned** (Phase 4, [#270](https://github.com/PennyATS/PennyATS/issues/270)) | `plan_id`, `hire_id`, `job_id`, `tasks_total`, `tasks_completed`, `tasks_skipped` |

---

## Reference integrations in `examples/`

Each script uses only Node's built-in `fetch` and `crypto`, runs in both webhook mode and one-shot/sweep mode (once Phase 1 `#268` is merged for live `/api/v1/hires` calls, and immediately against **Send test** synthetic webhooks), and is covered by mocked provider API tests (`pnpm --filter @pennyats/examples test`):

- **HRIS (Gusto and BambooHR):** [`examples/hris/`](../../examples/hris/README.md) — creates an employee via `POST /v1/companies/{company_id}/employees` (Gusto, with `self_onboarding: true`) or `POST /api/gateway.php/{domain}/v1/employees/` (BambooHR), skipping existing employees by email.
- **Slack channel announcement and welcome thread:** [`examples/slack/`](../../examples/slack/README.md) — posts to a channel with `chat.postMessage` and replies in-thread (`thread_ts`) using only `hires:read`.
- **IT provisioning ticket (generic helpdesk webhook and Jira Cloud):** [`examples/it-ticket/`](../../examples/it-ticket/README.md) — posts an idempotent provisioning request (and cancellation notice on `hire.cancelled`) or creates a Jira Cloud REST v3 Task with JQL deduplication.

---

## Identity recipes: Google Workspace and Microsoft 365 (documented only)

Directory admin tokens carry full tenant control, so PennyATS never stores them or ships an in-app connector. Run a small webhook receiver in your own cloud function, CI runner, or internal service using the recipes below, and require human confirmation before activating accounts.

### Google Workspace (Admin SDK Directory API)

1. In Google Cloud Console, create a service account or OAuth client restricted to the `https://www.googleapis.com/auth/admin.directory.user` scope and assign a custom Google Workspace admin role with **Users > Create** and **Users > Read** only (never Super Admin).
2. Once Phase 1 ([#268](https://github.com/PennyATS/PennyATS/issues/268)) is deployed, create a PennyATS API key with `hires:read` only, and subscribe a webhook to `hire.created` and `hire.cancelled`.
3. On `hire.created` (ignoring `data.test === true`), fetch `GET /api/v1/hires/{hire_id}` and create the user in a staging organizational unit with `changePasswordAtNextLogin: true`:

```http
POST https://admin.googleapis.com/admin/directory/v1/users
Authorization: Bearer <google-directory-access-token>
Content-Type: application/json

{
  "primaryEmail": "maya.patel@yourcompany.com",
  "name": {
    "givenName": "Maya",
    "familyName": "Patel"
  },
  "password": "<generated-random-temporary-password>",
  "changePasswordAtNextLogin": true,
  "orgUnitPath": "/Preboarding",
  "organizations": [
    {
      "title": "Founding Product Engineer",
      "department": "Engineering",
      "primary": true
    }
  ],
  "externalIds": [
    { "type": "organization", "value": "pennyats:11111111-2222-3333-4444-555555555555" }
  ]
}
```

4. Deliver the temporary sign-in instructions through your IT helpdesk or to the hiring manager — never store the temporary password in PennyATS.
5. On `hire.cancelled`, look up the user by `externalId` and set `"suspended": true` via `PUT /admin/directory/v1/users/{userKey}` if the person had not started.

### Microsoft 365 / Microsoft Entra ID (Microsoft Graph v1.0)

1. Register an Entra application in your tenant with the `User.ReadWrite.All` application permission (or a narrower Administrative Unit role) and store its client credentials in your runner's secret manager.
2. On `hire.created` (once `#268` is deployed), fetch `GET /api/v1/hires/{hire_id}` and create the account disabled until Day 1 (`accountEnabled: false`) or with forced password change:

```http
POST https://graph.microsoft.com/v1.0/users
Authorization: Bearer <microsoft-graph-token>
Content-Type: application/json

{
  "accountEnabled": false,
  "displayName": "Maya Patel",
  "mailNickname": "maya.patel",
  "userPrincipalName": "maya.patel@yourcompany.com",
  "jobTitle": "Founding Product Engineer",
  "department": "Engineering",
  "officeLocation": "San Francisco, CA",
  "employeeHireDate": "2027-02-01T09:00:00Z",
  "employeeId": "11111111-2222-3333-4444-555555555555",
  "passwordProfile": {
    "forceChangePasswordNextSignIn": true,
    "password": "<generated-random-temporary-password>"
  }
}
```

3. On Day 1 (once confirmed), enable the account (`PATCH /v1.0/users/{id}` with `{"accountEnabled": true}`).

---

## Workflow-tool recipes: Zapier, Make, and n8n

All three workflow tools work with PennyATS's built-in webhooks and REST API without installing a custom plugin. You can verify the webhook trigger today using **Send test** in **Settings > API and webhooks**; live `hire.created` triggers and `GET /api/v1/hires/{hire_id}` follow once Phase 1 ([#268](https://github.com/PennyATS/PennyATS/issues/268)) merges.

### n8n (self-hostable)

1. **Webhook node:** Method `POST`, Header Auth off (verify HMAC in the next step).
2. **Crypto / Code node (verify `PennyATS-Signature`):** Split `{{$json.headers["pennyats-signature"]}}` on `,` to read `t` and `v1`, compute HMAC-SHA256 of `${t}.${rawBody}` using your `whsec_...` secret stored in n8n Credentials, and stop if it does not match or if `data.test === true`.
3. **IF node:** Check `{{$json.body.type}} === "hire.created"`.
4. **HTTP Request node:** `GET {{$env.PENNYATS_URL}}/api/v1/hires/{{$json.body.data.hire_id}}` with Header Auth `Authorization: Bearer pats_...` (`hires:read` scope).
5. **Downstream node:** Connect to Slack, BambooHR, Jira, Linear, or Notion using n8n's built-in nodes.

### Make

1. **Webhooks > Custom webhook:** Copy the URL into PennyATS and click **Send test** to detect the payload structure.
2. **Filter:** Continue only when `type = hire.created` and `data.test` does not exist. (Optionally verify `PennyATS-Signature` using Make's `sha256` function over `t` + `.` + raw body.)
3. **HTTP > Make a request:** `GET https://ats.yourcompany.com/api/v1/hires/{{1.data.hire_id}}` with header `Authorization: Bearer pats_...`, Parse response `Yes`.
4. **Router:** Branch to Slack (post message), Google Sheets (append onboarding tracker row), or your HRIS module.

### Zapier

1. **Trigger:** **Webhooks by Zapier > Catch Raw Hook** (use Raw Hook if you verify `PennyATS-Signature` in a Code by Zapier step, or **Catch Hook** for parsed fields).
2. **Filter by Zapier:** Only continue if `type` exactly matches `hire.created` and `data__test` does not exist.
3. **Action:** **Webhooks by Zapier > GET** to `https://ats.yourcompany.com/api/v1/hires/{{data__hire_id}}` with header `Authorization: Bearer pats_...`.
4. **Action:** Map `candidate_name`, `job_title`, `department`, `location`, `start_date`, and `manager_name` into Gusto, BambooHR, Slack, or Jira.

---

## CSV and JSON export and external field import

For payroll providers, spreadsheet trackers, or external IT teams without an API, `apps/web/src/lib/new-hire/handoff-files.ts` implements the permission-enforcing serializer and import validator (the `/hires` UI buttons and HTTP endpoints are **planned** to bind to it once Phase 1 [#268](https://github.com/PennyATS/PennyATS/issues/268) merges):

- **Export (`exportHiresToCsv`, `exportHiresToJson`):** Includes only hires visible to the caller (enforcing job visibility, confidential jobs, and blocking Interviewer, Viewer, and Executive roles). Includes `plan_status` (`null` until Phase 4 plans exist) and `tasks_completed` / `tasks_total` so spreadsheets keep stable columns. Never includes compensation, and escapes spreadsheet formulas via `toCsv`.
- **External field import (`prepareHireFieldImport`):** Matches rows by `hire_id` or `application_id` (enforcing `onboarding.manage_hires` per job) and prepares updates to `start_date`, `manager_email` / `manager_user_id`, `hire_type`, `department`, `location`, `work_arrangement`, `work_email`, and `external_ref`. Any CSV header or JSON key matching tax identifiers, banking details, government IDs, I-9 documents, EEO fields, or pay (including spaced and camelCase variants such as `"Social Security Number"`, `"Routing #"`, or `compAmount`) is rejected before any row is applied.
