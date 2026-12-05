/**
 * Reference integration: open an IT provisioning ticket when a hire is created (#275).
 *
 * Supports two targets using only `hires:read`:
 * 1. `--provider webhook` (default): POSTs a structured JSON onboarding ticket to any helpdesk or
 *    ticketing webhook (`IT_TICKET_WEBHOOK_URL`, optional `IT_TICKET_BEARER_TOKEN`), with an
 *    `Idempotency-Key` header (`pennyats-hire-<id>`). Also sends a deprovisioning/cancellation
 *    notice on `hire.cancelled` without internal cancellation notes.
 * 2. `--provider jira`: Creates a Task via Jira Cloud REST API v3 (`POST /rest/api/3/issue`) with
 *    an Atlassian Document Format (ADF) provisioning checklist, checking JQL first so re-runs do
 *    not open duplicate tickets.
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
  UUID_REGEX,
  type HireRecord,
  type PennyAtsClient,
} from "../shared/pennyats.js";

const JIRA_PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,30}$/i;

export type ItTicketConfig =
  | {
      provider: "webhook";
      webhookUrl: string;
      bearerToken?: string;
    }
  | {
      provider: "jira";
      baseUrl: string;
      email: string;
      apiToken: string;
      projectKey: string;
      issueTypeName?: string;
    };

export type ItTicketOutcome =
  | { status: "created"; hireId: string; ticketKey: string | null }
  | { status: "cancelled_notified"; hireId: string }
  | { status: "skipped"; hireId: string; reason: string }
  | { status: "failed"; hireId: string; error: string };

export function standardProvisioningChecklist(hire: HireRecord): string[] {
  const items = [
    "Create company email and identity provider account",
    `Add to department group (${hire.department ?? "general"})`,
    hire.work_arrangement === "remote"
      ? "Ship laptop and peripherals to remote work address (confirm address in HRIS)"
      : `Prepare laptop and desk access for ${hire.location ?? "office"}`,
    "Verify preboarding access before Day 1",
  ];
  return items;
}

/** Build the generic ticketing webhook payload for a hire creation or cancellation. */
export function buildGenericItTicketPayload(hire: HireRecord, action: "provision" | "cancel" = "provision") {
  const name = hireDisplayName(hire);
  const payload = {
    external_id: `pennyats-hire-${hire.id}`,
    action,
    summary:
      action === "provision"
        ? `IT onboarding: ${name} (${hire.job_title})`
        : `Cancel IT onboarding: ${name} (${hire.job_title})`,
    hire: {
      id: hire.id,
      candidate_name: name,
      job_title: hire.job_title,
      department: hire.department,
      location: hire.location,
      work_arrangement: hire.work_arrangement,
      hire_type: hire.hire_type,
      start_date: hire.start_date,
      manager_name: hire.manager_name ?? null,
      status: hire.status,
    },
    checklist: action === "provision" ? standardProvisioningChecklist(hire) : ["Cancel pending hardware shipment and disable pre-created accounts"],
  };
  assertSafeOutboundPayload(payload, "it_webhook");
  return payload;
}

/** Build a Jira Cloud REST API v3 `POST /rest/api/3/issue` body using Atlassian Document Format. */
export function buildJiraIssuePayload(hire: HireRecord, projectKey: string, issueTypeName = "Task") {
  const name = hireDisplayName(hire);
  const metaLines = [
    `New hire: ${name}`,
    `Role: ${hire.job_title}`,
    `Start date: ${hire.start_date ?? "TBD"}`,
    `Department: ${hire.department ?? "Unassigned"}`,
    `Location: ${hire.location ?? "Unassigned"}${hire.work_arrangement ? ` (${hire.work_arrangement})` : ""}`,
    `Manager: ${hire.manager_name ?? "Unassigned"}`,
    `PennyATS hire ID: ${hire.id}`,
  ];

  const payload = {
    fields: {
      project: { key: projectKey },
      issuetype: { name: issueTypeName },
      summary: `IT onboarding: ${name} — ${hire.job_title} [pennyats:${hire.id}]`,
      ...(hire.start_date ? { duedate: hire.start_date } : {}),
      labels: ["pennyats-onboarding"],
      description: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: metaLines.join("\n") }],
          },
          {
            type: "bulletList",
            content: standardProvisioningChecklist(hire).map((item) => ({
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: item }] }],
            })),
          },
        ],
      },
    },
  };
  assertSafeOutboundPayload(payload, "jira");
  return payload;
}

