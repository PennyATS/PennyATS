# IT provisioning ticket handoff (Generic webhook and Jira Cloud)

Opens an IT onboarding ticket (email account, SSO group, hardware prep) when a hire is created in PennyATS, using **only `hires:read`**.

> **Prerequisite:** Live `/api/v1/hires` endpoints, the `hires:read` scope, and `hire.*` webhook emissions come from Onboarding Phase 1 ([#268](https://github.com/PennyATS/PennyATS/issues/268), PR [#278](https://github.com/PennyATS/PennyATS/pull/278)). You can verify webhook signature handling right away using **Send test** in **Settings > API and webhooks**.

## Supported targets

1. **Generic helpdesk webhook (`--provider webhook`, default):** Sends a clean JSON ticket payload with `Idempotency-Key: pennyats-hire-<hire_id>` to any ticketing system, internal helpdesk endpoint, Linear/ServiceNow relay, or automation webhook. Also sends a `cancel` notice on `hire.cancelled` (without internal staff notes) so IT does not ship hardware or leave pre-provisioned accounts active.
2. **Jira Cloud REST API v3 (`--provider jira`):** Searches JQL (`summary ~ "pennyats:<hire_id>"`) so re-runs never open duplicates, then creates a Jira issue (`POST /rest/api/3/issue`) with an Atlassian Document Format checklist.

## Setup

1. In PennyATS **Settings > API and webhooks**, create a key with **only `hires:read`**.
2. Choose your target below.

### Generic webhook

```bash
export PENNYATS_URL=https://ats.yourcompany.com
export PENNYATS_API_KEY=pats_...
export IT_TICKET_WEBHOOK_URL=https://helpdesk.yourcompany.com/hooks/onboarding
# Optional bearer token for your helpdesk endpoint:
export IT_TICKET_BEARER_TOKEN=...

# Sweep existing hires:
pnpm --filter @pennyats/examples it-ticket --provider webhook --sweep

# Or listen to PennyATS webhooks (`hire.created` and `hire.cancelled`):
WEBHOOK_SECRET=whsec_... pnpm --filter @pennyats/examples it-ticket --provider webhook --port 4022
```

### Jira Cloud

```bash
export PENNYATS_URL=https://ats.yourcompany.com
export PENNYATS_API_KEY=pats_...
export JIRA_BASE_URL=https://your-company.atlassian.net
export JIRA_EMAIL=it-bot@yourcompany.com
export JIRA_API_TOKEN=your-atlassian-api-token
export JIRA_PROJECT_KEY=IT
# Optional (defaults to "Task"):
export JIRA_ISSUE_TYPE=Task

pnpm --filter @pennyats/examples it-ticket --provider jira --sweep
```
