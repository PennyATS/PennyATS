import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { applications, candidates, createDb, jobs } from "@pennyats/db";
import { expect, test } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function seededJob() {
  const [job] = await db.select({ slug: jobs.slug }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");
  return job;
}

for (const [label, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]] as const) {
  test(`careers list and apply pages pass axe (WCAG 2.2 AA tags) on ${label}`, async ({ page }) => {
    await page.setViewportSize(size);
    const job = await seededJob();
    for (const path of ["/careers", `/careers/${job.slug}`]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
      expect(results.violations, `${path}\n${JSON.stringify(results.violations, null, 2)}`).toEqual([]);
    }
  });
}

test("a source in the link is recorded on the candidate; hostile values are cut down", async ({ page }) => {
  const job = await seededJob();
  const suffix = randomUUID().slice(0, 8);
  const email = `source-${suffix}@example.com`;
  try {
    await page.goto(`/careers/${job.slug}?source=LinkedIn%20Jobs%3Cscript%3E`);
    await page.getByLabel("Full name").fill(`Source Test ${suffix}`);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Submit application" }).click();
    await expect(page.getByRole("status")).toContainText("Thanks for applying");
    const [cand] = await db.select({ id: candidates.id, source: candidates.source }).from(candidates).where(eq(candidates.email, email));
    expect(cand.source).toBe("Careers page (linkedin jobs script)");
  } finally {
    const [cand] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
    if (cand) {
      await db.delete(applications).where(eq(applications.candidateId, cand.id));
      await db.delete(candidates).where(eq(candidates.id, cand.id));
    }
  }
});
