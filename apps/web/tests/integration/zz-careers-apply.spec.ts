import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { candidateEeoResponses, candidates, createDb, jobs } from "@pennyats/db";
import { expect, test } from "@playwright/test";
import { openSensitiveField, rekeySensitiveField } from "../../src/lib/field-encryption";
import { exportCandidate } from "../../src/lib/privacy";

const db = createDb(process.env.TEST_DATABASE_URL);

/** Phone-sized Chromium viewport (avoid devices[] here: it sets defaultBrowserType and breaks describe workers). */
const PHONE = { width: 390, height: 844 };

test("careers apply works on a phone-sized viewport with labeled fields", async ({ page }) => {
  await page.setViewportSize(PHONE);

  const [job] = await db
    .select({ id: jobs.id, slug: jobs.slug, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");

  const suffix = randomUUID().slice(0, 8);
  const name = `Mobile Candidate ${suffix}`;
  const email = `mobile-${suffix}@example.com`;

  await page.goto("/careers");
  await expect(page.getByRole("heading", { name: "Open roles", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /Skip to content/i })).toHaveAttribute("href", "#careers-main");
  await expect(page.getByRole("link", { name: job.title })).toHaveAttribute("href", `/careers/${job.slug}`);
  await page.goto(`/careers/${job.slug}`);

  await expect(page.getByRole("heading", { name: job.title, level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Apply", level: 2 })).toBeVisible();
  await expect(page.getByText("No account needed")).toBeVisible();

  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Gender").selectOption("Woman");
  await page.getByLabel("Race or ethnicity").selectOption("Asian");
  const submit = page.getByRole("button", { name: "Submit application" });
  await submit.scrollIntoViewIfNeeded();
  await submit.click();

  // Prefer a concrete success or form error over an indefinite Working... state.
  const thanks = page.getByRole("heading", { name: "Application received", level: 3 });
  const formError = page.locator("form [role='alert']");
  await expect(thanks.or(formError)).toBeVisible({ timeout: 20_000 });
  if (await formError.isVisible()) {
    throw new Error(`Careers apply failed: ${await formError.innerText()}`);
  }
  await expect(thanks).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Thanks for applying");
  const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
  const [eeo] = await db.select().from(candidateEeoResponses).where(eq(candidateEeoResponses.candidateId, candidate.id));
  expect(eeo.gender).toMatch(/^pae1\./);
  expect(eeo.raceEthnicity).toMatch(/^pae1\./);
  expect(openSensitiveField(eeo.gender!, { candidateId: candidate.id, field: "eeo.gender" })).toBe("Woman");
  const exported = await exportCandidate(candidate.id);
  expect(exported?.voluntaryEeo).toMatchObject({ gender: "Woman", raceEthnicity: "Asian" });

  // Existing pre-encryption rows remain exportable, then become opaque after migration.
  await db.update(candidateEeoResponses).set({ gender: "Woman", raceEthnicity: "Asian" })
    .where(eq(candidateEeoResponses.candidateId, candidate.id));
  const legacyExport = await exportCandidate(candidate.id);
  expect(legacyExport?.voluntaryEeo).toMatchObject({ gender: "Woman", raceEthnicity: "Asian" });
  await db.update(candidateEeoResponses).set({
    gender: rekeySensitiveField("Woman", { candidateId: candidate.id, field: "eeo.gender" }),
    raceEthnicity: rekeySensitiveField("Asian", { candidateId: candidate.id, field: "eeo.raceEthnicity" }),
  }).where(eq(candidateEeoResponses.candidateId, candidate.id));
  const [migrated] = await db.select().from(candidateEeoResponses)
    .where(eq(candidateEeoResponses.candidateId, candidate.id));
  expect(migrated.gender).toMatch(/^pae1\./);
  expect(migrated.raceEthnicity).toMatch(/^pae1\./);
  const migratedExport = await exportCandidate(candidate.id);
  expect(migratedExport?.voluntaryEeo).toMatchObject({ gender: "Woman", raceEthnicity: "Asian" });
});

test("desktop careers apply still works", async ({ page }) => {
  const [job] = await db
    .select({ slug: jobs.slug, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");

  const suffix = randomUUID().slice(0, 8);
  await page.goto(`/careers/${job.slug}`);
  await page.getByLabel("Full name").fill(`Desktop Candidate ${suffix}`);
  await page.getByLabel("Email").fill(`desktop-${suffix}@example.com`);
  const submit = page.getByRole("button", { name: "Submit application" });
  await submit.scrollIntoViewIfNeeded();
  await submit.click();
  await expect(page.getByRole("status")).toContainText("Thanks for applying");
});
