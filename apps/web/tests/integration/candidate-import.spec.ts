import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { asc, eq, ne } from "drizzle-orm";
import { activity, applications, auditLog, candidates, createDb, jobs, notes, stages } from "@pennyats/db";
import { expiredCandidateIds } from "../../src/lib/privacy";
import { expect, test } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);
const screenshotsDir = join(__dirname, "../../../../docs/screenshots/migration-253");

async function signInAsAdmin(page: import("@playwright/test").Page) {
  await page.goto("/candidates/import");
  if (/\/login$/.test(page.url())) {
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    await page.goto("/candidates/import");
  }
  await expect(page.getByRole("heading", { name: "Import candidates" })).toBeVisible();
}

test("CSV import previews rows, tags batch, logs audit details, and remains idempotent on rerun", async ({ page }) => {
  const [job] = await db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");
  const [stage] = await db
    .select({ id: stages.id, name: stages.name })
    .from(stages)
    .where(eq(stages.jobId, job.id))
    .orderBy(asc(stages.position));
  if (!stage) throw new Error("Synthetic seed stage is missing.");

  const suffix = randomUUID().slice(0, 8);
  const name = `Import Candidate ${suffix}`;
  const email = `import-${suffix}@example.com`;
  const csv = [
    "Candidate,Email Address,Job Title,Current Stage,Source,Applied At",
    `${name},${email},${job.title},${stage.name},Greenhouse,2024-04-02T09:30:00-07:00`,
    `${name},${email.toUpperCase()},${job.title},${stage.name},Greenhouse,2024-04-02T09:30:00-07:00`,
    `Invalid Candidate,not-an-email,${job.title},${stage.name},Greenhouse,2024-04-02`,
  ].join("\r\n");

  await signInAsAdmin(page);

  await page.getByLabel("Candidate CSV file").setInputFiles({
    name: "greenhouse-candidates.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(page.getByText("1 ready · 1 repeated within file · 1 invalid")).toBeVisible();
  await expect(page.getByText("Row 4: A valid email is required for safe duplicate matching.")).toBeVisible();
  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 1 applications. Skipped 1 duplicates. 1 rows failed.");

  const found = await db
    .select({ id: candidates.id, tags: candidates.tags, consentedAt: candidates.consentedAt })
    .from(candidates)
    .where(eq(candidates.email, email));
  expect(found).toHaveLength(1);
  expect(found[0].consentedAt).toBeNull();
  expect(found[0].tags.some((t) => t.startsWith("imported-"))).toBe(true);

  const imported = await db.select().from(applications).where(eq(applications.candidateId, found[0].id));
  expect(imported).toHaveLength(1);
  expect(imported[0].jobId).toBe(job.id);
  expect(imported[0].stageId).toBe(stage.id);
  expect(imported[0].appliedAt.toISOString()).toBe("2024-04-02T16:30:00.000Z");

  const imports = await db.select({ data: auditLog.data }).from(auditLog).where(eq(auditLog.action, "workspace_imported"));
  expect(
    imports.some(
      ({ data }) =>
        data.via === "csv" &&
        data.file_name === "greenhouse-candidates.csv" &&
        typeof data.batch_tag === "string" &&
        data.created_applications === 1,
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 0 applications. Skipped 2 duplicates. 1 rows failed.");
  expect(await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email))).toHaveLength(1);
  expect(await db.select({ id: applications.id }).from(applications).where(eq(applications.candidateId, found[0].id))).toHaveLength(1);

  const [otherJob] = await db.select({ id: jobs.id }).from(jobs).where(ne(jobs.id, job.id)).limit(1);
  if (!otherJob) throw new Error("Synthetic seed needs another job for generic CSV mapping.");
  await page.getByLabel("Candidate CSV file").setInputFiles({
    name: "generic.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`Person,Contact\n${name},${email}\n`),
  });
  await page.getByLabel("Full name").selectOption("Person");
  await page.getByLabel("Email").selectOption("Contact");
  await page.getByLabel("Job for all rows without a mapped job title").selectOption(otherJob.id);
  await expect(page.getByText("1 ready · 0 repeated within file · 0 invalid")).toBeVisible();
  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 1 applications. Skipped 0 duplicates. 0 rows failed.");
  const allApplications = await db
    .select({ jobId: applications.jobId })
    .from(applications)
    .where(eq(applications.candidateId, found[0].id));
  expect(allApplications.map((application) => application.jobId)).toEqual(expect.arrayContaining([job.id, otherJob.id]));
  expect(allApplications).toHaveLength(2);
});

test("Ashby and Lever presets auto-detect, import stage history, rejection reasons, and notes idempotently, and render on candidate timeline", async ({
  page,
}) => {
  const [job] = await db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing.");
  const jobStages = await db
    .select({ id: stages.id, name: stages.name, position: stages.position })
    .from(stages)
    .where(eq(stages.jobId, job.id))
    .orderBy(asc(stages.position));
  if (jobStages.length < 3) throw new Error("Expected at least 3 stages on senior-software-engineer.");

  const [firstStage, secondStage, thirdStage] = jobStages;
  const suffix = randomUUID().slice(0, 8);
  const ashbyRejectedEmail = `maya.lin.${suffix}@example.com`;
  const ashbyHiredEmail = `elena.vance.${suffix}@example.com`;
  const batchTag = `imported-ashby-demo-${suffix}`;

  const ashbyCsv = [
    'Name,"Email Address (Primary, Personal)","Phone Number (Primary, Personal)",LinkedIn Profile URL,Location,Tags,Job,Current Interview Stage Name,Outcome with Archive Reason,Source,Started At,Archive Reason,Archive Reason Type,Archive Reason Note,Archived At,Hired At,Average Overall Recommendation,Notes',
    `"Maya Lin (${suffix})","${ashbyRejectedEmail}","+1 555-0211","https://www.linkedin.com/in/maya-${suffix}","San Francisco, CA","backend, distributed","${job.title}","${secondStage.name}","Rejected by Org","Inbound","2026-02-03T15:00:00Z","Technical skills gap","Rejected by org","Strong distributed fundamentals; revisit later","2026-02-18T17:30:00Z","","3.25","Met at systems meetup; thoughtful questions"`,
    `"Elena Vance (${suffix})","${ashbyHiredEmail}","+1 555-0212","https://www.linkedin.com/in/elena-${suffix}","New York, NY","platform","${job.title}","${thirdStage.name}","Hired","Referral","2026-01-10T12:00:00Z","","","","","2026-02-05T19:00:00Z","3.90","Strong references from prior team"`,
  ].join("\n");

  await signInAsAdmin(page);
  await page.setViewportSize({ width: 1280, height: 960 });

  await page.getByLabel("Candidate CSV file").setInputFiles({
    name: "ashby-job-considerations.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(ashbyCsv),
  });

  await expect(page.getByText("Auto-detected: Ashby (Custom List CSV)")).toBeVisible();
  await page.getByLabel("Import batch tag").fill(batchTag);
  await expect(page.getByLabel("Import warnings")).toContainText("preserved as candidate notes");
  await expect(page.getByLabel("Import warnings")).toContainText("no recorded privacy-notice consent");

  if (process.env.CAPTURE_MIGRATION_SCREENSHOTS === "1") {
    mkdirSync(screenshotsDir, { recursive: true });
    // Hide sticky chrome so full-page captures do not stamp the nav mid-scroll.
    await page.addStyleTag({ content: "header.sticky { position: static !important; }" });
    await page.screenshot({ path: join(screenshotsDir, "01-ashby-dry-run-preview.png"), fullPage: true });
  }

  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 2 applications. Skipped 0 duplicates. 0 rows failed.");
  await expect(page.getByRole("link", { name: `#${batchTag}` })).toBeVisible();

  if (process.env.CAPTURE_MIGRATION_SCREENSHOTS === "1") {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.addStyleTag({ content: "header.sticky { position: static !important; }" });
    await page.screenshot({ path: join(screenshotsDir, "02-ashby-import-summary.png"), fullPage: true });
  }

  // Re-running the exact same Ashby CSV creates zero duplicate candidates, applications, or notes.
  const [mayaRow] = await db.select().from(candidates).where(eq(candidates.email, ashbyRejectedEmail));
  expect(mayaRow).toBeTruthy();
  expect(mayaRow.tags).toEqual(expect.arrayContaining(["backend", "distributed", batchTag]));
  const notesBeforeRerun = await db.select().from(notes).where(eq(notes.candidateId, mayaRow.id));
  expect(notesBeforeRerun).toHaveLength(2); // Explicit note + Average Overall Recommendation converted note

  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 0 applications. Skipped 2 duplicates. 0 rows failed.");
  const notesAfterRerun = await db.select().from(notes).where(eq(notes.candidateId, mayaRow.id));
  expect(notesAfterRerun).toHaveLength(2);

  // Verify candidate timeline renders stage move, rejection reason, notes, and privacy consent notice.
  await page.goto(`/candidates/${mayaRow.id}`);
  await expect(page.getByRole("heading", { name: `Maya Lin (${suffix})` })).toBeVisible();
  await expect(
    page.getByText("Reason: Technical skills gap — Strong distributed fundamentals; revisit later"),
  ).toBeVisible();
  await expect(page.getByText(`moved them from ${firstStage.name} to ${secondStage.name}`)).toBeVisible();
  await expect(
    page.getByText("rejected them: Technical skills gap — Strong distributed fundamentals; revisit later"),
  ).toBeVisible();
  await expect(page.getByText("Met at systems meetup; thoughtful questions")).toBeVisible();
  await expect(page.getByText("No privacy notice consent recorded.")).toBeVisible();

  if (process.env.CAPTURE_MIGRATION_SCREENSHOTS === "1") {
    await page.screenshot({ path: join(screenshotsDir, "03-imported-candidate-timeline.png"), fullPage: true });
  }

  // Lever multi-row stage transition export merges stage milestones onto one application timeline.
  const leverEmail = `sam.rivera.${suffix}@example.com`;
  const leverCsv = [
    "Opportunity ID,Contact ID,Contact Name,Emails,Phones,Location,Links,Origin,Sources,Tags,Created At (UTC),Applied At (UTC),Posting Title,Is Opportunity Archived,Archive Reason,Archived At (UTC),Current Stage Name,Stage Entered At (UTC),Hired At (UTC),Stage Name,Entered Stage Event At (UTC)",
    `opp-${suffix},cnt-${suffix},Sam Rivera (${suffix}),"${leverEmail}","+1 555-0311","Austin, TX","https://www.linkedin.com/in/sam-${suffix}",applied,Career Site,golang,2026-03-01 09:00:00,2026-03-01 09:05:00,"${job.title}",false,,,"${thirdStage.name}",2026-03-12 16:00:00,,"${firstStage.name}",2026-03-01 09:05:00`,
    `opp-${suffix},cnt-${suffix},Sam Rivera (${suffix}),"${leverEmail}","+1 555-0311","Austin, TX","https://www.linkedin.com/in/sam-${suffix}",applied,Career Site,golang,2026-03-01 09:00:00,2026-03-01 09:05:00,"${job.title}",false,,,"${thirdStage.name}",2026-03-12 16:00:00,,"${secondStage.name}",2026-03-05 14:30:00`,
    `opp-${suffix},cnt-${suffix},Sam Rivera (${suffix}),"${leverEmail}","+1 555-0311","Austin, TX","https://www.linkedin.com/in/sam-${suffix}",applied,Career Site,golang,2026-03-01 09:00:00,2026-03-01 09:05:00,"${job.title}",false,,,"${thirdStage.name}",2026-03-12 16:00:00,,"${thirdStage.name}",2026-03-12 16:00:00`,
  ].join("\n");

  await page.goto("/candidates/import");
  await page.getByLabel("Candidate CSV file").setInputFiles({
    name: "lever-opportunities.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(leverCsv),
  });
  await expect(page.getByText("Auto-detected: Lever (Opportunities Export CSV)")).toBeVisible();
  await expect(page.getByText("2 stage events merged")).toBeVisible();
  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 1 applications. Skipped 0 duplicates. 0 rows failed.");

  const [samCandidate] = await db.select().from(candidates).where(eq(candidates.email, leverEmail));
  const [samApp] = await db.select().from(applications).where(eq(applications.candidateId, samCandidate.id));
  const samEvents = await db
    .select()
    .from(activity)
    .where(eq(activity.applicationId, samApp.id))
    .orderBy(asc(activity.createdAt));
  const stageMoves = samEvents.filter((e) => e.type === "stage_changed");
  expect(stageMoves).toHaveLength(2);
  expect(stageMoves[0].data).toEqual({ from: firstStage.id, to: secondStage.id });
  expect(stageMoves[1].data).toEqual({ from: secondStage.id, to: thirdStage.id });
});

test("consent-less imported candidates follow retention rules by historical date, and unsupported/formula files are guarded", async ({
  page,
}) => {
  const [job] = await db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing.");

  await signInAsAdmin(page);

  // Unsupported Excel file is rejected with an actionable message.
  await page.getByLabel("Candidate CSV file").setInputFiles({
    name: "greenhouse-report.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("PK\u0003\u0004fake-xlsx"),
  });
  await expect(page.locator("form").getByRole("alert")).toContainText(
    "Excel files (.xls, .xlsx) cannot be imported directly",
  );

  const suffix = randomUUID().slice(0, 8);
  const oldRejectedEmail = `old.rejected.${suffix}@example.com`;
  const recentRejectedEmail = `recent.rejected.${suffix}@example.com`;
  const oldActiveEmail = `old.active.${suffix}@example.com`;
  const formulaEmail = `formula.safe.${suffix}@example.com`;

  const retentionAndFormulaCsv = [
    "Name,Email,Job Title,Status,Applied At,Rejection Reason,Notes",
    `Old Rejected,${oldRejectedEmail},${job.title},rejected,2022-05-10,Position filled,Archived in old ATS`,
    `Recent Rejected,${recentRejectedEmail},${job.title},rejected,2026-11-25,Technical skills gap,Recent screen`,
    `Old Active,${oldActiveEmail},${job.title},active,2022-05-10,,Long-term pipeline`,
    `"=HYPERLINK(""http://evil.example"",""Click"")",${formulaEmail},${job.title},active,2026-11-25,,@SUM(1+1)`,
  ].join("\n");

  await page.getByLabel("Candidate CSV file").setInputFiles({
    name: "retention-and-formula.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(retentionAndFormulaCsv),
  });
  await expect(page.getByLabel("Import warnings")).toContainText("Neutralized spreadsheet formula prefixes");
  await page.getByRole("button", { name: "Import ready rows" }).click();
  await expect(page.getByRole("status")).toContainText("Imported 4 applications.");

  const [oldRejected] = await db.select().from(candidates).where(eq(candidates.email, oldRejectedEmail));
  const [recentRejected] = await db.select().from(candidates).where(eq(candidates.email, recentRejectedEmail));
  const [oldActive] = await db.select().from(candidates).where(eq(candidates.email, oldActiveEmail));
  const [formulaCandidate] = await db.select().from(candidates).where(eq(candidates.email, formulaEmail));

  expect(oldRejected.consentedAt).toBeNull();
  expect(formulaCandidate.fullName.startsWith("'=")).toBe(true);

  const expiredIds = await expiredCandidateIds(12, new Date("2026-12-07T00:00:00.000Z"));
  expect(expiredIds).toContain(oldRejected.id);
  expect(expiredIds).not.toContain(recentRejected.id);
  expect(expiredIds).not.toContain(oldActive.id);
});
