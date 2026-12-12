/**
 * End-to-end verification for #359 (Agency portal 2/4):
 * - Admin management across UI, scoped REST, and real MCP (with destructive confirmation)
 * - Two agencies, known fixtures (assigned, unassigned, confidential jobs + canary candidates/notes/fee terms)
 * - External recruiter single-use invite acceptance, browser portal, REST (`pata_`), and real MCP SDK client
 * - Strict denial of staff routes, cross-agency jobs, internal candidates/notes, and immediate revocation
 * - Audit log completeness and redaction (no credentials, no PII, no fee terms text)
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { desc, eq, inArray } from "drizzle-orm";
import { agencies, applications, auditLog, candidates, jobs, notes } from "@pennyats/db";
import { expect, newClientContext, test } from "./fixtures";
import { ALL_SCOPES, db, deleteKeys, makeKey, scopesForRole, seededUsers } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const APP_URL = "http://127.0.0.1:3100";
const mcpDir = join(__dirname, "../../../../packages/mcp");

function serverEnv(extra: Record<string, string>) {
  const keep = ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "HOME", "USERPROFILE", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"];
  const env: Record<string, string> = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
  return { ...env, PENNYATS_URL: APP_URL, ...extra };
}

async function stdioClient(apiKey: string, flags: string[] = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/cli.ts", ...flags],
    cwd: mcpDir,
    env: serverEnv({ PENNYATS_API_KEY: apiKey }),
    stderr: "pipe",
  });
  const client = new Client({ name: "agency-integration-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = result.content.map((c) => c.text).join("\n");
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Plain-text error
  }
  return { isError: Boolean(result.isError), text, json };
}

const tag = randomUUID().slice(0, 8);
const FEE_TERMS_CANARY_A = `CONFIDENTIAL_FEE_TERMS_ALPHA_${tag}`;
const FEE_TERMS_CANARY_B = `CONFIDENTIAL_FEE_TERMS_BETA_${tag}`;
const CANDIDATE_CANARY = `Canary Internal Candidate ${tag}`;
const NOTE_CANARY = `CANARY_INTERNAL_NOTE_${tag}`;
const RECRUITER_A_EMAIL = `agency-a-${tag}@partner-alpha.example.test`;
const RECRUITER_B_EMAIL = `agency-b-${tag}@partner-beta.example.test`;
const RECRUITER_A_PASSWORD = `Alpha-Partner-Pass-${tag}!9`;
const RECRUITER_B_PASSWORD = `Beta-Partner-Pass-${tag}!9`;

let people: Awaited<ReturnType<typeof seededUsers>>;
let adminKey = "";
let staffRecruiterKey = "";
const staffKeyIds: string[] = [];
const createdJobIds: string[] = [];
const createdAgencyIds: string[] = [];
let canaryCandidateId = "";

let jobA = { id: "", title: `Agency Role Alpha ${tag}` };
let jobB = { id: "", title: `Agency Role Beta ${tag}` };
let confidentialJob = { id: "", title: `Confidential Exec ${tag}` };

let agencyAId = "";
let agencyBId = "";
let invitePathA = "";
let invitePathB = "";
let recruiterAId = "";
let recruiterBId = "";
let agencyKeyA = "";
let agencyKeyB = "";

test.beforeAll(async () => {
  people = await seededUsers();
  const a = await makeKey(people.admin.id, ALL_SCOPES, { name: `agency-admin-${tag}` });
  const r = await makeKey(people.recruiter.id, scopesForRole("recruiter"), { name: `agency-staff-rec-${tag}` });
  staffKeyIds.push(a.id, r.id);
  adminKey = a.key;
  staffRecruiterKey = r.key;

  const inserted = await db
    .insert(jobs)
    .values([
      {
        title: jobA.title,
        slug: `agency-role-a-${tag}`,
        status: "open" as const,
        confidential: false,
        compCurrency: "USD",
        compMin: 185000,
        compMax: 225000,
        internalNotes: `COMP_SECRET_${tag}`,
      },
      {
        title: jobB.title,
        slug: `agency-role-b-${tag}`,
        status: "open" as const,
        confidential: false,
      },
      {
        title: confidentialJob.title,
        slug: `agency-conf-${tag}`,
        status: "open" as const,
        confidential: true,
      },
    ])
    .returning({ id: jobs.id });
  jobA.id = inserted[0].id;
  jobB.id = inserted[1].id;
  confidentialJob.id = inserted[2].id;
  createdJobIds.push(jobA.id, jobB.id, confidentialJob.id);

  const [cand] = await db
    .insert(candidates)
    .values({ fullName: CANDIDATE_CANARY, email: `canary-${tag}@internal.example.test` })
    .returning({ id: candidates.id });
  canaryCandidateId = cand.id;
  await db.insert(applications).values({ candidateId: cand.id, jobId: jobA.id, status: "active" });
  await db.insert(notes).values({ candidateId: cand.id, authorId: people.recruiter.id, body: NOTE_CANARY });
});

test.afterAll(async () => {
  await deleteKeys(staffKeyIds);
  if (canaryCandidateId) await db.delete(candidates).where(eq(candidates.id, canaryCandidateId));
  if (createdAgencyIds.length) await db.delete(agencies).where(inArray(agencies.id, createdAgencyIds));
  if (createdJobIds.length) await db.delete(jobs).where(inArray(jobs.id, createdJobIds));
});

test("admin REST manages agencies, fee terms, ownership window, job grants, and invites; non-admins are refused", async ({ request }) => {
  // Unauthorized staff recruiter cannot list or create agencies or update settings
  const deniedList = await request.get(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${staffRecruiterKey}` },
  });
  expect(deniedList.status()).toBe(403);
  const deniedCreate = await request.post(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${staffRecruiterKey}` },
    data: { name: "Unauthorized Agency" },
  });
  expect(deniedCreate.status()).toBe(403);

  // Admin updates ownership window and restores default 90
  const s1 = await request.patch(`${APP_URL}/api/v1/agencies/settings`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { ownership_days: 60 },
  });
  expect(s1.status()).toBe(200);
  expect(await s1.json()).toEqual({ ownership_days: 60 });
  const s2 = await request.patch(`${APP_URL}/api/v1/agencies/settings`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { ownership_days: 90 },
  });
  expect(s2.status()).toBe(200);

  // Invalid fee combination is rejected (percentage with currency)
  const badFee = await request.post(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { name: "Bad Fee", fee_basis: "percentage", fee_rate: 20, fee_currency: "USD" },
  });
  expect(badFee.status()).toBe(400);

  // Create Agency A (percentage) and Agency B (flat)
  const resA = await request.post(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: {
      name: `Alpha Partners ${tag}`,
      fee_basis: "percentage",
      fee_rate: 20,
      fee_effective_date: "2026-01-01",
      fee_terms: FEE_TERMS_CANARY_A,
    },
  });
  expect(resA.status()).toBe(201);
  const bodyA = await resA.json();
  agencyAId = bodyA.id;
  createdAgencyIds.push(agencyAId);
  expect(bodyA.fee_terms).toBe(FEE_TERMS_CANARY_A);

  const resB = await request.post(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: {
      name: `Beta Search ${tag}`,
      fee_basis: "flat",
      fee_rate: 15000,
      fee_currency: "USD",
      fee_effective_date: "2026-02-01",
      fee_terms: FEE_TERMS_CANARY_B,
    },
  });
  expect(resB.status()).toBe(201);
  const bodyB = await resB.json();
  agencyBId = bodyB.id;
  createdAgencyIds.push(agencyBId);

  // Assign jobA -> Agency A, jobB -> Agency B (confidentialJob remains unassigned)
  expect(
    (await request.post(`${APP_URL}/api/v1/agencies/${agencyAId}/jobs`, {
      headers: { Authorization: `Bearer ${adminKey}` },
      data: { job_id: jobA.id },
    })).status(),
  ).toBe(201);
  expect(
    (await request.post(`${APP_URL}/api/v1/agencies/${agencyBId}/jobs`, {
      headers: { Authorization: `Bearer ${adminKey}` },
      data: { job_id: jobB.id },
    })).status(),
  ).toBe(201);

  // Invite recruiters for Agency A and Agency B
  const invA = await request.post(`${APP_URL}/api/v1/agencies/${agencyAId}/recruiters`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { email: RECRUITER_A_EMAIL, name: "Alex Alpha" },
  });
  expect(invA.status()).toBe(201);
  invitePathA = (await invA.json()).invite_path;

  const invB = await request.post(`${APP_URL}/api/v1/agencies/${agencyBId}/recruiters`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { email: RECRUITER_B_EMAIL, name: "Blair Beta" },
  });
  expect(invB.status()).toBe(201);
  invitePathB = (await invB.json()).invite_path;
});

test("browser UI: non-admin cannot open /settings/agencies; agency recruiter accepts single-use invite, sees only assigned job, and is blocked from staff routes", async ({ browser, request }) => {
  // 1. Non-admin employee is forbidden from /settings/agencies
  const staffCtx = await newClientContext(browser);
  const staffPage = await staffCtx.newPage();
  await staffPage.goto("/login");
  await staffPage.getByLabel("Email").fill("recruiter@example.com");
  await staffPage.getByLabel("Password").fill("pennyats-demo");
  await staffPage.getByRole("button", { name: "Sign in" }).click();
  await expect(staffPage).not.toHaveURL(/\/login/);
  const settingsResp = await staffPage.goto("/settings/agencies");
  expect(settingsResp?.status()).toBe(403);
  await staffCtx.close();

  // 2. Agency A recruiter accepts invite in a fresh browser context
  const agencyACtx = await newClientContext(browser);
  const agencyAPage = await agencyACtx.newPage();
  await agencyAPage.goto(invitePathA);
  await agencyAPage.getByLabel(/choose a password/i).fill(RECRUITER_A_PASSWORD);
  await agencyAPage.getByRole("button", { name: /activate agency account/i }).click();
  await expect(agencyAPage).toHaveURL(/\/agency$/);

  // Portal shows ONLY jobA, never jobB, confidentialJob, internal candidate, note, comp, or fee terms
  const portalText = await agencyAPage.locator("body").innerText();
  expect(portalText).toContain(jobA.title);
  expect(portalText).toContain(jobA.id);
  expect(portalText).not.toContain(jobB.title);
  expect(portalText).not.toContain(confidentialJob.title);
  expect(portalText).not.toContain(CANDIDATE_CANARY);
  expect(portalText).not.toContain(NOTE_CANARY);
  expect(portalText).not.toContain(FEE_TERMS_CANARY_A);
  expect(portalText).not.toContain("185000");

  // Invite is strictly single-use
  await agencyAPage.goto(invitePathA);
  await expect(agencyAPage.getByText(/invite unavailable/i)).toBeVisible();

  // Staff routes remain inaccessible to the agency browser session
  for (const staffPath of ["/jobs", "/candidates", "/settings/agencies", "/reports"]) {
    await agencyAPage.goto(staffPath);
    expect(new URL(agencyAPage.url()).pathname).toBe("/login");
  }

  // 3. Agency B recruiter accepts invite as well
  const agencyBCtx = await newClientContext(browser);
  const agencyBPage = await agencyBCtx.newPage();
  await agencyBPage.goto(invitePathB);
  await agencyBPage.getByLabel(/choose a password/i).fill(RECRUITER_B_PASSWORD);
  await agencyBPage.getByRole("button", { name: /activate agency account/i }).click();
  await expect(agencyBPage).toHaveURL(/\/agency$/);
  await expect(agencyBPage.getByTestId("agency-assigned-jobs").getByText(jobB.title)).toBeVisible();
  expect(await agencyBPage.locator("body").innerText()).not.toContain(jobA.title);

  // Fetch recruiter IDs and issue agency API keys via admin REST
  const detailA = await (await request.get(`${APP_URL}/api/v1/agencies/${agencyAId}`, { headers: { Authorization: `Bearer ${adminKey}` } })).json();
  const detailB = await (await request.get(`${APP_URL}/api/v1/agencies/${agencyBId}`, { headers: { Authorization: `Bearer ${adminKey}` } })).json();
  recruiterAId = detailA.recruiters[0].id;
  recruiterBId = detailB.recruiters[0].id;

  const keyARes = await request.post(`${APP_URL}/api/v1/agencies/${agencyAId}/recruiters/${recruiterAId}/keys`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { name: "Alpha Integration Key" },
  });
  expect(keyARes.status()).toBe(201);
  agencyKeyA = (await keyARes.json()).key;
  expect(agencyKeyA).toMatch(/^pata_/);

  const keyBRes = await request.post(`${APP_URL}/api/v1/agencies/${agencyBId}/recruiters/${recruiterBId}/keys`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { name: "Beta Integration Key" },
  });
  expect(keyBRes.status()).toBe(201);
  agencyKeyB = (await keyBRes.json()).key;

  // 4. Agency REST returns exact { id, title } keys only and denies staff routes
  const restA = await request.get(`${APP_URL}/api/v1/agency/jobs`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
  });
  expect(restA.status()).toBe(200);
  const restABody = await restA.json();
  expect(restABody).toEqual({ data: [{ id: jobA.id, title: jobA.title }] });
  expect(Object.keys(restABody.data[0]).sort()).toEqual(["id", "title"]);

  // Agency key is refused on ALL staff REST routes
  for (const staffApi of ["/api/v1/jobs", "/api/v1/candidates", "/api/v1/me", "/api/v1/agencies"]) {
    const denied = await request.get(`${APP_URL}${staffApi}`, {
      headers: { Authorization: `Bearer ${agencyKeyA}` },
    });
    expect(denied.status(), staffApi).toBe(401);
  }
  // Staff key is refused on external agency REST route
  const staffOnAgency = await request.get(`${APP_URL}/api/v1/agency/jobs`, {
    headers: { Authorization: `Bearer ${adminKey}` },
  });
  expect(staffOnAgency.status()).toBe(401);

  // 5. Real MCP SDK client: agency key sees ONLY assigned job and cannot call staff tools
  const agencyMcp = await stdioClient(agencyKeyA);
  try {
    const mcpJobs = await callTool(agencyMcp, "list_agency_assigned_jobs");
    expect(mcpJobs.isError).toBe(false);
    expect(mcpJobs.json).toEqual({ jobs: [{ id: jobA.id, title: jobA.title }] });
    expect(Object.keys(mcpJobs.json.jobs[0]).sort()).toEqual(["id", "title"]);

    for (const forbiddenTool of ["list_jobs", "search_candidates", "list_agencies"]) {
      const denied = await callTool(agencyMcp, forbiddenTool);
      expect(denied.isError, forbiddenTool).toBe(true);
    }

    // 6. Real MCP SDK client (admin, --read-write): destructive confirmation + immediate revocation
    const adminMcp = await stdioClient(adminKey, ["--read-write"]);
    try {
      // Preview without confirm: true does nothing
      const preview = await callTool(adminMcp, "revoke_agency_job", { agency_id: agencyAId, job_id: jobA.id });
      expect(preview.isError).toBe(false);
      expect(preview.json.confirmed).toBe(false);
      expect(preview.json.nothing_was_done).toBe(true);
      expect((await callTool(agencyMcp, "list_agency_assigned_jobs")).json.jobs).toHaveLength(1);

      // Confirmed revoke takes effect immediately on SAME session and SAME key
      const revoked = await callTool(adminMcp, "revoke_agency_job", { agency_id: agencyAId, job_id: jobA.id, confirm: true });
      expect(revoked.isError).toBe(false);
      expect((await callTool(agencyMcp, "list_agency_assigned_jobs")).json).toEqual({ jobs: [] });
      await agencyAPage.goto("/agency");
      await expect(agencyAPage.getByText(/no jobs are currently assigned/i)).toBeVisible();

      // Confirmed recruiter deactivation immediately revokes SAME browser session and SAME API key
      const deactivated = await callTool(adminMcp, "deactivate_agency_recruiter", {
        agency_id: agencyAId,
        recruiter_id: recruiterAId,
        confirm: true,
      });
      expect(deactivated.isError).toBe(false);
      const afterDeactRest = await request.get(`${APP_URL}/api/v1/agency/jobs`, {
        headers: { Authorization: `Bearer ${agencyKeyA}` },
      });
      expect(afterDeactRest.status()).toBe(401);
      await agencyAPage.goto("/agency");
      expect(new URL(agencyAPage.url()).pathname).toBe("/agency/login");

      // Confirmed agency disablement immediately revokes Agency B's key
      const disabledB = await callTool(adminMcp, "disable_agency", { agency_id: agencyBId, confirm: true });
      expect(disabledB.isError).toBe(false);
      const afterDisableB = await request.get(`${APP_URL}/api/v1/agency/jobs`, {
        headers: { Authorization: `Bearer ${agencyKeyB}` },
      });
      expect(afterDisableB.status()).toBe(401);
    } finally {
      await adminMcp.close();
    }
  } finally {
    await agencyMcp.close();
    await agencyACtx.close();
    await agencyBCtx.close();
  }

  // 7. Audit log verification: actions recorded, zero credentials/PII/fee-terms leaked
  const recentAudit = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100);
  const actions = new Set(recentAudit.map((e) => e.action));
  for (const expectedAction of [
    "agency_created",
    "agency_settings_changed",
    "agency_job_assigned",
    "agency_recruiter_invited",
    "agency_recruiter_invite_accepted",
    "agency_api_key_created",
    "agency_jobs_listed",
    "agency_access_denied",
    "agency_job_revoked",
    "agency_recruiter_status_changed",
    "agency_status_changed",
  ]) {
    expect(actions.has(expectedAction), `audit log should contain ${expectedAction}`).toBe(true);
  }
  const serialized = JSON.stringify(recentAudit);
  expect(serialized).not.toContain(FEE_TERMS_CANARY_A);
  expect(serialized).not.toContain(FEE_TERMS_CANARY_B);
  expect(serialized).not.toContain(agencyKeyA);
  expect(serialized).not.toContain(agencyKeyB);
  expect(serialized).not.toContain(RECRUITER_A_EMAIL);
  expect(serialized).not.toContain(RECRUITER_B_EMAIL);
  expect(serialized).not.toContain(RECRUITER_A_PASSWORD);
});
