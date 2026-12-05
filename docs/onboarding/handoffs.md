# Hire handoffs: HRIS, IT, identity, and chat recipes

Tracking: [#275](https://github.com/PennyATS/PennyATS/issues/275), Phase 8 of [#265](https://github.com/PennyATS/PennyATS/issues/265).

PennyATS is an applicant tracking and new-hire onboarding coordinator, not an HRIS, payroll engine, or identity provider. When a candidate is hired, PennyATS records the hire logistics once and hands the hire off to the systems that own payroll, tax forms, accounts, hardware, and team chat.

## Privacy and credential rules

1. **No sensitive HRIS or tax fields in PennyATS.** Social Security numbers, tax withholding elections, bank routing/account numbers, government ID numbers, and I-9 document images are never collected, stored, or emitted by PennyATS. Your HRIS collects them directly from the new hire during self-onboarding.
2. **Thin webhook payloads.** Webhook events carry identifiers, enums, dates, and field-name change lists only — never names, personal emails, phone numbers, compensation, or free-text cancellation notes. Receivers fetch `GET /api/v1/hires/{hire_id}` using their own scoped API key.
3. **Compensation stays behind compensation permissions.** Neither `GET /api/v1/hires` nor `hire.*` webhooks include salary, bonus, or equity. Exports include job compensation range metadata only when explicitly requested by a user holding `jobs.view_compensation` on that job (`include_compensation=true`), and never expose offer pay to unauthorized callers.
4. **No third-party HRIS or directory credentials in PennyATS.** Gusto, BambooHR, Slack, Jira, Google Workspace, and Microsoft 365 tokens live in the environment of your receiving integration or workflow runner, never in PennyATS. PennyATS stores only the outgoing webhook's HMAC signing secret (sealed with `secret-encryption` from [#118](https://github.com/PennyATS/PennyATS/issues/118)).

---

## Event and payload contract (`1.0.0`)

Onboarding handoff payloads follow the same semantic versioning policy as the [open data format](../schema/README.md) ([#114](https://github.com/PennyATS/PennyATS/issues/114)):

- **Minor revisions (`1.x.0`)** may add optional fields to `data` or `Hire`, or add new event names. Receivers must ignore unknown fields and unknown event types.
- **Breaking changes (`2.0.0`)** — removing, renaming, or changing the type of an existing field — require a major version bump.
- Every live route and `x-webhooks` entry is machine-checked against [`docs/api/openapi.json`](../api/openapi.json).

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
    "via": "pipeline"
  }
}
```

Use **Send test** next to any webhook in **Settings > API and webhooks** to send a signed synthetic `hire.created` delivery (`data.test: true` with all-zero synthetic UUIDs) and verify your receiver before hiring a real candidate. Receivers that act on live hires should ignore events where `data.test === true` or let `GET /api/v1/hires/{hire_id}` return `404` cleanly.

### Onboarding webhook events

| Event | Status | `data` fields |
| --- | --- | --- |
| `hire.created` | Shipped ([#268](https://github.com/PennyATS/PennyATS/issues/268)) | `hire_id`, `application_id`, `candidate_id`, `job_id`, `status`, `start_date`, `manager_id`, `missing_fields`, `via` (`pipeline` or `manual`), optional `test` (`true` on synthetic test deliveries) |
| `hire.updated` | Shipped ([#268](https://github.com/PennyATS/PennyATS/issues/268)) | Base hire fields plus `changed` (array of changed field names) and `previous_status` when status changed |
| `hire.cancelled` | Shipped ([#268](https://github.com/PennyATS/PennyATS/issues/268)) | Base hire fields (`status: "cancelled"`) plus `previous_status` and `changed: ["status"]`. Staff cancellation notes are never included |
| `onboarding.task.completed` | **Planned** (Phase 4, [#270](https://github.com/PennyATS/PennyATS/issues/270)) | `task_id`, `plan_id`, `hire_id`, `job_id`, `kind`, `completed_by_type`, `completed_by_user_id`, `completed_at` |
| `onboarding.plan.completed` | **Planned** (Phase 4, [#270](https://github.com/PennyATS/PennyATS/issues/270)) | `plan_id`, `hire_id`, `job_id`, `tasks_total`, `tasks_completed`, `tasks_skipped` |

---

## Reference integrations in `examples/`

Each script uses only Node's built-in `fetch` and `crypto`, runs in both webhook mode and one-shot/sweep mode, and is covered by mocked provider API tests (`pnpm --filter @pennyats/examples test`):

- **HRIS (Gusto and BambooHR):** [`examples/hris/`](../../examples/hris/README.md) — creates an employee via `POST /v1/companies/{company_id}/employees` (Gusto, with `self_onboarding: true`) or `POST /api/gateway.php/{domain}/v1/employees/` (BambooHR), skipping existing employees by email.
- **Slack channel announcement and welcome thread:** [`examples/slack/`](../../examples/slack/README.md) — posts to a channel with `chat.postMessage` and replies in-thread (`thread_ts`) using only `hires:read`.
- **IT provisioning ticket (generic helpdesk webhook and Jira Cloud):** [`examples/it-ticket/`](../../examples/it-ticket/README.md) — posts an idempotent provisioning request (and cancellation notice on `hire.cancelled`) or creates a Jira Cloud REST v3 Task with JQL deduplication.

---

## Identity recipes: Google Workspace and Microsoft 365 (documented only)

Directory admin tokens carry full tenant control, so PennyATS never stores them or ships an in-app connector. Run a small webhook receiver in your own cloud function, CI runner, or internal service using the recipes below, and require human confirmation (or a manual approval step) before activating accounts.

### Google Workspace (Admin SDK Directory API)

1. In Google Cloud Console, create a service account or OAuth client restricted to the `https://www.googleapis.com/auth/admin.directory.user` scope and assign a custom Google Workspace admin role with **Users > Create** and **Users > Read** only (never Super Admin).
2. In PennyATS, create an API key with `hires:read` only, and subscribe a webhook to `hire.created` and `hire.cancelled`.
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
2. On `hire.created`, fetch `GET /api/v1/hires/{hire_id}` and create the account disabled until Day 1 (`accountEnabled: false`) or with forced password change:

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

All three workflow tools work with PennyATS's built-in webhooks and REST API without installing a custom plugin.

### Common setup in PennyATS

1. Create a PennyATS API key in **Settings > API and webhooks** with `hires:read` (add `candidates:read` only if the workflow needs the candidate's personal email).
2. Add a webhook pointing at the Catch Hook / Webhook URL from your workflow tool, subscribed to `hire.created` (and optionally `hire.cancelled`).
3. Click **Send test** in PennyATS so the workflow tool captures the sample schema.

### n8n (self-hostable)

1. **Webhook node:** Method `POST`, Header Auth off (verify HMAC in the next step).
2. **Crypto / Code node (verify `PennyATS-Signature`):** Split `{{$json.headers["pennyats-signature"]}}` on `,` to read `t` and `v1`, compute HMAC-SHA256 of `${t}.${rawBody}` using your `whsec_...` secret stored in n8n Credentials, and stop if it does not match or if `data.test === true`.
3. **IF node:** Check `{{$json.body.type}} === "hire.created"`.
4. **HTTP Request node:** `GET {{$env.PENNYATS_URL}}/api/v1/hires/{{$json.body.data.hire_id}}` with Header Auth `Authorization: Bearer pats_...`.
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

## CSV and JSON export and import for tools without an API

When your payroll provider, spreadsheet tracker, or external IT team works from files rather than webhooks:

- **UI export:** On the **Hires** page, use **Export CSV** or **Export JSON** to download every hire visible to you (respecting job access and confidential jobs). Plan status (`plan_status: null` until Phase 4 plans are generated) is included as a stable column so spreadsheets do not break when Phase 4 lands.
- **Compensation scope:** Exports omit job pay ranges by default. Passing `?include_compensation=true` (or API scope `hires:read` acting as a user with `jobs.view_compensation` on each job) populates `comp_currency`, `comp_min`, `comp_max`, and `comp_period` only on jobs where the user holds `jobs.view_compensation`; rows on other jobs leave those cells blank.
- **Importing hire fields kept elsewhere:** On the **Hires** page (for users with `onboarding.manage_hires`) or via `POST /api/v1/hires/import`, upload CSV rows keyed by `hire_id` or `application_id` to update `start_date`, `manager_email` (or `manager_id`), `hire_type`, `department`, `location`, and `work_arrangement`. Restricted columns (`ssn`, `bank_account`, `routing_number`, `tax_id`, `i9`, `passport`) are rejected with an explanation before any row is written.
