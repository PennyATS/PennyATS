# HRIS handoff: Gusto and BambooHR

When someone is hired in PennyATS, this reference script creates their starter employee profile in **Gusto** or **BambooHR** so payroll, benefits, and tax paperwork happen in your HRIS rather than in your applicant tracking system.

> **Prerequisite:** Live `/api/v1/hires` endpoints, the `hires:read` API key scope, and `hire.created` webhook events come from Onboarding Phase 1 ([#268](https://github.com/PennyATS/PennyATS/issues/268), PR [#278](https://github.com/PennyATS/PennyATS/pull/278)). Before `#268` merges, you can run `pnpm --filter @pennyats/examples test` and verify webhook signature handling with the **Send test** button in **Settings > API and webhooks**.

## What is sent (and what is never sent)

- **Sent:** first name, last name, personal email (if the API key has `candidates:read`), and — for BambooHR — job title, start date, department, location, and employment status (`Full-Time`, `Part-Time`, `Contractor`, `Intern`, `Temporary`).
- **Never sent or stored by PennyATS:** Social Security numbers, tax withholding elections, bank routing or account numbers, government ID images, I-9 documents, compensation amounts, or voluntary EEO answers.
- In Gusto, the script sets `self_onboarding: true`, which asks Gusto to invite the new hire directly so they enter their address, tax forms, and direct deposit inside Gusto.
- Your HRIS token lives only in the environment where you run this script, never in PennyATS.

## Step 1: Create a scoped PennyATS API key

1. Sign in to PennyATS as an Admin and open **Settings > API and webhooks**.
2. Create an API key named `HRIS handoff`.
3. Tick **`hires:read`** (required) and **`candidates:read`** (optional, only if you want the candidate's personal email passed to Gusto or BambooHR for self-onboarding invites). Leave every write scope unticked.
4. Copy the `pats_...` key.

## Step 2: Run a one-time sweep (no server required)

From a checkout of this repository after `pnpm install`:

### Option A: Gusto

Get a Gusto API access token (`employees:manage` scope) and your Gusto company UUID (`https://api.gusto-demo.com` for Gusto's sandbox, or `https://api.gusto.com` for production):

```bash
export PENNYATS_URL=https://ats.yourcompany.com
export PENNYATS_API_KEY=pats_...
export GUSTO_COMPANY_ID=your-company-uuid
export GUSTO_ACCESS_TOKEN=your-gusto-bearer-token
# Optional for Gusto sandbox testing:
# export GUSTO_BASE_URL=https://api.gusto-demo.com

pnpm --filter @pennyats/examples hris --provider gusto --sweep
```

### Option B: BambooHR

Get a BambooHR API key from your BambooHR profile menu and note your subdomain (`acme` if you sign in at `acme.bamboohr.com`):

```bash
export PENNYATS_URL=https://ats.yourcompany.com
export PENNYATS_API_KEY=pats_...
export BAMBOOHR_COMPANY_DOMAIN=acme
export BAMBOOHR_API_KEY=your-bamboohr-api-key

pnpm --filter @pennyats/examples hris --provider bamboohr --sweep
```

Re-running `--sweep` is safe: the script checks the HRIS directory by email first and skips anyone already created, as well as cancelled or no-show hires.

## Step 3: React automatically via webhook (optional)

If you want new hires sent to Gusto or BambooHR as soon as they are hired:

1. In PennyATS **Settings > API and webhooks**, add a webhook pointing to `https://<your-runner-host>/webhooks` with only the `hire.created` event ticked.
2. Copy the `whsec_...` signing secret and start the listener:

```bash
WEBHOOK_SECRET=whsec_... pnpm --filter @pennyats/examples hris --provider gusto --port 4020
```

3. Click **Send test** next to the webhook in PennyATS to verify signature checking and delivery.
