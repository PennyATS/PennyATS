/**
 * Reference integration: announce a new hire in Slack and open a welcome thread (#275).
 *
 * Uses only `hires:read` on the PennyATS API key: candidate email addresses, phone numbers,
 * compensation, internal notes, and cancellation reasons are never fetched or posted to Slack.
 *
 * Bot token mode (posts announcement + welcome thread reply via `chat.postMessage`):
 *   PENNYATS_URL=http://localhost:3000 PENNYATS_API_KEY=pats_... WEBHOOK_SECRET=whsec_... \
 *   SLACK_BOT_TOKEN=xoxb-... SLACK_CHANNEL_ID=C0123456789 \
 *     pnpm --filter @pennyats/examples slack --port 4021
 *
 * Incoming webhook fallback (single channel message when no bot token is configured):
 *   PENNYATS_URL=http://localhost:3000 PENNYATS_API_KEY=pats_... \
 *   SLACK_WEBHOOK_URL=https://hooks.slack.com/services/... \
 *     pnpm --filter @pennyats/examples slack --hire <hire_id>
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertSafeOutboundPayload,
  createEventDeduper,
  createPennyAtsClient,
  handleSignedWebhookRequest,
  hireDisplayName,
  type HireRecord,
  type PennyAtsClient,
} from "../shared/pennyats.js";

export type SlackConfig =
  | {
      mode: "bot";
      botToken: string;
      channelId: string;
      apiBaseUrl?: string;
    }
  | {
      mode: "webhook";
      webhookUrl: string;
    };

export type SlackNotifyOutcome =
  | { status: "posted"; hireId: string; threadTs: string | null }
  | { status: "skipped"; hireId: string; reason: string }
  | { status: "failed"; hireId: string; error: string };

const ARRANGEMENT_TEXT: Record<NonNullable<HireRecord["work_arrangement"]>, string> = {
  onsite: "On-site",
  hybrid: "Hybrid",
  remote: "Remote",
};

/** Format the main Slack channel announcement and welcome-thread reply from safe hire fields. */
export function buildSlackMessages(hire: HireRecord): { announcement: string; welcomeThread: string } {
  const name = hireDisplayName(hire);
  const details = [
    `Role: *${hire.job_title}*`,
    hire.department ? `Department: ${hire.department}` : null,
    hire.location ? `Location: ${hire.location}` : null,
    hire.work_arrangement ? `Work arrangement: ${ARRANGEMENT_TEXT[hire.work_arrangement]}` : null,
    `Start date: ${hire.start_date ?? "To be confirmed"}`,
    hire.manager_name ? `Manager: ${hire.manager_name}` : null,
  ].filter(Boolean);

  const announcement = [
    `New hire joining the team: *${name}*`,
    details.join(" · "),
  ].join("\n");

  const welcomeThread = [
    `Welcome thread for *${name}* (${hire.job_title}):`,
    `• Manager (${hire.manager_name ?? "unassigned"}): share Day 1 schedule and first-week intro meetings.`,
    "• Team: drop a welcome note here once their Slack account is active on Day 1.",
    "• Operations / IT: confirm workspace access and onboarding tasks in PennyATS.",
  ].join("\n");

  return { announcement, welcomeThread };
}

