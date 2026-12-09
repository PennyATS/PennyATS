/**
 * Mocked provider API and contract tests for Hire-to-Day-1 reference integrations (#275).
 *
 * Uses in-process mock `fetch` routers returning standard Web `Response` objects for PennyATS,
 * Gusto, BambooHR, Slack Web API, generic IT webhooks, and Jira Cloud REST v3, verifying
 * payloads, auth headers, deduplication, cancellation handling, and restricted-field guardrails.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  buildBambooHrEmployeePayload,
  buildGustoEmployeePayload,
  sweepHiresToHris,
  syncHireToHris,
} from "./hris/push-hires.js";
import {
  buildGenericItTicketPayload,
  buildJiraIssuePayload,
  sweepHiresToItTickets,
  syncItTicketForHire,
} from "./it-ticket/create-ticket.js";
import {
  assertSafeOutboundPayload,
  createEventDeduper,
  createPennyAtsClient,
  splitFullName,
  verifyWebhookSignature,
  type HireRecord,
} from "./shared/pennyats.js";
import { buildSlackMessages, notifySlackForHire } from "./slack/notify-hires.js";

const SAMPLE_HIRE: HireRecord = {
  id: "11111111-2222-3333-4444-555555555555",
  application_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  candidate_id: "22222222-3333-4444-5555-666666666666",
  candidate_name: "Maya Patel",
  job_id: "33333333-4444-5555-6666-777777777777",
  job_title: "Founding Product Engineer",
  status: "preboarding",
  start_date: "2027-02-01",
  manager_id: "44444444-5555-6666-7777-888888888888",
  manager_name: "Jordan Kim",
  hire_type: "full_time",
  department: "Engineering",
  location: "San Francisco, CA",
  work_arrangement: "hybrid",
  cancelled_reason: null,
  missing_fields: [],
  created_by: "44444444-5555-6666-7777-888888888888",
  created_at: "2026-12-05T00:00:00.000Z",
  updated_at: "2026-12-05T00:00:00.000Z",
  status_changed_at: "2026-12-05T00:00:00.000Z",
};

const CANCELLED_HIRE: HireRecord = {
  ...SAMPLE_HIRE,
  id: "99999999-8888-7777-6666-555555555555",
  candidate_name: "Noah Rivera",
  status: "cancelled",
  cancelled_reason: "Accepted competing offer (internal staff note)",
};

type CapturedCall = {
  method: string;
  url: string;
  pathname: string;
  search: string;
  headers: Record<string, string>;
  body: any;
};

function createMockFetch(handler: (call: CapturedCall) => Response | Promise<Response>) {
  const calls: CapturedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsedUrl = new URL(urlStr);
    const headersObj: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headersObj[key.toLowerCase()] = value;
    });
    let body: any = null;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: CapturedCall = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: urlStr,
      pathname: parsedUrl.pathname,
      search: parsedUrl.search,
      headers: headersObj,
      body,
    };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

const jsonResponse = (status: number, data: unknown, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });

test("shared helpers: verifies PennyATS-Signature, splits names, deduplicates events, and blocks restricted fields", () => {
  const secret = "whsec_test_secret_123";
  const body = JSON.stringify({ id: "evt-1", type: "hire.created", data: { hire_id: SAMPLE_HIRE.id } });
  const now = 1_800_000_000;
  const mac = createHmac("sha256", secret).update(`${now}.${body}`).digest("hex");

  assert.equal(verifyWebhookSignature(secret, body, `t=${now},v1=${mac}`, { nowSeconds: now }), true);
  assert.equal(verifyWebhookSignature(secret, body, `t=${now - 600},v1=${mac}`, { nowSeconds: now }), false);
  assert.equal(verifyWebhookSignature("wrong_secret", body, `t=${now},v1=${mac}`, { nowSeconds: now }), false);
  assert.equal(verifyWebhookSignature(secret, body, undefined, { nowSeconds: now }), false);

  assert.deepEqual(splitFullName("Maya Patel"), { firstName: "Maya", lastName: "Patel" });
  assert.deepEqual(splitFullName("  Ada   Augusta  Byron "), { firstName: "Ada", lastName: "Augusta Byron" });
  assert.deepEqual(splitFullName("Cher"), { firstName: "Cher", lastName: "-" });

  const deduper = createEventDeduper(2);
  assert.equal(deduper.begin("a"), true);
  // Concurrent duplicate while in-flight is rejected.
  assert.equal(deduper.begin("a"), false);
  // Releasing after downstream failure allows manual "Send again" retry.
  deduper.release("a");
  assert.equal(deduper.begin("a"), true);
  deduper.mark("a");
  deduper.mark("b");
  assert.equal(deduper.has("a"), true);
  deduper.mark("c");
  assert.equal(deduper.has("a"), false);
  assert.equal(deduper.has("c"), true);

  assert.doesNotThrow(() => assertSafeOutboundPayload(buildGustoEmployeePayload(SAMPLE_HIRE, "maya@example.com")));
  assert.doesNotThrow(() => assertSafeOutboundPayload(buildBambooHrEmployeePayload(SAMPLE_HIRE, "maya@example.com")));
  assert.throws(() => assertSafeOutboundPayload({ firstName: "Maya", ssn: "123-45-6789" }), /restricted field/);
  assert.throws(() => assertSafeOutboundPayload({ nested: { base_pay: 180000 } }), /restricted field/);
  assert.throws(() => assertSafeOutboundPayload({ cancelled_reason: "private staff note" }), /restricted field/);
});

test("HRIS Gusto: creates self-onboarding employee against mocked Gusto API and skips existing emails on re-run", async () => {
  const gustoEmployees: Array<{ uuid: string; email: string | null; first_name: string; last_name: string; self_onboarding: boolean }> = [];

  const pennyatsMock = createMockFetch((call) => {
    assert.equal(call.headers.authorization, "Bearer pats_test_hris");
    if (call.pathname === "/api/v1/hires") {
      return jsonResponse(200, { data: [SAMPLE_HIRE, CANCELLED_HIRE], next_cursor: null });
    }
    if (call.pathname === `/api/v1/hires/${SAMPLE_HIRE.id}`) {
      return jsonResponse(200, SAMPLE_HIRE);
    }
    if (call.pathname === `/api/v1/candidates/${SAMPLE_HIRE.candidate_id}`) {
      return jsonResponse(200, { id: SAMPLE_HIRE.candidate_id, email: "maya.patel@example.com" });
    }
    return jsonResponse(404, { error: { code: "not_found", message: "Not found" } });
  });

  const gustoMock = createMockFetch((call) => {
    assert.equal(call.headers.authorization, "Bearer gusto_tok_123");
    assert.equal(call.headers["x-gusto-api-version"], "2026-06-15");
    if (call.method === "GET" && call.pathname === "/v1/companies/comp-uuid-1/employees") {
      return jsonResponse(200, gustoEmployees);
    }
    if (call.method === "POST" && call.pathname === "/v1/companies/comp-uuid-1/employees") {
      const created = {
        uuid: "gusto-emp-001",
        first_name: call.body.first_name,
        last_name: call.body.last_name,
        email: call.body.email ?? null,
        self_onboarding: call.body.self_onboarding,
      };
      gustoEmployees.push(created);
      return jsonResponse(201, created);
    }
    return jsonResponse(404, {});
  });

  const pennyats = createPennyAtsClient({
    baseUrl: "https://ats.example.test",
    apiKey: "pats_test_hris",
    agentName: "test-hris-gusto",
    fetchImpl: pennyatsMock.fetchImpl,
  });

  const firstSweep = await sweepHiresToHris({
    pennyats,
    hris: {
      provider: "gusto",
      companyId: "comp-uuid-1",
      accessToken: "gusto_tok_123",
      baseUrl: "https://api.gusto-demo.com",
    },
    fetchImpl: gustoMock.fetchImpl,
  });
  assert.deepEqual(firstSweep, { created: 1, skipped: 1, failed: 0 });

  const postCall = gustoMock.calls.find((c) => c.method === "POST");
  assert.ok(postCall);
  assert.deepEqual(postCall.body, {
    first_name: "Maya",
    last_name: "Patel",
    email: "maya.patel@example.com",
    self_onboarding: true,
  });
  assert.equal("ssn" in postCall.body, false);

  const secondSweep = await sweepHiresToHris({
    pennyats,
    hris: {
      provider: "gusto",
      companyId: "comp-uuid-1",
      accessToken: "gusto_tok_123",
      baseUrl: "https://api.gusto-demo.com",
    },
    fetchImpl: gustoMock.fetchImpl,
  });
  assert.deepEqual(secondSweep, { created: 0, skipped: 2, failed: 0 });
  assert.equal(gustoMock.calls.filter((c) => c.method === "POST").length, 1);
});

test("HRIS BambooHR: creates employee when key lacks candidates:read (email gracefully omitted) and parses Location header", async () => {
  const pennyatsMock = createMockFetch((call) => {
    if (call.pathname === `/api/v1/hires/${SAMPLE_HIRE.id}`) {
      return jsonResponse(200, SAMPLE_HIRE);
    }
    if (call.pathname.startsWith("/api/v1/candidates/")) {
      return jsonResponse(403, { error: { code: "missing_scope", message: "Missing candidates:read" } });
    }
    return jsonResponse(404, {});
  });

  const bambooMock = createMockFetch((call) => {
    const expectedBasic = `Basic ${Buffer.from("bamboo_key_abc:x").toString("base64")}`;
    assert.equal(call.headers.authorization, expectedBasic);
    if (call.method === "POST" && call.pathname === "/api/gateway.php/acme/v1/employees/") {
      return new Response(null, {
        status: 201,
        headers: { Location: "https://api.bamboohr.com/api/gateway.php/acme/v1/employees/429" },
      });
    }
    return jsonResponse(404, {});
  });

  const pennyats = createPennyAtsClient({
    baseUrl: "https://ats.example.test",
    apiKey: "pats_hires_only",
    agentName: "test-hris-bamboohr",
    fetchImpl: pennyatsMock.fetchImpl,
  });

  const outcome = await syncHireToHris({
    pennyats,
    hris: {
      provider: "bamboohr",
      companyDomain: "acme",
      apiKey: "bamboo_key_abc",
    },
    hireId: SAMPLE_HIRE.id,
    fetchImpl: bambooMock.fetchImpl,
  });

  assert.deepEqual(outcome, { status: "created", hireId: SAMPLE_HIRE.id, externalId: "429" });
  assert.equal(bambooMock.calls.length, 1);
  assert.deepEqual(bambooMock.calls[0].body, {
    firstName: "Maya",
    lastName: "Patel",
    jobTitle: "Founding Product Engineer",
    hireDate: "2027-02-01",
    employeeStatusDate: "2027-02-01",
    department: "Engineering",
    location: "San Francisco, CA",
    employmentHistoryStatus: "Full-Time",
  });
});

test("Slack handoff: posts channel announcement and welcome thread reply, never fetching candidate contact details", async () => {
  const pennyatsMock = createMockFetch((call) => {
    if (call.pathname === `/api/v1/hires/${SAMPLE_HIRE.id}`) return jsonResponse(200, SAMPLE_HIRE);
    if (call.pathname === `/api/v1/hires/${CANCELLED_HIRE.id}`) return jsonResponse(200, CANCELLED_HIRE);
    return jsonResponse(404, {});
  });

  let seq = 0;
  const slackMock = createMockFetch((call) => {
    assert.equal(call.headers.authorization, "Bearer xoxb-mock-token");
    seq++;
    return jsonResponse(200, { ok: true, ts: `1700000000.000${seq}` });
  });

  const pennyats = createPennyAtsClient({
    baseUrl: "https://ats.example.test",
    apiKey: "pats_slack_key",
    agentName: "test-slack",
    fetchImpl: pennyatsMock.fetchImpl,
  });

  const out = await notifySlackForHire({
    pennyats,
    slack: {
      mode: "bot",
      botToken: "xoxb-mock-token",
      channelId: "C099WELCOME",
    },
    hireId: SAMPLE_HIRE.id,
    fetchImpl: slackMock.fetchImpl,
  });

  assert.deepEqual(out, { status: "posted", hireId: SAMPLE_HIRE.id, threadTs: "1700000000.0001" });
  assert.equal(slackMock.calls.length, 2);
  assert.equal(slackMock.calls[0].body.channel, "C099WELCOME");
  assert.equal(slackMock.calls[0].body.thread_ts, undefined);
  assert.match(slackMock.calls[0].body.text, /Maya Patel/);
  assert.match(slackMock.calls[0].body.text, /Founding Product Engineer/);
  assert.equal(slackMock.calls[1].body.thread_ts, "1700000000.0001");
  assert.match(slackMock.calls[1].body.text, /Welcome thread/);
  assert.equal(pennyatsMock.calls.some((c) => c.pathname.includes("/candidates/")), false);

  const cancelledOut = await notifySlackForHire({
    pennyats,
    slack: {
      mode: "bot",
      botToken: "xoxb-mock-token",
      channelId: "C099WELCOME",
    },
    hireId: CANCELLED_HIRE.id,
    fetchImpl: slackMock.fetchImpl,
  });
  assert.deepEqual(cancelledOut, { status: "skipped", hireId: CANCELLED_HIRE.id, reason: "status_cancelled" });
  const formatted = buildSlackMessages(CANCELLED_HIRE);
  assert.doesNotMatch(formatted.announcement, /competing offer/i);
});

test("IT ticket handoff: supports generic webhook (provision + cancel without internal notes) and Jira Cloud v3 with JQL deduplication", async () => {
  const pennyatsMock = createMockFetch((call) => {
    if (call.pathname === "/api/v1/hires") {
      return jsonResponse(200, { data: [SAMPLE_HIRE], next_cursor: null });
    }
    if (call.pathname === `/api/v1/hires/${SAMPLE_HIRE.id}`) return jsonResponse(200, SAMPLE_HIRE);
    if (call.pathname === `/api/v1/hires/${CANCELLED_HIRE.id}`) return jsonResponse(200, CANCELLED_HIRE);
    return jsonResponse(404, {});
  });

  const genericItMock = createMockFetch(() => jsonResponse(201, { key: "IT-101" }));

  const jiraIssues: Array<{ key: string; summary: string }> = [];
  const jiraMock = createMockFetch((call) => {
    if (call.method === "GET" && call.pathname === "/rest/api/3/search/jql") {
      assert.match(call.search, /fields=key/);
      return jsonResponse(200, { issues: jiraIssues });
    }
    if (call.method === "POST" && call.pathname === "/rest/api/3/issue") {
      const created = { key: "OPS-42", summary: call.body.fields.summary };
      jiraIssues.push(created);
      return jsonResponse(201, { key: created.key });
    }
    return jsonResponse(404, {});
  });

  const pennyats = createPennyAtsClient({
    baseUrl: "https://ats.example.test",
    apiKey: "pats_it_key",
    agentName: "test-it",
    fetchImpl: pennyatsMock.fetchImpl,
  });

  const webhookCreated = await syncItTicketForHire({
    pennyats,
    ticket: { provider: "webhook", webhookUrl: "https://helpdesk.example.test/tickets", bearerToken: "it_tok_99" },
    hireId: SAMPLE_HIRE.id,
    fetchImpl: genericItMock.fetchImpl,
  });
  assert.deepEqual(webhookCreated, { status: "created", hireId: SAMPLE_HIRE.id, ticketKey: "IT-101" });
  assert.equal(genericItMock.calls[0].headers["idempotency-key"], `pennyats-hire-${SAMPLE_HIRE.id}`);
  assert.equal(genericItMock.calls[0].headers.authorization, "Bearer it_tok_99");
  assert.equal(genericItMock.calls[0].body.action, "provision");

  const webhookCancelled = await syncItTicketForHire({
    pennyats,
    ticket: { provider: "webhook", webhookUrl: "https://helpdesk.example.test/tickets" },
    hireId: CANCELLED_HIRE.id,
    eventType: "hire.cancelled",
    fetchImpl: genericItMock.fetchImpl,
  });
  assert.deepEqual(webhookCancelled, { status: "cancelled_notified", hireId: CANCELLED_HIRE.id });
  assert.equal("cancelled_reason" in genericItMock.calls[1].body.hire, false);
  assert.doesNotMatch(JSON.stringify(buildGenericItTicketPayload(CANCELLED_HIRE, "cancel")), /competing offer/i);

  const jiraPayload = buildJiraIssuePayload(SAMPLE_HIRE, "OPS", "Task");
  assert.equal(jiraPayload.fields.description.type, "doc");
  assert.equal(jiraPayload.fields.project.key, "OPS");

  const firstJira = await sweepHiresToItTickets({
    pennyats,
    ticket: {
      provider: "jira",
      baseUrl: "https://acme.atlassian.net",
      email: "ops@example.com",
      apiToken: "jira_tok_1",
      projectKey: "OPS",
    },
    fetchImpl: jiraMock.fetchImpl,
  });
  assert.deepEqual(firstJira, { created: 1, skipped: 0, failed: 0 });

  const secondJira = await sweepHiresToItTickets({
    pennyats,
    ticket: {
      provider: "jira",
      baseUrl: "https://acme.atlassian.net",
      email: "ops@example.com",
      apiToken: "jira_tok_1",
      projectKey: "OPS",
    },
    fetchImpl: jiraMock.fetchImpl,
  });
  assert.deepEqual(secondJira, { created: 0, skipped: 1, failed: 0 });
});
