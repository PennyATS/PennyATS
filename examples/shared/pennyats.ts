/**
 * Shared helpers for the Hire-to-Day-1 reference integrations (#275).
 *
 * Uses only PennyATS's public REST API and HMAC-SHA256 webhook signature header, with zero SDK
 * dependencies beyond Node's standard library. Never requests or forwards compensation, SSNs,
 * tax identifiers, bank details, government IDs, internal cancellation notes, or EEO data.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export type HireTypeValue =
  | "full_time"
  | "part_time"
  | "contract"
  | "contractor"
  | "internship"
  | "intern"
  | "temporary"
  | "other";

export type HireRecord = {
  id: string;
  application_id: string;
  candidate_id: string;
  /** Present on `/api/v1/hires` responses (#268); `full_name` is also accepted per `docs/onboarding/architecture.md`. */
  candidate_name?: string;
  full_name?: string;
  contact_email?: string | null;
  job_id: string;
  job_title: string;
  status: "pending" | "preboarding" | "active" | "completed" | "cancelled" | "no_show";
  start_date: string | null;
  manager_id?: string | null;
  manager_user_id?: string | null;
  manager_name?: string | null;
  hire_type: HireTypeValue | null;
  department: string | null;
  location: string | null;
  work_arrangement: "onsite" | "hybrid" | "remote" | null;
  cancelled_reason?: string | null;
  missing_fields?: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
  status_changed_at?: string;
};

export type WebhookEnvelope = {
  id: string;
  type: string;
  created_at: string;
  data: Record<string, unknown>;
};

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

const FORBIDDEN_OUTBOUND_KEYS =
  /ssn|social_security|tax_id|ein|routing_number|account_number|bank_account|iban|passport|license_number|national_id|i9|comp_amount|base_pay|salary|bonus|equity|eeo|cancelled_reason|cancel_note|decline_note/i;

export function hireDisplayName(hire: Pick<HireRecord, "full_name" | "candidate_name">): string {
  const raw = (hire.full_name ?? hire.candidate_name ?? "").trim();
  return raw || "New Hire";
}

export function hireContactEmail(hire: Pick<HireRecord, "contact_email">): string | null {
  return typeof hire.contact_email === "string" && hire.contact_email.trim() ? hire.contact_email.trim() : null;
}

/**
 * Guardrail against accidental forwarding of restricted personal, internal-note, or compensation
 * fields. Throws before any outbound HTTP call if a forbidden key appears anywhere in a payload.
 */
export function assertSafeOutboundPayload(value: unknown, path = "payload"): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeOutboundPayload(item, `${path}[${index}]`));
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_OUTBOUND_KEYS.test(key)) {
      throw new Error(`Refusing to send restricted field "${path}.${key}" to an external system.`);
    }
    assertSafeOutboundPayload(child, `${path}.${key}`);
  }
}

/** Verify the `PennyATS-Signature` header (`t=<unix_seconds>,v1=<hex_hmac_sha256>`). */
export function verifyWebhookSignature(
  signingSecret: string,
  body: string,
  header: string | undefined,
  opts: { toleranceSeconds?: number; nowSeconds?: number } = {},
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=", 2) as [string, string]));
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || !parts.v1) return false;
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > (opts.toleranceSeconds ?? 300)) return false;
  const expected = Buffer.from(createHmac("sha256", signingSecret).update(`${timestamp}.${body}`).digest("hex"));
  const given = Buffer.from(parts.v1);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Split a display name into first and last names for HRIS APIs that require both fields. */
export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const trimmed = fullName.trim().replace(/\s+/g, " ");
  if (!trimmed) return { firstName: "New", lastName: "Hire" };
  const space = trimmed.indexOf(" ");
  if (space < 0) return { firstName: trimmed, lastName: "-" };
  return {
    firstName: trimmed.slice(0, space),
    lastName: trimmed.slice(space + 1),
  };
}

export type PennyAtsClient = {
  getHire(hireId: string): Promise<HireRecord | null>;
  listHires(filters?: { jobId?: string; status?: HireRecord["status"] }): Promise<HireRecord[]>;
  getCandidateEmail(candidateId: string): Promise<string | null>;
};

