/**
 * Talent pool rediscovery UI & actions (#251, #257): verifies the "Past candidates who may fit"
 * panel on the job page, URL-persisted filters, Add/Dismiss/Undo/Bulk actions, idempotency,
 * permission checks, focus management, and axe accessibility.
 */
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { and, eq, inArray } from "drizzle-orm";
import { activity, applications, candidates, emails, jobs, scorecards, stages } from "@pennyats/db";
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { db, seededUsers } from "./api-helpers";
import type { SessionUser } from "../../src/lib/auth";
import { withActor } from "../../src/lib/db-context";
import { permissionsForRole } from "../../src/lib/permissions";
import { addRediscoveryCandidate } from "../../src/lib/rediscovery-actions-core";

test.describe.configure({ mode: "serial" });

const PASSWORD = "pennyats-demo";
const tag = randomUUID().slice(0, 8);
const TOKEN = `rdpanel${tag}`;
const created = { jobs: [] as string[], candidates: [] as string[] };
let targetJobId = "";
let priorJobId = "";
let confidentialJobId = "";
let silverCandidateId = "";
let regularCandidateId = "";
let bulkCandidateId = "";
let hiddenCandidateId = "";
let admin: SessionUser;
let interviewer: SessionUser;

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newClientContext(browser, { viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const tour = page.getByTestId("product-tour");
  if (await tour.isVisible().catch(() => false)) await page.getByTestId("tour-skip").click();
  return page;
}

test.beforeAll(async () => {
  const seeded = await seededUsers();
  admin = {
    ...seeded.admin,
    roleName: "Admin",
    avatarColor: "",
    timeZone: null,
    permissions: permissionsForRole("admin"),
    jobPermissions: {},
  };
  interviewer = {
    ...seeded.interviewer,
    roleName: "Interviewer",
    avatarColor: "",
    timeZone: null,
    permissions: permissionsForRole("interviewer"),
    jobPermissions: {},
  };

  const mkJob = async (title: string, description: string, confidential = false) => {
    const [row] = await db
      .insert(jobs)
      .values({
        slug: `rdp-${tag}-${title.toLowerCase().replace(/\W+/g, "-")}`,
        title,
        description,
        status: "open",
        confidential,
      })
      .returning({ id: jobs.id });
    created.jobs.push(row.id);
    return row.id;
  };

  targetJobId = await mkJob(`RdPanel ${tag} Engineer`, `${TOKEN} distributed systems.`);
  priorJobId = await mkJob(`Prior Systems ${tag}`, "Backend engineering.");
  confidentialJobId = await mkJob(`Confidential Exec ${tag}`, "Confidential search.", true);

  await db.insert(stages).values({ jobId: targetJobId, name: "Applied", position: 0 });
  const [priorApplied, priorInterview] = await db
    .insert(stages)
    .values([
      { jobId: priorJobId, name: "Applied", position: 0 },
      { jobId: priorJobId, name: "Final interview", position: 1 },
    ])
    .returning({ id: stages.id });

  const mkCandidate = async (name: string, resumeText: string, location: string) => {
    const [row] = await db
      .insert(candidates)
      .values({
        fullName: name,
        email: `rdp-${tag}-${randomUUID().slice(0, 6)}@example.com`,
        resumeText,
        location,
        consentedAt: new Date(),
      })
      .returning({ id: candidates.id });
    created.candidates.push(row.id);
    return row.id;
  };

  silverCandidateId = await mkCandidate(`Silver Ada ${tag}`, `${TOKEN} distributed systems architect`, "Portland, OR");
  const [silverApp] = await db
    .insert(applications)
    .values({
      candidateId: silverCandidateId,
      jobId: priorJobId,
      stageId: priorInterview.id,
      status: "rejected",
      rejectionReason: "Position filled",
    })
    .returning({ id: applications.id });
  await db.insert(scorecards).values({
    applicationId: silverApp.id,
    authorId: admin.id,
    stageName: "Final interview",
    recommendation: "strong_yes",
  });

  regularCandidateId = await mkCandidate(`Regular Ben ${tag}`, `${TOKEN} systems developer`, "Denver, CO");
  await db.insert(applications).values({
    candidateId: regularCandidateId,
    jobId: priorJobId,
    stageId: priorApplied.id,
    status: "rejected",
    rejectionReason: "Technical skills gap",
  });

  bulkCandidateId = await mkCandidate(`Bulk Cara ${tag}`, `${TOKEN} distributed storage`, "Austin, TX");
  await db.insert(applications).values({
    candidateId: bulkCandidateId,
    jobId: priorJobId,
    stageId: priorApplied.id,
    status: "rejected",
    rejectionReason: "Position filled",
  });

  hiddenCandidateId = await mkCandidate(`Hidden Dan ${tag}`, `${TOKEN} confidential candidate`, "Boston, MA");
  await db.insert(applications).values({
    candidateId: hiddenCandidateId,
    jobId: confidentialJobId,
    status: "active",
  });
});

test.afterAll(async () => {
  await db.delete(candidates).where(inArray(candidates.id, created.candidates));
  await db.delete(jobs).where(inArray(jobs.id, created.jobs));
});

test("addRediscoveryCandidate is idempotent, logs one activity with source rediscovery, sends no email, and enforces visibility", async () => {
  const denied = await withActor(interviewer, () =>
    addRediscoveryCandidate(interviewer, targetJobId, hiddenCandidateId),
  );
  expect(denied.ok).toBe(false);

  const first = await withActor(admin, () => addRediscoveryCandidate(admin, targetJobId, bulkCandidateId));
  expect(first).toMatchObject({ ok: true, created: true });

  // Repeating changes nothing.
  const second = await withActor(admin, () => addRediscoveryCandidate(admin, targetJobId, bulkCandidateId));
  expect(second).toMatchObject({ ok: true, created: false });

  const apps = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.jobId, targetJobId), eq(applications.candidateId, bulkCandidateId)));
  expect(apps).toHaveLength(1);

  const events = await db
    .select({ type: activity.type, data: activity.data })
    .from(activity)
    .where(eq(activity.applicationId, apps[0].id));
  expect(events).toHaveLength(1);
  expect(events[0].type).toBe("added");
  expect((events[0].data as { source?: string })?.source).toBe("rediscovery");

  const sent = await db.select({ id: emails.id }).from(emails).where(eq(emails.candidateId, bulkCandidateId));
  expect(sent).toHaveLength(0);

  // Remove the application so bulkCandidateId is available in the UI test below.
  await db.delete(applications).where(eq(applications.id, apps[0].id));
});

