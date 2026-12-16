/**
 * Admin automation run log (#354). One event shows one run, with the tag and email outcomes
 * listed separately. A retry stays on that run. Confidential jobs, deleted candidates, aged
 * runs, and transport secrets stay out of the page.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  applications,
  candidates,
  hashPassword,
  jobs,
  roles,
  stages,
  users,
  workflowRules,
  workflowRuns,
  workflowSteps,
} from "@pennyats/db";
import { expect, test, type Page } from "./fixtures";
import { db } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const suffix = randomUUID().slice(0, 8);
const ruleName = `Onsite tag and email ${suffix}`;
const openTitle = `Onsite Run Log ${suffix}`;
const confidentialTitle = `Confidential Run Log ${suffix}`;
const oldestTag = `oldest-${suffix}`;
const removeTag = `remove-${suffix}`;
const agedTag = `aged-${suffix}`;
const candidateEmail = `cand-secret-${suffix}@secret.example`;
const candidateName = `CANDIDATE_SECRET_${suffix}`;
const reasonSecret = `smtp-secret-${suffix}@secret.example`;
const hookSecret = `https://hooks.example/${suffix}`;
const limitedEmail = `runlog-limited-${suffix}@example.com`;

const created = { jobs: [] as string[], rules: [] as string[], candidates: [] as string[], users: [] as string[], roles: [] as string[] };
let successRunId = "";
let confidentialRunId = "";
let agedRunId = "";
let doomedRunId = "";
let doomedCandidateId = "";
let onsiteRuleId = "";
let fillerRuleId = "";

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(who);
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.beforeAll(async () => {
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
  if (!admin) throw new Error("Seed admin is missing.");

  const [role] = await db.insert(roles).values({
    key: `custom_runlog_${suffix}`,
    name: `Run log ${suffix}`,
    description: "Settings without confidential jobs",
    permissions: ["settings.manage", "jobs.view", "jobs.view_all"],
    isSystem: false,
  }).returning();
  created.roles.push(role.id);
  const [limited] = await db.insert(users).values({
    email: limitedEmail,
    name: `Run Log Limited ${suffix}`,
    roleId: role.id,
    passwordHash: await hashPassword("pennyats-demo"),
  }).returning();
  created.users.push(limited.id);

  const [openJob] = await db.insert(jobs).values({
    slug: `runlog-open-${suffix}`, title: openTitle, status: "open", confidential: false, createdBy: admin.id,
  }).returning();
  const [confJob] = await db.insert(jobs).values({
    slug: `runlog-conf-${suffix}`, title: confidentialTitle, status: "open", confidential: true, createdBy: admin.id,
  }).returning();
  created.jobs.push(openJob.id, confJob.id);
  const [onsite] = await db.insert(stages).values({ jobId: openJob.id, name: "Onsite", position: 1 }).returning();
  const [confStage] = await db.insert(stages).values({ jobId: confJob.id, name: "Onsite", position: 1 }).returning();
  const [candidate] = await db.insert(candidates).values({ fullName: candidateName, email: candidateEmail }).returning();
  const [doomed] = await db.insert(candidates).values({
    fullName: `DOOMED_SECRET_${suffix}`, email: `doomed-secret-${suffix}@secret.example`,
  }).returning();
  doomedCandidateId = doomed.id;
  created.candidates.push(candidate.id, doomed.id);
  const [app] = await db.insert(applications).values({
    candidateId: candidate.id, jobId: openJob.id, stageId: onsite.id, status: "active",
  }).returning();
  const [doomedApp] = await db.insert(applications).values({
    candidateId: doomed.id, jobId: openJob.id, stageId: onsite.id, status: "active",
  }).returning();
  const [confApp] = await db.insert(applications).values({
    candidateId: candidate.id, jobId: confJob.id, stageId: confStage.id, status: "active",
  }).returning();

  const addRule = async (name: string, jobId: string) => {
    const [rule] = await db.insert(workflowRules).values({
      name,
      jobId,
      enabled: false,
      definition: { trigger: "stage.entered", conditions: {}, actions: [{ type: "tag", tag: "onsite-ready" }] },
    }).returning();
    created.rules.push(rule.id);
    return rule;
  };
  const onsiteRule = await addRule(ruleName, openJob.id);
  const fillerRule = await addRule(`Filler ${suffix}`, openJob.id);
  const removeRule = await addRule(`Remove with candidate ${suffix}`, openJob.id);
  const agedRule = await addRule(`Aged out ${suffix}`, openJob.id);
  const confRule = await addRule(`Confidential automation ${suffix}`, confJob.id);
  onsiteRuleId = onsiteRule.id;
  fillerRuleId = fillerRule.id;

  const now = Date.now();
  const addRun = async (input: {
    ruleId: string; jobId: string; applicationId: string; createdAt: Date; generation?: number;
    steps: { position: number; action: unknown; status: string; attempts?: number; reason?: string | null; dueAt?: Date }[];
  }) => {
    const [run] = await db.insert(workflowRuns).values({
      eventId: randomUUID(),
      ruleId: input.ruleId,
      generation: input.generation ?? 1,
      trigger: "stage.entered",
      jobId: input.jobId,
      applicationId: input.applicationId,
      createdAt: input.createdAt,
    }).returning();
    await db.insert(workflowSteps).values(input.steps.map((step) => ({
      runId: run.id,
      position: step.position,
      action: step.action,
      status: step.status,
      attempts: step.attempts ?? 1,
      reason: step.reason ?? null,
      dueAt: step.dueAt ?? input.createdAt,
    })));
    return run;
  };

  const tag = { type: "tag", tag: "onsite-ready" };
  const email = { type: "email", templateId: "33333333-3333-4333-8333-333333333333", recipient: "hiring_manager", allowRejected: false };
  const success = await addRun({
    ruleId: onsiteRule.id, jobId: openJob.id, applicationId: app.id, generation: 4, createdAt: new Date(now),
    steps: [
      { position: 0, action: tag, status: "succeeded" },
      { position: 1, action: email, status: "succeeded" },
    ],
  });
  successRunId = success.id;
  await addRun({
    ruleId: onsiteRule.id, jobId: openJob.id, applicationId: app.id, createdAt: new Date(now - 1000),
    steps: [
      { position: 0, action: tag, status: "succeeded" },
      { position: 1, action: email, status: "failed", attempts: 5, reason: `${reasonSecret} ${hookSecret}` },
    ],
  });
  await addRun({
    ruleId: onsiteRule.id, jobId: openJob.id, applicationId: app.id, createdAt: new Date(now - 2000),
    steps: [
      { position: 0, action: tag, status: "succeeded" },
      { position: 1, action: email, status: "retrying", attempts: 2, reason: "transient_failure", dueAt: new Date(now + 60_000) },
    ],
  });
  await addRun({
    ruleId: onsiteRule.id, jobId: openJob.id, applicationId: app.id, createdAt: new Date(now - 3000),
    steps: [
      { position: 0, action: tag, status: "succeeded" },
      { position: 1, action: email, status: "cancelled", reason: "rule_changed" },
    ],
  });
  const doomedRun = await addRun({
    ruleId: removeRule.id, jobId: openJob.id, applicationId: doomedApp.id, createdAt: new Date(now - 4000),
    steps: [{ position: 0, action: { type: "tag", tag: removeTag }, status: "succeeded" }],
  });
  doomedRunId = doomedRun.id;
  const confidential = await addRun({
    ruleId: confRule.id, jobId: confJob.id, applicationId: confApp.id, createdAt: new Date(now - 5000),
    steps: [{ position: 0, action: tag, status: "succeeded" }],
  });
  confidentialRunId = confidential.id;
  for (let i = 0; i < 25; i++) {
    await addRun({
      ruleId: fillerRule.id, jobId: openJob.id, applicationId: app.id, createdAt: new Date(now - (i + 1) * 60_000),
      steps: [{ position: 0, action: tag, status: "succeeded" }],
    });
  }
  await addRun({
    ruleId: fillerRule.id, jobId: openJob.id, applicationId: app.id, createdAt: new Date(now - 26 * 60_000),
    steps: [{ position: 0, action: { type: "tag", tag: oldestTag }, status: "succeeded" }],
  });
  const aged = await addRun({
    ruleId: agedRule.id, jobId: openJob.id, applicationId: app.id, createdAt: new Date(now - 120 * 86_400_000),
    steps: [{ position: 0, action: { type: "tag", tag: agedTag }, status: "succeeded" }],
  });
  agedRunId = aged.id;
});

test.afterAll(async () => {
  if (created.jobs.length) await db.delete(jobs).where(inArray(jobs.id, created.jobs));
  if (created.rules.length) await db.delete(workflowRules).where(inArray(workflowRules.id, created.rules));
  if (created.candidates.length) await db.delete(candidates).where(inArray(candidates.id, created.candidates));
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users));
  if (created.roles.length) await db.delete(roles).where(inArray(roles.id, created.roles));
});

test("admin sees one Onsite run with distinct outcomes, a retry, a pause, and a later page", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto(`/settings/automations/runs?rule=${onsiteRuleId}`);
  await expect(page.getByRole("heading", { name: "Automation runs" })).toBeVisible();

  const success = page.getByRole("article", { name: `${ruleName}, Completed` });
  await expect(success).toContainText("Rev 4");
  await expect(success).toContainText("Entered stage");
  await expect(success).toContainText(openTitle);
  await success.locator("summary").click();
  await expect(success).toContainText('Add tag "onsite-ready"');
  await expect(success).toContainText("Send a saved email template to the hiring manager");
  await expect(success).toContainText("Completed");

  const partial = page.getByRole("article", { name: `${ruleName}, Failed in part` });
  await partial.locator("summary").click();
  await expect(partial).toContainText("Completed");
  await expect(partial).toContainText("The action did not complete.");

  const retry = page.getByRole("article", { name: `${ruleName}, Retry scheduled` });
  await retry.locator("summary").click();
  await expect(retry).toContainText("2 attempts");
  await expect(retry).toContainText("Next retry");
  await expect(retry).toContainText("Completed");

  const paused = page.getByRole("article", { name: `${ruleName}, Cancelled` });
  await paused.locator("summary").click();
  await expect(paused).toContainText("Cancelled because the rule was edited or paused.");
  await expect(paused).toContainText('Add tag "onsite-ready"');

  const html = await page.content();
  for (const secret of [candidateEmail, candidateName, reasonSecret, hookSecret, agedTag, oldestTag, confidentialTitle, `DOOMED_SECRET_${suffix}`]) {
    expect(html).not.toContain(secret);
  }

  await page.goto(`/settings/automations/runs?rule=${fillerRuleId}`);
  let fillerHtml = await page.content();
  expect(fillerHtml).not.toContain(oldestTag);
  await page.getByRole("link", { name: "Older runs" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByRole("link", { name: "Newer runs" })).toBeVisible();
  fillerHtml = await page.content();
  expect(fillerHtml).toContain(oldestTag);
  await expect(page.getByRole("article", { name: `${ruleName}, Completed` })).toHaveCount(0);

  const confidential = await page.goto(`/settings/automations/runs/${confidentialRunId}`);
  expect(confidential?.status()).toBe(200);
  await expect(page.getByText(confidentialTitle)).toBeVisible();
});

test("opening a run shows the same actions and an aged run is gone", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto(`/settings/automations/runs/${successRunId}`);
  await expect(page.getByRole("heading", { name: "Automation run" })).toBeVisible();
  await expect(page.getByText('Add tag "onsite-ready"')).toBeVisible();
  await expect(page.getByText("Send a saved email template to the hiring manager")).toBeVisible();

  const aged = await page.goto(`/settings/automations/runs/${agedRunId}`);
  expect(aged?.status()).toBe(404);
});

test("deleting the candidate removes that run and leaves the other", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto(`/settings/automations/runs/${doomedRunId}`);
  await expect(page.getByText(`Add tag "${removeTag}"`)).toBeVisible();
  await db.delete(candidates).where(eq(candidates.id, doomedCandidateId));
  created.candidates = created.candidates.filter((id) => id !== doomedCandidateId);
  const gone = await page.goto(`/settings/automations/runs/${doomedRunId}`);
  expect(gone?.status()).toBe(404);
  const kept = await page.goto(`/settings/automations/runs/${successRunId}`);
  expect(kept?.status()).toBe(200);
});

test("recruiters cannot open the run log", async ({ page }) => {
  await signIn(page, "recruiter@example.com");
  const response = await page.goto("/settings/automations/runs");
  expect(response?.status()).toBe(403);
});

test("a settings manager who cannot see confidential jobs is denied those runs", async ({ page }) => {
  await signIn(page, limitedEmail);
  await page.goto("/settings/automations/runs");
  await expect(page.getByText(openTitle).first()).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(confidentialTitle);
  expect(html).not.toContain(candidateEmail);

  const denied = await page.goto(`/settings/automations/runs/${confidentialRunId}`);
  expect(denied?.status()).toBe(404);
  const allowed = await page.goto(`/settings/automations/runs/${successRunId}`);
  expect(allowed?.status()).toBe(200);
  await expect(page.getByText('Add tag "onsite-ready"')).toBeVisible();
});
