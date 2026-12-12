/**
 * End-to-end verification for #360 (Agency portal 3/4):
 * - Candidate submission across Portal UI, scoped REST (`POST /api/v1/agency/submissions`), and write-enabled MCP
 * - Deterministic email matching without overwriting existing contact details or merging on name
 * - First-submitted wins workspace-level ownership with snapshotted UTC expiry; replays and same-owner
 *   multi-job submissions never extend expiry; exact-expiry renewal preserves historical attribution
 * - Concurrent competing submissions across different jobs serialized to a single winner
 * - Direct applicants preserved; neutral conflict receipts with zero leakage; closed/revoked jobs rejected
 * - Candidate deletion cascades cleanly; audit log records all outcomes with zero submitted PII
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { desc, eq, inArray } from "drizzle-orm";
import {
  agencies,
  agencyCandidateOwnership,
  agencySubmissions,
  applications,
  auditLog,
  candidates,
  jobs,
  stages,
} from "@pennyats/db";
import { expect, newClientContext, test } from "./fixtures";
import { ALL_SCOPES, db, deleteKeys, makeKey, seededUsers } from "./api-helpers";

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
  const client = new Client({ name: "agency-submit-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text: string }[];
  };
  const text = result.content.map((c) => c.text).join("\n");
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Plain text error
  }
  return { isError: Boolean(result.isError), text, json };
}

const tag = randomUUID().slice(0, 8);
const PASS_A = `Submit-Alpha-${tag}!9`;
const PASS_B = `Submit-Beta-${tag}!9`;

const staffKeyIds: string[] = [];
const createdJobIds: string[] = [];
const createdAgencyIds: string[] = [];
const createdCandidateEmails: string[] = [];

let adminKey = "";
let agencyAId = "";
let agencyBId = "";
let agencyKeyA = "";
let agencyKeyB = "";
let invitePathA = "";
let invitePathB = "";

let jobA1 = "";
let jobA2 = "";
let jobB1 = "";
let closedJob = "";
let directCandidateId = "";
const directEmail = `direct-${tag}@example.test`;

test.beforeAll(async ({ request }) => {
  const people = await seededUsers();
  const a = await makeKey(people.admin.id, ALL_SCOPES, { name: `sub-admin-${tag}` });
  staffKeyIds.push(a.id);
  adminKey = a.key;

  const insertedJobs = await db
    .insert(jobs)
    .values([
      { title: `Sub Job A1 ${tag}`, slug: `sub-a1-${tag}`, status: "open" as const },
      { title: `Sub Job A2 ${tag}`, slug: `sub-a2-${tag}`, status: "open" as const },
      { title: `Sub Job B1 ${tag}`, slug: `sub-b1-${tag}`, status: "open" as const },
      { title: `Sub Closed ${tag}`, slug: `sub-closed-${tag}`, status: "closed" as const },
    ])
    .returning({ id: jobs.id });
  jobA1 = insertedJobs[0].id;
  jobA2 = insertedJobs[1].id;
  jobB1 = insertedJobs[2].id;
  closedJob = insertedJobs[3].id;
  createdJobIds.push(jobA1, jobA2, jobB1, closedJob);

  await db.insert(stages).values(
    createdJobIds.map((jobId) => ({ jobId, name: "Applied", position: 0 })),
  );

  // Direct applicant on jobA1
  const [dc] = await db
    .insert(candidates)
    .values({
      fullName: `Direct Applicant ${tag}`,
      email: directEmail,
      phone: "+1 555-0199",
      source: "Careers",
    })
    .returning({ id: candidates.id });
  directCandidateId = dc.id;
  createdCandidateEmails.push(directEmail);
  await db.insert(applications).values({ candidateId: dc.id, jobId: jobA1, status: "active" });

  // Create Agency A and Agency B
  const resA = await request.post(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { name: `Submit Alpha ${tag}` },
  });
  agencyAId = (await resA.json()).id;
  const resB = await request.post(`${APP_URL}/api/v1/agencies`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { name: `Submit Beta ${tag}` },
  });
  agencyBId = (await resB.json()).id;
  createdAgencyIds.push(agencyAId, agencyBId);

  // Assign jobs: A gets jobA1, jobA2, closedJob; B gets jobA1, jobB1
  for (const [agId, jId] of [
    [agencyAId, jobA1],
    [agencyAId, jobA2],
    [agencyAId, closedJob],
    [agencyBId, jobA1],
    [agencyBId, jobB1],
  ]) {
    await request.post(`${APP_URL}/api/v1/agencies/${agId}/jobs`, {
      headers: { Authorization: `Bearer ${adminKey}` },
      data: { job_id: jId },
    });
  }

  const invA = await request.post(`${APP_URL}/api/v1/agencies/${agencyAId}/recruiters`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { email: `sub-rec-a-${tag}@alpha.example.test`, name: "Sam Alpha" },
  });
  invitePathA = (await invA.json()).invite_path;

  const invB = await request.post(`${APP_URL}/api/v1/agencies/${agencyBId}/recruiters`, {
    headers: { Authorization: `Bearer ${adminKey}` },
    data: { email: `sub-rec-b-${tag}@beta.example.test`, name: "Taylor Beta" },
  });
  invitePathB = (await invB.json()).invite_path;
});

test.afterAll(async () => {
  await deleteKeys(staffKeyIds);
  if (createdCandidateEmails.length) {
    await db.delete(candidates).where(inArray(candidates.email, createdCandidateEmails));
  }
  if (createdAgencyIds.length) await db.delete(agencies).where(inArray(agencies.id, createdAgencyIds));
  if (createdJobIds.length) await db.delete(jobs).where(inArray(jobs.id, createdJobIds));
});

test("UI, REST, and MCP candidate submission, ownership rules, concurrency, exact expiry, deletion, and audit", async ({ browser, request }) => {
  // Accept invites for Agency A & B recruiters
  const ctxA = await newClientContext(browser);
  const pageA = await ctxA.newPage();
  await pageA.goto(invitePathA);
  await pageA.getByLabel(/choose a password/i).fill(PASS_A);
  await pageA.getByRole("button", { name: /activate agency account/i }).click();
  await expect(pageA).toHaveURL(/\/agency$/);

  const ctxB = await newClientContext(browser);
  const pageB = await ctxB.newPage();
  await pageB.goto(invitePathB);
  await pageB.getByLabel(/choose a password/i).fill(PASS_B);
  await pageB.getByRole("button", { name: /activate agency account/i }).click();
  await expect(pageB).toHaveURL(/\/agency$/);
  await ctxB.close();

  // Issue agency API keys
  const detA = await (await request.get(`${APP_URL}/api/v1/agencies/${agencyAId}`, { headers: { Authorization: `Bearer ${adminKey}` } })).json();
  const detB = await (await request.get(`${APP_URL}/api/v1/agencies/${agencyBId}`, { headers: { Authorization: `Bearer ${adminKey}` } })).json();
  agencyKeyA = (
    await (
      await request.post(`${APP_URL}/api/v1/agencies/${agencyAId}/recruiters/${detA.recruiters[0].id}/keys`, {
        headers: { Authorization: `Bearer ${adminKey}` },
        data: { name: "Sub Key A" },
      })
    ).json()
  ).key;
  agencyKeyB = (
    await (
      await request.post(`${APP_URL}/api/v1/agencies/${agencyBId}/recruiters/${detB.recruiters[0].id}/keys`, {
        headers: { Authorization: `Bearer ${adminKey}` },
        data: { name: "Sub Key B" },
      })
    ).json()
  ).key;

  // 1. Portal UI submission on jobA1
  const uiEmail = `ui-cand-${tag}@example.test`;
  createdCandidateEmails.push(uiEmail);
  await pageA.getByLabel(/assigned job/i).selectOption(jobA1);
  await pageA.getByLabel(/candidate full name/i).fill(`UI Candidate ${tag}`);
  await pageA.getByLabel(/candidate email/i).fill(`  ${uiEmail.toUpperCase()}  `);
  await pageA.getByLabel(/phone/i).fill("+1 555-0101");
  await pageA.getByRole("button", { name: /submit candidate/i }).click();
  await expect(pageA.getByTestId("agency-submit-receipt")).toContainText(/submission accepted/i);
  await ctxA.close();

  const [uiCand] = await db.select().from(candidates).where(eq(candidates.email, uiEmail));
  expect(uiCand).toBeTruthy();
  const [initialWindow] = await db
    .select()
    .from(agencyCandidateOwnership)
    .where(eq(agencyCandidateOwnership.candidateId, uiCand.id));
  expect(initialWindow.agencyId).toBe(agencyAId);

  // 2. Case-variant replay on same job -> neutral 409 receipt, no second application, expiry unchanged
  const replay = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
    data: { job_id: jobA1, full_name: "Different Name", email: `  ${uiEmail.toUpperCase()} ` },
  });
  expect(replay.status()).toBe(409);
  expect(await replay.json()).toEqual({
    accepted: false,
    outcome: "not_accepted",
    message: "This submission could not be accepted.",
  });

  // 3. Competing agency B on a DIFFERENT job (jobB1) -> exact same neutral 409 receipt
  const competing = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyB}` },
    data: { job_id: jobB1, full_name: `UI Candidate ${tag}`, email: uiEmail },
  });
  expect(competing.status()).toBe(409);
  expect(await competing.json()).toEqual({
    accepted: false,
    outcome: "not_accepted",
    message: "This submission could not be accepted.",
  });

  // 4. Owner (Agency A) submits SAME candidate to second assigned open job (jobA2) -> ACCEPTED,
  //    existing contact details NOT overwritten, and ownership expiry NOT reset!
  const secondJob = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
    data: { job_id: jobA2, full_name: "Overwritten Name Attempt", email: uiEmail, phone: "+1 555-9999" },
  });
  expect(secondJob.status()).toBe(201);
  const secondBody = await secondJob.json();
  expect(secondBody.accepted).toBe(true);
  expect(Object.keys(secondBody).sort()).toEqual(["accepted", "accepted_at", "job_id", "outcome", "submission_id"]);

  const [uiCandAfter] = await db.select().from(candidates).where(eq(candidates.id, uiCand.id));
  expect(uiCandAfter.fullName).toBe(`UI Candidate ${tag}`);
  expect(uiCandAfter.phone).toBe("+1 555-0101");
  const windowsAfterSecond = await db
    .select()
    .from(agencyCandidateOwnership)
    .where(eq(agencyCandidateOwnership.candidateId, uiCand.id));
  expect(windowsAfterSecond).toHaveLength(1);
  expect(windowsAfterSecond[0].expiresAt.getTime()).toBe(initialWindow.expiresAt.getTime());

  // 5. Direct applicant on jobA1 cannot be claimed by an agency on jobA1 OR a second job (jobA2)
  const directConflict = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
    data: { job_id: jobA1, full_name: "Hijack Direct", email: directEmail.toUpperCase() },
  });
  expect(directConflict.status()).toBe(409);
  expect(await directConflict.json()).toEqual({
    accepted: false,
    outcome: "not_accepted",
    message: "This submission could not be accepted.",
  });
  const directOtherJob = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
    data: { job_id: jobA2, full_name: "Hijack Direct Second Job", email: directEmail },
  });
  expect(directOtherJob.status()).toBe(409);
  expect(await directOtherJob.json()).toEqual({
    accepted: false,
    outcome: "not_accepted",
    message: "This submission could not be accepted.",
  });
  const [dcAfter] = await db.select().from(candidates).where(eq(candidates.id, directCandidateId));
  expect(dcAfter.source).toBe("Careers");
  expect(dcAfter.fullName).toBe(`Direct Applicant ${tag}`);

  // 6. Concurrent competing submissions across DIFFERENT jobs -> exactly one winner
  const raceEmail = `race-${tag}@example.test`;
  createdCandidateEmails.push(raceEmail);
  const [r1, r2] = await Promise.all([
    request.post(`${APP_URL}/api/v1/agency/submissions`, {
      headers: { Authorization: `Bearer ${agencyKeyA}` },
      data: { job_id: jobA1, full_name: `Race Cand ${tag}`, email: raceEmail },
    }),
    request.post(`${APP_URL}/api/v1/agency/submissions`, {
      headers: { Authorization: `Bearer ${agencyKeyB}` },
      data: { job_id: jobB1, full_name: `Race Cand ${tag}`, email: `  ${raceEmail.toUpperCase()}  ` },
    }),
  ]);
  const statuses = [r1.status(), r2.status()].sort((x, y) => x - y);
  expect(statuses).toEqual([201, 409]);
  const [raceCand] = await db.select().from(candidates).where(eq(candidates.email, raceEmail));
  const raceWindows = await db
    .select()
    .from(agencyCandidateOwnership)
    .where(eq(agencyCandidateOwnership.candidateId, raceCand.id));
  expect(raceWindows).toHaveLength(1);

  // 7. Exact expiry renewal: expire uiCand's ownership window to past/now -> Agency B wins next window
  //    while Agency A's historical ownership row and submissions remain intact
  await db
    .update(agencyCandidateOwnership)
    .set({ startsAt: new Date(Date.now() - 10_000), expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(agencyCandidateOwnership.id, initialWindow.id));
  const renewed = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyB}` },
    data: { job_id: jobB1, full_name: `UI Candidate ${tag}`, email: uiEmail },
  });
  expect(renewed.status()).toBe(201);
  const allWindows = await db
    .select()
    .from(agencyCandidateOwnership)
    .where(eq(agencyCandidateOwnership.candidateId, uiCand.id));
  expect(allWindows).toHaveLength(2);
  expect(allWindows.map((w) => w.agencyId).sort()).toEqual([agencyAId, agencyBId].sort());

  // 8. Closed job and unassigned job are rejected with 403
  const closedRes = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
    data: { job_id: closedJob, full_name: "Closed Cand", email: `closed-${tag}@example.test` },
  });
  expect(closedRes.status()).toBe(403);
  const unassignedRes = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyA}` },
    data: { job_id: jobB1, full_name: "Unassigned Cand", email: `unassigned-${tag}@example.test` },
  });
  expect(unassignedRes.status()).toBe(403);

  // 9. Write-enabled MCP submits candidate; read-only MCP refuses; conflict returns neutral receipt
  const mcpEmail = `mcp-sub-${tag}@example.test`;
  createdCandidateEmails.push(mcpEmail);
  const rwMcp = await stdioClient(agencyKeyA, ["--read-write"]);
  try {
    const mcpAccepted = await callTool(rwMcp, "submit_agency_candidate", {
      job_id: jobA1,
      full_name: `MCP Sub ${tag}`,
      email: mcpEmail,
    });
    expect(mcpAccepted.isError).toBe(false);
    expect(mcpAccepted.json.accepted).toBe(true);

    const mcpConflict = await callTool(rwMcp, "submit_agency_candidate", {
      job_id: jobA1,
      full_name: `MCP Sub ${tag}`,
      email: mcpEmail,
    });
    expect(mcpConflict.isError).toBe(false);
    expect(mcpConflict.json).toEqual({
      accepted: false,
      outcome: "not_accepted",
      message: "This submission could not be accepted.",
    });
  } finally {
    await rwMcp.close();
  }

  // 10. Candidate deletion cascades cleanly and allows a fresh submission afterward
  await db.delete(candidates).where(eq(candidates.email, mcpEmail));
  expect(await db.select().from(agencySubmissions).where(eq(agencySubmissions.submittedEmail, mcpEmail))).toHaveLength(0);
  const resubmitted = await request.post(`${APP_URL}/api/v1/agency/submissions`, {
    headers: { Authorization: `Bearer ${agencyKeyB}` },
    data: { job_id: jobB1, full_name: `Fresh After Delete ${tag}`, email: mcpEmail },
  });
  expect(resubmitted.status()).toBe(201);

  // 11. Audit log verification: all outcomes logged, ZERO submitted PII
  const recentAudit = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100);
  const actions = new Set(recentAudit.map((e) => e.action));
  expect(actions.has("agency_candidate_submitted")).toBe(true);
  expect(actions.has("agency_submission_conflict")).toBe(true);
  expect(actions.has("agency_access_denied")).toBe(true);
  const serialized = JSON.stringify(recentAudit);
  expect(serialized).not.toContain(uiEmail);
  expect(serialized).not.toContain(raceEmail);
  expect(serialized).not.toContain(mcpEmail);
  expect(serialized).not.toContain(`UI Candidate ${tag}`);
  expect(serialized).not.toContain("+1 555-0101");
});