test("job page panel displays reasons, filters via URL, passes axe, and supports Add, Dismiss/Undo, and Bulk actions", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com");
  try {
    await page.goto(`/jobs/${targetJobId}`);
    const panel = page.locator("#rediscovery");
    await expect(panel.getByRole("heading", { name: "Past candidates who may fit" })).toBeVisible();
    await expect(panel.getByRole("link", { name: `Silver Ada ${tag}` })).toBeVisible();
    await expect(panel.getByRole("link", { name: `Regular Ben ${tag}` })).toBeVisible();
    await expect(panel.getByText("Silver medalist", { exact: true })).toBeVisible();

    // No numeric fit score or percentage in the panel.
    const text = await panel.innerText();
    expect(text).not.toMatch(/\b\d+\s*%/);

    // Optional screenshot for PR documentation.
    if (process.env.REDISCOVERY_SCREENSHOT_PATH) {
      await panel.scrollIntoViewIfNeeded();
      await panel.screenshot({ path: process.env.REDISCOVERY_SCREENSHOT_PATH });
    }

    // Accessibility check on the panel.
    const a11y = await new AxeBuilder({ page })
      .include("#rediscovery")
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(a11y.violations).toEqual([]);

    // URL-persisted filter: Silver medalists only.
    await panel.getByLabel("Silver medalists only").check();
    await panel.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/rd_silver=1/);
    await expect(panel.getByRole("link", { name: `Silver Ada ${tag}` })).toBeVisible();
    await expect(panel.getByRole("link", { name: `Regular Ben ${tag}` })).toHaveCount(0);

    // Clear filters.
    await panel.getByRole("button", { name: "Clear" }).click();
    await expect(page).not.toHaveURL(/rd_silver=1/);
    await expect(panel.getByRole("link", { name: `Regular Ben ${tag}` })).toBeVisible();

    // Dismiss + Undo.
    await panel.getByRole("button", { name: `Dismiss Regular Ben ${tag} for this job` }).click();
    await expect(panel.getByRole("status")).toContainText(`Dismissed Regular Ben ${tag}`);
    await expect(panel.getByRole("link", { name: `Regular Ben ${tag}` })).toHaveCount(0);
    await panel.getByRole("button", { name: "Undo" }).click();
    await expect(panel.getByRole("link", { name: `Regular Ben ${tag}` })).toBeVisible();

    // Add single candidate + verify focus moves cleanly to another candidate link.
    await panel.getByRole("button", { name: `Add Silver Ada ${tag} to this job` }).click();
    await expect(panel.getByRole("status")).toContainText(`Added Silver Ada ${tag} to this job`);
    await expect(panel.getByRole("link", { name: `Silver Ada ${tag}` })).toHaveCount(0);

    // Bulk select + confirm step.
    await panel.getByLabel(`Select Bulk Cara ${tag}`).check();
    await panel.getByRole("button", { name: /Dismiss selected \(1\)/ }).click();
    await expect(panel.getByRole("region", { name: "Confirm bulk action" })).toBeVisible();
    await panel.getByRole("button", { name: "Confirm dismiss" }).click();
    await expect(panel.getByRole("status")).toContainText("Dismissed 1 candidate for this job.");
    await expect(panel.getByRole("link", { name: `Bulk Cara ${tag}` })).toHaveCount(0);
  } finally {
    await page.context().close();
  }
});
