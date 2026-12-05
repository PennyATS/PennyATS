/**
 * Reference integration: hand off new hires from PennyATS to Gusto or BambooHR (#275).
 *
 * PennyATS is not an HRIS: payroll, benefits, tax forms, bank accounts, and SSNs stay in the HRIS.
 * This script reads only hire logistics (`hires:read`) and optional personal contact email
 * (`candidates:read`), creates the starter employee record in Gusto or BambooHR, and lets the HRIS
 * invite the new hire to self-onboard their sensitive information directly there.
 *
 * Webhook mode (listens for `hire.created`):
 *   PENNYATS_URL=http://localhost:3000 PENNYATS_API_KEY=pats_... WEBHOOK_SECRET=whsec_... \
 *   GUSTO_COMPANY_ID=... GUSTO_ACCESS_TOKEN=... \
 *     pnpm --filter @pennyats/examples hris --provider gusto --port 4020
 *
 * Sweep mode (creates any active/pending/preboarding hires not yet in the HRIS):
 *   PENNYATS_URL=http://localhost:3000 PENNYATS_API_KEY=pats_... \
 *   BAMBOOHR_COMPANY_DOMAIN=acme BAMBOOHR_API_KEY=... \
 *     pnpm --filter @pennyats/examples hris --provider bamboohr --sweep [--job <id>]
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
  hireContactEmail,
  hireDisplayName,
  splitFullName,
  type HireRecord,
  type HireTypeValue,
  type PennyAtsClient,
} from "../shared/pennyats.js";

export type HrisProvider = "gusto" | "bamboohr";

export type GustoConfig = {
  provider: "gusto";
  companyId: string;
  accessToken: string;
  baseUrl?: string;
  apiVersion?: string;
  selfOnboarding?: boolean;
};

export type BambooHrConfig = {
  provider: "bamboohr";
  companyDomain: string;
  apiKey: string;
  baseUrl?: string;
};

export type HrisConfig = GustoConfig | BambooHrConfig;

export type HrisSyncOutcome =
  | { status: "created"; hireId: string; externalId: string | null }
  | { status: "skipped"; hireId: string; reason: string }
  | { status: "failed"; hireId: string; error: string };

const BAMBOOHR_STATUS_MAP: Record<HireTypeValue, string> = {
  full_time: "Full-Time",
  part_time: "Part-Time",
  contract: "Contractor",
  contractor: "Contractor",
  internship: "Intern",
  intern: "Intern",
  temporary: "Temporary",
  other: "Other",
};

/** Build the Gusto `POST /v1/companies/{company_id}/employees` body. Never includes SSN or pay. */
export function buildGustoEmployeePayload(hire: HireRecord, email: string | null, selfOnboarding = true) {
  const { firstName, lastName } = splitFullName(hireDisplayName(hire));
  const payload = {
    first_name: firstName,
    last_name: lastName,
    ...(email ? { email } : {}),
    self_onboarding: selfOnboarding,
  };
  assertSafeOutboundPayload(payload, "gusto");
  return payload;
}

/** Build the BambooHR `POST /api/gateway.php/{domain}/v1/employees/` body. Never includes SSN or pay. */
export function buildBambooHrEmployeePayload(hire: HireRecord, email: string | null) {
  const { firstName, lastName } = splitFullName(hireDisplayName(hire));
  const employmentStatus = hire.hire_type ? BAMBOOHR_STATUS_MAP[hire.hire_type] : undefined;
  const payload = {
    firstName,
    lastName,
    jobTitle: hire.job_title,
    ...(email ? { email } : {}),
    ...(hire.start_date ? { hireDate: hire.start_date, employeeStatusDate: hire.start_date } : {}),
    ...(hire.department ? { department: hire.department } : {}),
    ...(hire.location ? { location: hire.location } : {}),
    ...(employmentStatus ? { employmentHistoryStatus: employmentStatus } : {}),
  };
  assertSafeOutboundPayload(payload, "bamboohr");
  return payload;
}

