import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { asc, eq } from "drizzle-orm";
import { activity, applications, candidates, createDb, hires, interviews, jobs, scorecards, stages, users } from "@pennyats/db";
import { expect, test, type Page, newClientContext } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);
const proofDir = resolve(process.cwd(), "../../docs/screenshots/hiring-cycle");

async function proof(page: Page, name: string) {
  await mkdir(proofDir, { recursive: true });
  await page.screenshot({
    path: join(proofDir, `${name}.png`),
    animations: "disabled",
    // Next's development indicator is test-server chrome, not PennyATS UI.
    style: "nextjs-portal { visibility: hidden !important; }",
  });
}

test("complete hiring cycle from draft job to report", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const suffix = randomUUID().slice(0, 8);
  const title = `Proof Hiring Cycle ${suffix}`;
  const name = `Proof Applicant ${suffix}`;
  const email = `proof-${suffix}@example.com`;
  const interviewName = "Technical conversation";
  const summary = "Clear technical examples and thoughtful tradeoffs.";
  let jobId = "";
  let slug = "";
  let candidateId = "";
  let applicationId = "";
  let interviewId = "";

  await test.step("sign in as hiring admin", async () => {
    await page.goto("/jobs/new");
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    const tour = page.getByTestId("product-tour");
    if (await tour.isVisible().catch(() => false)) {
      await page.getByTestId("tour-skip").click();
      await expect(tour).toHaveCount(0);
    }
  });

  await test.step("create a draft job through the UI", async () => {
    await page.goto("/jobs/new");
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Description").fill("Synthetic role used only for end-to-end CI proof.");
    await page.getByRole("button", { name: "Create job" }).click();
    await expect(page).toHaveURL(/\/jobs\/[a-f0-9-]+$/);
    jobId = new URL(page.url()).pathname.split("/").at(-1)!;
    const [job] = await db.select({ slug: jobs.slug, status: jobs.status }).from(jobs).where(eq(jobs.id, jobId));
    expect(job.status).toBe("draft");
    slug = job.slug;
    await page.evaluate(() => window.scrollTo(0, 0));
    await proof(page, "01-draft-job");
  });

  await test.step("publish the job", async () => {
    await page.goto(`/jobs/${jobId}/edit`);
    await page.getByLabel("Status").selectOption("open");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, jobId)))[0].status).toBe("open");
  });

  await test.step("apply anonymously on the public careers page", async () => {
    const applicant = await newClientContext(browser, { viewport: { width: 1280, height: 900 } });
    try {
      const publicPage = await applicant.newPage();
      await publicPage.goto(`/careers/${slug}`);
      await expect(publicPage.getByRole("heading", { name: title, level: 1 })).toBeVisible();
      await proof(publicPage, "02-public-job");
      await publicPage.getByLabel("Full name").fill(name);
      await publicPage.getByLabel("Email").fill(email);
      await publicPage.getByRole("button", { name: "Submit application" }).click();
      await expect(publicPage.getByRole("heading", { name: "Application received" })).toBeVisible();
      await proof(publicPage, "03-application-received");
    } finally {
      await applicant.close();
    }
    await expect.poll(async () => (await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email))).length).toBe(1);
    candidateId = (await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email)))[0].id;
    const [application] = await db.select({ id: applications.id, jobId: applications.jobId, status: applications.status }).from(applications).where(eq(applications.candidateId, candidateId));
    expect(application).toMatchObject({ jobId, status: "active" });
    applicationId = application.id;
  });

  const pipeline = await db.select({ id: stages.id, name: stages.name }).from(stages).where(eq(stages.jobId, jobId)).orderBy(asc(stages.position));
  expect(pipeline.map((stage) => stage.name)).toEqual(["Applied", "Recruiter screen", "Technical interview", "Onsite", "Offer"]);

  async function moveForward(to: number) {
    await page.goto(`/jobs/${jobId}?view=board`);
    const card = page.locator(`[data-card-id="${applicationId}"]`);
    await expect(card).toContainText(name);
    await card.getByRole("button", { name: `Move ${name} forward to ${pipeline[to].name}` }).click();
    await expect(page.locator(`[data-stage-id="${pipeline[to].id}"] [data-card-id="${applicationId}"]`)).toBeVisible();
    await expect.poll(async () => (await db.select({ stageId: applications.stageId }).from(applications).where(eq(applications.id, applicationId)))[0].stageId).toBe(pipeline[to].id);
  }

  await test.step("move through recruiter screen to technical interview", async () => {
    await moveForward(1);
    await moveForward(2);
    await proof(page, "04-technical-stage");
  });

  await test.step("add and manually schedule an interview", async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
    await page.goto(`/candidates/${candidateId}`);
    await page.getByText("Add a one-off interview").click();
    await page.getByLabel("Interview name").fill(interviewName);
    await page.getByLabel("Minutes").fill("45");
    await page.locator(`input[name="interviewerIds"][value="${admin.id}"]`).last().check();
    await page.getByRole("button", { name: "Add interview" }).click();
    await expect.poll(async () => (await db.select({ id: interviews.id }).from(interviews).where(eq(interviews.applicationId, applicationId))).length).toBe(1);
    interviewId = (await db.select({ id: interviews.id }).from(interviews).where(eq(interviews.applicationId, applicationId)))[0].id;
    // Soft-nav after the Add interview server action can abort; go directly with the known id.
    await page.goto(`/candidates/${candidateId}/interviews/${interviewId}/schedule`);
    await expect(page.getByRole("heading", { name: `Schedule ${interviewName}` })).toBeVisible();
    await page.getByLabel("Time zone").fill("UTC");
    const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
    await page.getByLabel("Date and time").fill(nextWeek);
    await page.getByLabel("Meeting link or location").fill("Video call");
    await page.getByRole("button", { name: "Review interview" }).click();
    await expect(page.getByRole("heading", { name: "Review manual schedule" })).toBeVisible();
    await proof(page, "05-interview-review");
    await page.getByRole("button", { name: "Save interview" }).click();
    await expect(page).toHaveURL(new RegExp(`/candidates/${candidateId}$`));
    await expect.poll(async () => (await db.select({ at: interviews.scheduledAt }).from(interviews).where(eq(interviews.id, interviewId)))[0].at).not.toBeNull();
  });

  await test.step("hold the interview and submit its scorecard", async () => {
    await page.getByRole("button", { name: "Mark as held" }).click();
    await expect.poll(async () => (await db.select({ at: interviews.completedAt }).from(interviews).where(eq(interviews.id, interviewId)))[0].at).not.toBeNull();
    await page.goto(`/applications/${applicationId}/scorecard?interview=${interviewId}`);
    await expect(page.getByRole("heading", { name: `Scorecard: ${name}` })).toBeVisible();
    await page.getByRole("radio", { name: "Yes", exact: true }).check();
    await page.getByLabel("Summary").fill(summary);
    await proof(page, "06-scorecard");
    await page.getByRole("button", { name: "Submit scorecard" }).click();
    await expect(page).toHaveURL(new RegExp(`/candidates/${candidateId}$`));
    await expect(page.getByText(summary)).toBeVisible();
    const [card] = await db.select({ interviewId: scorecards.interviewId, recommendation: scorecards.recommendation }).from(scorecards).where(eq(scorecards.applicationId, applicationId));
    expect(card).toEqual({ interviewId, recommendation: "yes" });
  });

  await test.step("advance through onsite and offer, then hire", async () => {
    await moveForward(3);
    await moveForward(4);
    await proof(page, "07-offer-stage");
    await page.goto(`/candidates/${candidateId}`);
    // The "Hire details" step (#268): opening it never blocks hiring, and skipping it still hires.
    await page.locator("summary", { hasText: "Mark hired" }).click();
    await page.getByRole("button", { name: "Mark hired without details" }).click();
    await expect.poll(async () => (await db.select({ status: applications.status }).from(applications).where(eq(applications.id, applicationId)))[0].status).toBe("hired");
    const [hire] = await db.select().from(hires).where(eq(hires.applicationId, applicationId));
    expect(hire?.status).toBe("pending");
    await page.reload();
    await expect(page.getByText(/^hired · applied /)).toBeVisible();
    await proof(page, "08-hired-candidate");
  });

  await test.step("verify the job report includes one applicant and one hire", async () => {
    await page.goto(`/reports?job=${jobId}&period=all`);
    await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
    const stats = page.locator(".mt-6.grid.gap-4").first();
    await expect(stats.getByText("Applicants", { exact: true }).locator("..").locator(".text-xl")).toHaveText("1");
    await expect(stats.getByText("Hired", { exact: true }).locator("..").locator(".text-xl")).toHaveText("1");
    await expect(page.getByRole("heading", { name: `Funnel: ${title}` })).toBeVisible();
    await proof(page, "09-report");
    const events = await db.select({ type: activity.type }).from(activity).where(eq(activity.applicationId, applicationId));
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining([
      "applied", "stage_changed", "interview_added", "interview_scheduled", "interview_completed", "scorecard_submitted", "hired",
    ]));
    expect(events.filter((event) => event.type === "stage_changed")).toHaveLength(4);
  });
});