export function createPennyAtsClient(opts: {
  baseUrl: string;
  apiKey: string;
  agentName: string;
  fetchImpl?: typeof fetch;
}): PennyAtsClient {
  const apiBase = `${opts.baseUrl.replace(/\/+$/, "")}/api/v1`;
  const fetchFn = opts.fetchImpl ?? fetch;

  async function request(path: string) {
    const res = await fetchFn(`${apiBase}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "X-PennyATS-Agent": opts.agentName,
      },
    });
    const json = (await res.json().catch(() => null)) as any;
    return { status: res.status, json };
  }

  return {
    async getHire(hireId: string): Promise<HireRecord | null> {
      const res = await request(`/hires/${encodeURIComponent(hireId)}`);
      if (res.status === 404) return null;
      if (res.status !== 200) {
        throw new Error(res.json?.error?.message ?? `GET /hires/${hireId} failed with HTTP ${res.status}`);
      }
      return res.json as HireRecord;
    },

    async listHires(filters: { jobId?: string; status?: HireRecord["status"] } = {}): Promise<HireRecord[]> {
      const out: HireRecord[] = [];
      let cursor: string | null = null;
      do {
        const q = new URLSearchParams({
          limit: "100",
          ...(filters.jobId ? { job_id: filters.jobId } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          ...(cursor ? { cursor } : {}),
        });
        const res = await request(`/hires?${q}`);
        if (res.status !== 200) {
          throw new Error(res.json?.error?.message ?? `GET /hires failed with HTTP ${res.status}`);
        }
        out.push(...((res.json?.data ?? []) as HireRecord[]));
        cursor = res.json?.next_cursor ?? null;
      } while (cursor);
      return out;
    },

    async getCandidateEmail(candidateId: string): Promise<string | null> {
      const res = await request(`/candidates/${encodeURIComponent(candidateId)}`);
      // Keys without `candidates:read` receive 403 (`missing_scope`); return null rather than failing.
      if (res.status === 403 || res.status === 404) return null;
      if (res.status !== 200) {
        throw new Error(res.json?.error?.message ?? `GET /candidates/${candidateId} failed with HTTP ${res.status}`);
      }
      return typeof res.json?.email === "string" && res.json.email.trim() ? res.json.email.trim() : null;
    },
  };
}

/**
 * Bounded event deduplicator that separates `inFlight` from `completed`, so a failed downstream
 * provider call can be retried via "Send again" (`redeliver`) without being dropped.
 */
export function createEventDeduper(maxEntries = 1000) {
  const completed = new Set<string>();
  const inFlight = new Set<string>();
  return {
    has(id: string): boolean {
      return completed.has(id) || inFlight.has(id);
    },
    begin(id: string): boolean {
      if (completed.has(id) || inFlight.has(id)) return false;
      inFlight.add(id);
      return true;
    },
    mark(id: string): void {
      inFlight.delete(id);
      if (completed.size >= maxEntries) {
        const oldest = completed.values().next().value;
        if (oldest !== undefined) completed.delete(oldest);
      }
      completed.add(id);
    },
    release(id: string): void {
      inFlight.delete(id);
    },
  };
}

/**
 * Read a bounded UTF-8 HTTP POST body, verify `PennyATS-Signature`, parse the JSON envelope,
 * and answer `200 ok` before running the async `onEvent` callback.
 */
export function handleSignedWebhookRequest(opts: {
  req: IncomingMessage;
  res: ServerResponse;
  signingSecret: string;
  maxBytes?: number;
  onEvent: (event: WebhookEnvelope) => void;
}): void {
  const { req, res, signingSecret, maxBytes = MAX_WEBHOOK_BODY_BYTES, onEvent } = opts;
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  let aborted = false;

  req.on("data", (chunk: Buffer | string) => {
    if (aborted) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    total += buf.length;
    if (total > maxBytes) {
      aborted = true;
      res.writeHead(413).end("payload too large");
      req.destroy();
      return;
    }
    chunks.push(buf);
  });

  req.on("end", () => {
    if (aborted) return;
    const body = Buffer.concat(chunks).toString("utf8");
    if (!verifyWebhookSignature(signingSecret, body, String(req.headers["pennyats-signature"] ?? ""))) {
      res.writeHead(401).end();
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      res.writeHead(400).end("invalid json");
      return;
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as Record<string, unknown>).id !== "string" ||
      typeof (parsed as Record<string, unknown>).type !== "string"
    ) {
      res.writeHead(400).end("invalid envelope");
      return;
    }
    res.writeHead(200).end("ok");
    const raw = parsed as Record<string, unknown>;
    const data = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? (raw.data as Record<string, unknown>) : {};
    onEvent({
      id: raw.id as string,
      type: raw.type as string,
      created_at: typeof raw.created_at === "string" ? raw.created_at : "",
      data,
    });
  });
}