export async function syncItTicketForHire(opts: {
  pennyats: PennyAtsClient;
  ticket: ItTicketConfig;
  hireId: string;
  eventType?: "hire.created" | "hire.cancelled";
  createdHireIds?: Set<string>;
  fetchImpl?: typeof fetch;
}): Promise<ItTicketOutcome> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const eventType = opts.eventType ?? "hire.created";
  const hire = await opts.pennyats.getHire(opts.hireId);
  if (!hire) return { status: "skipped", hireId: opts.hireId, reason: "not_visible_or_not_found" };

  if (eventType === "hire.cancelled") {
    if (opts.ticket.provider === "webhook") {
      const payload = buildGenericItTicketPayload(hire, "cancel");
      const res = await fetchFn(opts.ticket.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `pennyats-hire-cancel-${hire.id}`,
          ...(opts.ticket.bearerToken ? { Authorization: `Bearer ${opts.ticket.bearerToken}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return { status: "failed", hireId: hire.id, error: `IT webhook HTTP ${res.status}` };
      return { status: "cancelled_notified", hireId: hire.id };
    }
    return { status: "skipped", hireId: hire.id, reason: "jira_cancel_manual" };
  }

  if (hire.status === "cancelled" || hire.status === "no_show") {
    return { status: "skipped", hireId: hire.id, reason: `status_${hire.status}` };
  }
  if (opts.createdHireIds?.has(hire.id)) {
    return { status: "skipped", hireId: hire.id, reason: "already_created_in_session" };
  }

  if (opts.ticket.provider === "webhook") {
    const payload = buildGenericItTicketPayload(hire, "provision");
    const res = await fetchFn(opts.ticket.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `pennyats-hire-${hire.id}`,
        ...(opts.ticket.bearerToken ? { Authorization: `Bearer ${opts.ticket.bearerToken}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => null)) as { id?: string; key?: string } | null;
    if (!res.ok) {
      return { status: "failed", hireId: hire.id, error: `IT webhook HTTP ${res.status}` };
    }
    opts.createdHireIds?.add(hire.id);
    return { status: "created", hireId: hire.id, ticketKey: json?.key ?? json?.id ?? null };
  }

  if (!JIRA_PROJECT_KEY_REGEX.test(opts.ticket.projectKey)) {
    return { status: "failed", hireId: hire.id, error: "Invalid Jira project key format." };
  }
  if (!UUID_REGEX.test(hire.id)) {
    return { status: "failed", hireId: hire.id, error: "Invalid PennyATS hire UUID format." };
  }

  const baseUrl = opts.ticket.baseUrl.replace(/\/+$/, "");
  const auth = Buffer.from(`${opts.ticket.email}:${opts.ticket.apiToken}`).toString("base64");
  const headers = {
    Authorization: `Basic ${auth}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  const jql = `project = "${opts.ticket.projectKey}" AND summary ~ "pennyats:${hire.id}"`;
  const searchRes = await fetchFn(
    `${baseUrl}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=key&maxResults=1`,
    {
      method: "GET",
      headers,
    },
  );
  if (searchRes.ok) {
    const found = (await searchRes.json().catch(() => null)) as { issues?: Array<{ key?: string }> } | null;
    if (found?.issues && found.issues.length > 0) {
      return { status: "skipped", hireId: hire.id, reason: `already_in_jira:${found.issues[0].key ?? "existing"}` };
    }
  }

  const body = buildJiraIssuePayload(hire, opts.ticket.projectKey, opts.ticket.issueTypeName);
  const res = await fetchFn(`${baseUrl}/rest/api/3/issue`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as { key?: string; errorMessages?: string[] } | null;
  if (res.status === 201 || res.status === 200) {
    opts.createdHireIds?.add(hire.id);
    return { status: "created", hireId: hire.id, ticketKey: json?.key ?? null };
  }
  return {
    status: "failed",
    hireId: hire.id,
    error: json?.errorMessages?.[0] ?? `Jira HTTP ${res.status}`,
  };
}

export async function sweepHiresToItTickets(opts: {
  pennyats: PennyAtsClient;
  ticket: ItTicketConfig;
  jobId?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ created: number; skipped: number; failed: number }> {
  const hires = await opts.pennyats.listHires({ jobId: opts.jobId });
  const counts = { created: 0, skipped: 0, failed: 0 };
  const createdHireIds = new Set<string>();
  for (const hire of hires) {
    const out = await syncItTicketForHire({
      pennyats: opts.pennyats,
      ticket: opts.ticket,
      hireId: hire.id,
      createdHireIds,
      fetchImpl: opts.fetchImpl,
    });
    if (out.status === "created") counts.created++;
    else if (out.status === "skipped") counts.skipped++;
    else if (out.status === "failed") counts.failed++;
  }
  return counts;
}

function parseItConfigFromEnv(providerArg: string | undefined): ItTicketConfig {
  const provider = (providerArg ?? process.env.IT_TICKET_PROVIDER ?? "webhook").toLowerCase();
  if (provider === "webhook") {
    const webhookUrl = process.env.IT_TICKET_WEBHOOK_URL ?? "";
    if (!webhookUrl) throw new Error("Set IT_TICKET_WEBHOOK_URL for --provider webhook.");
    return {
      provider: "webhook",
      webhookUrl,
      bearerToken: process.env.IT_TICKET_BEARER_TOKEN,
    };
  }
  if (provider === "jira") {
    const baseUrl = process.env.JIRA_BASE_URL ?? "";
    const email = process.env.JIRA_EMAIL ?? "";
    const apiToken = process.env.JIRA_API_TOKEN ?? "";
    const projectKey = process.env.JIRA_PROJECT_KEY ?? "";
    if (!baseUrl || !email || !apiToken || !projectKey) {
      throw new Error("Set JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, and JIRA_PROJECT_KEY for --provider jira.");
    }
    return {
      provider: "jira",
      baseUrl,
      email,
      apiToken,
      projectKey,
      issueTypeName: process.env.JIRA_ISSUE_TYPE ?? "Task",
    };
  }
  throw new Error('Pass --provider webhook or --provider jira.');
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
  const ticket = parseItConfigFromEnv(arg("provider"));
  const pennyats = createPennyAtsClient({ baseUrl, apiKey, agentName: `example-it-${ticket.provider}` });

  if (process.argv.includes("--sweep")) {
    const summary = await sweepHiresToItTickets({ pennyats, ticket, jobId: arg("job") });
    console.log(JSON.stringify(summary));
    process.exitCode = summary.failed ? 1 : 0;
  } else if (arg("hire")) {
    const out = await syncItTicketForHire({ pennyats, ticket, hireId: arg("hire")! });
    console.log(JSON.stringify(out));
    process.exitCode = out.status === "failed" ? 1 : 0;
  } else {
    const signingSecret = process.env.WEBHOOK_SECRET ?? "";
    if (!signingSecret) {
      console.error("Set WEBHOOK_SECRET to run in webhook mode, or pass --sweep.");
      process.exit(1);
    }
    const port = Number(arg("port") ?? process.env.PORT ?? 4022);
    const deduper = createEventDeduper();
    const createdHireIds = new Set<string>();
    const server = createServer((req, res) => {
      handleSignedWebhookRequest({
        req,
        res,
        signingSecret,
        onEvent: (event) => {
          if (!deduper.begin(event.id)) return;
          if (event.data?.test === true) {
            deduper.mark(event.id);
            console.error(`it-ticket (${ticket.provider}): verified synthetic test event ${event.id}`);
            return;
          }
          if (
            (event.type !== "hire.created" && event.type !== "hire.cancelled") ||
            typeof event.data?.hire_id !== "string"
          ) {
            deduper.mark(event.id);
            return;
          }
          void syncItTicketForHire({
            pennyats,
            ticket,
            hireId: event.data.hire_id,
            eventType: event.type,
            createdHireIds,
          }).then(
            (out) => {
              if (out.status === "failed") deduper.release(event.id);
              else deduper.mark(event.id);
              console.error(`it-ticket (${ticket.provider}): ${out.status} hire ${out.hireId}`);
            },
            (err) => {
              deduper.release(event.id);
              console.error(`it-ticket (${ticket.provider}) failed:`, err);
            },
          );
        },
      });
    });
    server.listen(port, "127.0.0.1", () => {
      const boundPort = (server.address() as AddressInfo).port;
      console.error(`example it-ticket (${ticket.provider}) listening on http://127.0.0.1:${boundPort}/webhooks`);
    });
  }
}