export async function notifySlackForHire(opts: {
  pennyats: PennyAtsClient;
  slack: SlackConfig;
  hireId: string;
  postedHireIds?: Set<string>;
  fetchImpl?: typeof fetch;
}): Promise<SlackNotifyOutcome> {
  if (opts.postedHireIds?.has(opts.hireId)) {
    return { status: "skipped", hireId: opts.hireId, reason: "already_posted_in_session" };
  }
  const hire = await opts.pennyats.getHire(opts.hireId);
  if (!hire) return { status: "skipped", hireId: opts.hireId, reason: "not_visible_or_not_found" };
  if (hire.status === "cancelled" || hire.status === "no_show") {
    return { status: "skipped", hireId: hire.id, reason: `status_${hire.status}` };
  }

  const { announcement, welcomeThread } = buildSlackMessages(hire);
  const fetchFn = opts.fetchImpl ?? fetch;

  if (opts.slack.mode === "webhook") {
    const body = { text: `${announcement}\n\n${welcomeThread}` };
    assertSafeOutboundPayload(body, "slack_webhook");
    const res = await fetchFn(opts.slack.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      return { status: "failed", hireId: hire.id, error: `Slack incoming webhook HTTP ${res.status}` };
    }
    opts.postedHireIds?.add(hire.id);
    return { status: "posted", hireId: hire.id, threadTs: null };
  }

  const apiBase = (opts.slack.apiBaseUrl ?? "https://slack.com/api").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${opts.slack.botToken}`,
    "Content-Type": "application/json; charset=utf-8",
  };

  const parentBody = {
    channel: opts.slack.channelId,
    text: announcement,
    unfurl_links: false,
  };
  assertSafeOutboundPayload(parentBody, "slack_parent");
  const parentRes = await fetchFn(`${apiBase}/chat.postMessage`, {
    method: "POST",
    headers,
    body: JSON.stringify(parentBody),
  });
  const parentJson = (await parentRes.json().catch(() => null)) as { ok?: boolean; ts?: string; error?: string } | null;
  if (!parentRes.ok || !parentJson?.ok || !parentJson.ts) {
    return {
      status: "failed",
      hireId: hire.id,
      error: parentJson?.error ?? `Slack chat.postMessage HTTP ${parentRes.status}`,
    };
  }

  const threadBody = {
    channel: opts.slack.channelId,
    thread_ts: parentJson.ts,
    text: welcomeThread,
    unfurl_links: false,
  };
  assertSafeOutboundPayload(threadBody, "slack_thread");
  const threadRes = await fetchFn(`${apiBase}/chat.postMessage`, {
    method: "POST",
    headers,
    body: JSON.stringify(threadBody),
  });
  const threadJson = (await threadRes.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!threadRes.ok || !threadJson?.ok) {
    return {
      status: "failed",
      hireId: hire.id,
      error: threadJson?.error ?? `Slack thread reply HTTP ${threadRes.status}`,
    };
  }

  opts.postedHireIds?.add(hire.id);
  return { status: "posted", hireId: hire.id, threadTs: parentJson.ts };
}

function parseSlackConfigFromEnv(): SlackConfig {
  if (process.env.SLACK_BOT_TOKEN && process.env.SLACK_CHANNEL_ID) {
    return {
      mode: "bot",
      botToken: process.env.SLACK_BOT_TOKEN,
      channelId: process.env.SLACK_CHANNEL_ID,
      apiBaseUrl: process.env.SLACK_API_BASE_URL,
    };
  }
  if (process.env.SLACK_WEBHOOK_URL) {
    return { mode: "webhook", webhookUrl: process.env.SLACK_WEBHOOK_URL };
  }
  throw new Error("Set SLACK_BOT_TOKEN and SLACK_CHANNEL_ID (for announcement + welcome thread), or SLACK_WEBHOOK_URL.");
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = (name: string) => {
    const idx = process.argv.indexOf(`--${name}`);
    return idx >= 0 ? process.argv[idx + 1] : undefined;
  };
  const baseUrl = process.env.PENNYATS_URL ?? "";
  const apiKey = process.env.PENNYATS_API_KEY ?? "";
  if (!baseUrl || !apiKey) {
    console.error("Set PENNYATS_URL and PENNYATS_API_KEY.");
    process.exit(1);
  }
  const slack = parseSlackConfigFromEnv();
  const pennyats = createPennyAtsClient({ baseUrl, apiKey, agentName: "example-slack-handoff" });

  if (arg("hire")) {
    const out = await notifySlackForHire({ pennyats, slack, hireId: arg("hire")! });
    console.log(JSON.stringify(out));
    process.exitCode = out.status === "failed" ? 1 : 0;
  } else {
    const signingSecret = process.env.WEBHOOK_SECRET ?? "";
    if (!signingSecret) {
      console.error("Set WEBHOOK_SECRET to run in webhook mode, or pass --hire <hire_id>.");
      process.exit(1);
    }
    const port = Number(arg("port") ?? process.env.PORT ?? 4021);
    const deduper = createEventDeduper();
    const postedHireIds = new Set<string>();
    const server = createServer((req, res) => {
      handleSignedWebhookRequest({
        req,
        res,
        signingSecret,
        onEvent: (event) => {
          if (!deduper.begin(event.id)) return;
          if (event.data?.test === true) {
            deduper.mark(event.id);
            console.error(`slack: verified synthetic test event ${event.id}`);
            return;
          }
          if (event.type !== "hire.created" || typeof event.data?.hire_id !== "string") {
            deduper.mark(event.id);
            return;
          }
          void notifySlackForHire({ pennyats, slack, hireId: event.data.hire_id, postedHireIds }).then(
            (out) => {
              if (out.status === "failed") deduper.release(event.id);
              else deduper.mark(event.id);
              console.error(`slack: ${out.status} hire ${out.hireId}`);
            },
            (err) => {
              deduper.release(event.id);
              console.error("slack notify failed:", err);
            },
          );
        },
      });
    });
    server.listen(port, "127.0.0.1", () => {
      const boundPort = (server.address() as AddressInfo).port;
      console.error(`example slack notifier listening on http://127.0.0.1:${boundPort}/webhooks`);
    });
  }
}
