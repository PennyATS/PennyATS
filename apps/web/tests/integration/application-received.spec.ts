import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import { applications, candidates, createDb, emails, jobs, settings } from "@pennyats/db";
import { expect, test } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);

async function apply(page: import("@playwright/test").Page, slug: string, name: string, email: string) {
  await page.goto(`/careers/${slug}`);
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByRole("status")).toContainText("Thanks for applying");
}

async function receipts(candidateId: string) {
  return db.select().from(emails).where(like(emails.triggerKey, "received:%")).then((rows) => rows.filter((r) => r.candidateId === candidateId));
}

test("applying records one confirmation (skipped without SMTP), never twice, throttled per candidate, and the toggle stops it", async ({ page }) => {
  const open = await db.select({ id: jobs.id, slug: jobs.slug }).from(jobs).where(and(eq(jobs.status, "open"), eq(jobs.confidential, false))).orderBy(desc(jobs.createdAt)).limit(6);
  const [jobA, jobB] = open.filter((j) => j.slug);
  if (!jobA || !jobB) throw new Error("Synthetic seed needs two open jobs.");
  const suffix = randomUUID().slice(0, 8);
  const email = `received-${suffix}@example.com`;
  const [prior] = await db.select().from(settings).where(eq(settings.key, "application_received"));
  const ids: string[] = [];
  try {
    await db.delete(settings).where(eq(settings.key, "application_received"));
    await apply(page, jobA.slug, `Received Test ${suffix}`, email);
    const [cand] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
    ids.push(cand.id);
    await expect.poll(async () => (await receipts(cand.id)).length).toBe(1);
    const [row] = await receipts(cand.id);
    // The integration server has no SMTP: the apply succeeded and the skip is recorded for recruiters.
    expect(row.status).toBe("skipped");
    expect(row.error).toContain("SMTP");
    expect(row.subject).toContain("We received your application");
    expect(row.body).not.toContain("{{");

    // Re-submitting the same job, or another job within the hour, adds nothing.
    await apply(page, jobA.slug, `Received Test ${suffix}`, email);
    await apply(page, jobB.slug, `Received Test ${suffix}`, email);
    expect((await receipts(cand.id)).length).toBe(1);

    // Turned off for the workspace: a new applicant gets no record at all.
    await db.insert(settings).values({ key: "application_received", value: { enabled: false, templateId: null, jobs: {} } })
      .onConflictDoUpdate({ target: settings.key, set: { value: { enabled: false, templateId: null, jobs: {} } } });
    const other = `received-off-${suffix}@example.com`;
    await apply(page, jobA.slug, `Received Off ${suffix}`, other);
    const [off] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, other));
    ids.push(off.id);
    expect((await receipts(off.id)).length).toBe(0);
  } finally {
    if (ids.length) {
      await db.delete(applications).where(inArray(applications.candidateId, ids));
      await db.delete(candidates).where(inArray(candidates.id, ids));
    }
    await db.delete(settings).where(eq(settings.key, "application_received"));
    if (prior) await db.insert(settings).values(prior);
  }
});
