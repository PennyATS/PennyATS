# Slack hire announcement and welcome thread

Posts a new-hire announcement in a Slack channel when `hire.created` fires, then replies in a thread with Day 1 coordination items for the hiring manager and team.

> **Prerequisite:** Live `/api/v1/hires` endpoints, the `hires:read` scope, and `hire.created` webhook emissions come from Onboarding Phase 1 ([#268](https://github.com/PennyATS/PennyATS/issues/268), PR [#278](https://github.com/PennyATS/PennyATS/pull/278)). You can test signature verification right away using **Send test** in **Settings > API and webhooks**.

## Privacy boundaries

- Needs **only `hires:read`** on the PennyATS API key.
- Never reads or posts personal email addresses, phone numbers, resumes, compensation, interview scorecards, internal cancellation notes, or EEO data.
- Confidential jobs stay confidential: if the API key acts as a user who cannot see a confidential job, PennyATS returns `404` and nothing is posted.

## Step 1: Create a Slack app (or incoming webhook)

### Recommended: Slack bot token (announcement + welcome thread)

1. At `https://api.slack.com/apps`, create an internal Slack app in your workspace.
2. Under **OAuth & Permissions**, add the `chat:write` bot token scope and install the app.
3. Invite the bot to your announcements channel (`/invite @YourBotName`) and copy the channel ID (starts with `C`, shown at the bottom of the channel details modal).

### Alternative: Incoming webhook (single message)

If you do not want a Slack bot token, enable **Incoming Webhooks** on a Slack app, pick a channel, and copy the `https://hooks.slack.com/services/...` URL into `SLACK_WEBHOOK_URL`.

## Step 2: Create a PennyATS API key and webhook

1. In PennyATS **Settings > API and webhooks**, create an API key with **only `hires:read`**.
2. Add a webhook subscribed to `hire.created` and copy its `whsec_...` signing secret.

## Step 3: Run

```bash
export PENNYATS_URL=https://ats.yourcompany.com
export PENNYATS_API_KEY=pats_...
export SLACK_BOT_TOKEN=xoxb-...
export SLACK_CHANNEL_ID=C0123456789

# One-shot test for a specific hire ID:
pnpm --filter @pennyats/examples slack --hire <hire_id>

# Or run the webhook listener:
WEBHOOK_SECRET=whsec_... pnpm --filter @pennyats/examples slack --port 4021
```