async function syncToGusto(
  hire: HireRecord,
  email: string | null,
  config: GustoConfig,
  fetchFn: typeof fetch,
): Promise<HrisSyncOutcome> {
  const baseUrl = (config.baseUrl ?? "https://api.gusto.com").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${config.accessToken}`,
    "X-Gusto-API-Version": config.apiVersion ?? "2026-06-15",
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  if (email) {
    const listRes = await fetchFn(`${baseUrl}/v1/companies/${encodeURIComponent(config.companyId)}/employees`, {
      method: "GET",
      headers,
    });
    if (listRes.ok) {
      const existing = (await listRes.json().catch(() => [])) as Array<{ uuid?: string; email?: string | null }>;
      const match = Array.isArray(existing)
        ? existing.find((emp) => emp.email && emp.email.toLowerCase() === email.toLowerCase())
        : undefined;
      if (match) {
        return { status: "skipped", hireId: hire.id, reason: `already_in_gusto:${match.uuid ?? "existing"}` };
      }
    }
  }

  const body = buildGustoEmployeePayload(hire, email, config.selfOnboarding ?? true);
  const res = await fetchFn(`${baseUrl}/v1/companies/${encodeURIComponent(config.companyId)}/employees`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as any;
  if (res.status === 201 || res.status === 200) {
    return { status: "created", hireId: hire.id, externalId: typeof json?.uuid === "string" ? json.uuid : null };
  }
  return {
    status: "failed",
    hireId: hire.id,
    error: json?.errors?.[0]?.message ?? json?.message ?? `Gusto HTTP ${res.status}`,
  };
}

async function syncToBambooHr(
  hire: HireRecord,
  email: string | null,
  config: BambooHrConfig,
  fetchFn: typeof fetch,
): Promise<HrisSyncOutcome> {
  const baseUrl = (config.baseUrl ?? "https://api.bamboohr.com").replace(/\/+$/, "");
  const auth = Buffer.from(`${config.apiKey}:x`).toString("base64");
  const headers = {
    Authorization: `Basic ${auth}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  if (email) {
    const dirRes = await fetchFn(
      `${baseUrl}/api/gateway.php/${encodeURIComponent(config.companyDomain)}/v1/employees/directory`,
      { method: "GET", headers },
    );
    if (dirRes.ok) {
      const dir = (await dirRes.json().catch(() => null)) as { employees?: Array<{ id?: string; workEmail?: string | null }> } | null;
      const match = dir?.employees?.find((emp) => emp.workEmail && emp.workEmail.toLowerCase() === email.toLowerCase());
      if (match) {
        return { status: "skipped", hireId: hire.id, reason: `already_in_bamboohr:${match.id ?? "existing"}` };
      }
    }
  }

  const body = buildBambooHrEmployeePayload(hire, email);
  const res = await fetchFn(
    `${baseUrl}/api/gateway.php/${encodeURIComponent(config.companyDomain)}/v1/employees/`,
    { method: "POST", headers, body: JSON.stringify(body) },
  );
  if (res.status === 201 || res.status === 200) {
    const location = res.headers.get("location") ?? "";
    const idMatch = /\/employees\/([^/?#]+)\/?$/.exec(location);
    return { status: "created", hireId: hire.id, externalId: idMatch?.[1] ?? null };
  }
  const text = await res.text().catch(() => "");
  return { status: "failed", hireId: hire.id, error: text.slice(0, 200) || `BambooHR HTTP ${res.status}` };
}

/** Hand off one hire record to the configured HRIS provider. */
export async function syncHireToHris(opts: {
  pennyats: PennyAtsClient;
  hris: HrisConfig;
  hireId: string;
  syncedHireIds?: Set<string>;
  fetchImpl?: typeof fetch;
}): Promise<HrisSyncOutcome> {
  if (opts.syncedHireIds?.has(opts.hireId)) {
    return { status: "skipped", hireId: opts.hireId, reason: "already_synced_in_session" };
  }
  const hire = await opts.pennyats.getHire(opts.hireId);
  if (!hire) return { status: "skipped", hireId: opts.hireId, reason: "not_visible_or_not_found" };
  if (hire.status === "cancelled" || hire.status === "no_show") {
    return { status: "skipped", hireId: hire.id, reason: `status_${hire.status}` };
  }
  const email = hireContactEmail(hire) ?? (await opts.pennyats.getCandidateEmail(hire.candidate_id));
  const fetchFn = opts.fetchImpl ?? fetch;
  const outcome =
    opts.hris.provider === "gusto"
      ? await syncToGusto(hire, email, opts.hris, fetchFn)
      : await syncToBambooHr(hire, email, opts.hris, fetchFn);
  if (outcome.status === "created") opts.syncedHireIds?.add(hire.id);
  return outcome;
}

/** Sweep every visible hire in PennyATS and push active/pending/preboarding hires to the HRIS. */
export async function sweepHiresToHris(opts: {
  pennyats: PennyAtsClient;
  hris: HrisConfig;
  jobId?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ created: number; skipped: number; failed: number }> {
  const hires = await opts.pennyats.listHires({ jobId: opts.jobId });
  const counts = { created: 0, skipped: 0, failed: 0 };
  const syncedHireIds = new Set<string>();
  for (const hire of hires) {
    if (hire.status === "cancelled" || hire.status === "no_show") {
      counts.skipped++;
      continue;
    }
    const outcome = await syncHireToHris({
      pennyats: opts.pennyats,
      hris: opts.hris,
      hireId: hire.id,
      syncedHireIds,
      fetchImpl: opts.fetchImpl,
    });
    counts[outcome.status]++;
  }
  return counts;
}

function parseHrisConfigFromEnv(providerArg: string | undefined): HrisConfig {
  const provider = (providerArg ?? process.env.HRIS_PROVIDER ?? "").toLowerCase();
  if (provider === "gusto") {
    const companyId = process.env.GUSTO_COMPANY_ID ?? "";
    const accessToken = process.env.GUSTO_ACCESS_TOKEN ?? "";
    if (!companyId || !accessToken) {
      throw new Error("Set GUSTO_COMPANY_ID and GUSTO_ACCESS_TOKEN for --provider gusto.");
    }
    return {
      provider: "gusto",
      companyId,
      accessToken,
      baseUrl: process.env.GUSTO_BASE_URL,
      apiVersion: process.env.GUSTO_API_VERSION,
      selfOnboarding: process.env.GUSTO_SELF_ONBOARDING !== "false",
    };
  }
  if (provider === "bamboohr") {
    const companyDomain = process.env.BAMBOOHR_COMPANY_DOMAIN ?? "";
    const apiKey = process.env.BAMBOOHR_API_KEY ?? "";
    if (!companyDomain || !apiKey) {
      throw new Error("Set BAMBOOHR_COMPANY_DOMAIN and BAMBOOHR_API_KEY for --provider bamboohr.");
    }
    return {
      provider: "bamboohr",
      companyDomain,
      apiKey,
      baseUrl: process.env.BAMBOOHR_BASE_URL,
    };
  }
  throw new Error('Pass --provider gusto or --provider bamboohr (or set HRIS_PROVIDER).');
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
  const hris = parseHrisConfigFromEnv(arg("provider"));
  const pennyats = createPennyAtsClient({ baseUrl, apiKey, agentName: `example-hris-${hris.provider}` });

  if (process.argv.includes("--sweep")) {
    const summary = await sweepHiresToHris({ pennyats, hris, jobId: arg("job") });
    console.log(JSON.stringify(summary));
    process.exitCode = summary.failed ? 1 : 0;
  } else if (arg("hire")) {
    const outcome = await syncHireToHris({ pennyats, hris, hireId: arg("hire")! });
    console.log(JSON.stringify(outcome));
    process.exitCode = outcome.status === "failed" ? 1 : 0;
  } else {
    const signingSecret = process.env.WEBHOOK_SECRET ?? "";
    if (!signingSecret) {
      console.error("Set WEBHOOK_SECRET to run in webhook mode, or pass --sweep.");
      process.exit(1);
    }
    const port = Number(arg("port") ?? process.env.PORT ?? 4020);
    const deduper = createEventDeduper();
    const syncedHireIds = new Set<string>();
    const server = createServer((req, res) => {
      handleSignedWebhookRequest({
        req,
        res,
        signingSecret,
        onEvent: (event) => {
          if (!deduper.begin(event.id)) return;
          if (event.data?.test === true) {
            deduper.mark(event.id);
            console.error(`hris (${hris.provider}): verified synthetic test event ${event.id}`);
            return;
          }
          if (event.type !== "hire.created" || typeof event.data?.hire_id !== "string") {
            deduper.mark(event.id);
            return;
          }
          void syncHireToHris({ pennyats, hris, hireId: event.data.hire_id, syncedHireIds }).then(
            (out) => {
              if (out.status === "failed") deduper.release(event.id);
              else deduper.mark(event.id);
              console.error(`hris (${hris.provider}): ${out.status} hire ${out.hireId}`);
            },
            (err) => {
              deduper.release(event.id);
              console.error(`hris (${hris.provider}) failed:`, err);
            },
          );
        },
      });
    });
    server.listen(port, "127.0.0.1", () => {
      const boundPort = (server.address() as AddressInfo).port;
      console.error(`example hris (${hris.provider}) listening on http://127.0.0.1:${boundPort}/webhooks`);
    });
  }
}
