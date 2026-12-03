/**
 * Integrity review screens (#217) in a browser, against a seeded database: the candidate Integrity
 * tab (review, dismiss, resolve, reopen, recheck), the review list and its filters, and that
 * interviewers and executives cannot reach either. All data is synthetic.
 */
import { randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { applications, candidates, createDb, integrityFindings, jobs, jobTeam, roles, settings, stages, users } from "@pennyats/db";
import { expect, test, type Page } from "@playwright/test";
import { runIntegrityCheck } from "../../src/lib/integrity";

test.describe.configure({ mode: "serial" });

const db = createDb(process.env.TEST_DATABASE_URL);
const suffix = randomUUID().slice(0, 8);
const created: string[] = [];
let jobId = "";
let first = { id: "", name: "" };
let second = { id: "", name: "" };

async function signIn(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.beforeAll(async () => {
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  jobId = job.id;
  const [stage] = await db.select({ id: stages.id }).from(stages).where(eq(stages.jobId, jobId)).limit(1);
  // Two synthetic records that share a profile link: a needs_review observation on each.
  const link = `https://www.linkedin.com/in/review-${suffix}`;
  const phone = `9${Array.from({ length: 9 }, () => randomInt(10)).join("")}`;
  for (const name of [`Review First ${suffix}`, `Review Second ${suffix}`]) {
    const [c] = await db
      .insert(candidates)
      .values({ fullName: name, email: `${name.replace(/\W+/g, "-").toLowerCase()}@example.com`, linkedinUrl: link, phone })
      .returning({ id: candidates.id });
    created.push(c.id);
    await db.insert(applications).values({ candidateId: c.id, jobId, stageId: stage.id });
  }
  first = { id: created[0], name: `Review First ${suffix}` };
  second = { id: created[1], name: `Review Second ${suffix}` };
  await runIntegrityCheck(first.id, "manual");
});

test.afterAll(async () => {
  if (created.length) await db.delete(candidates).where(inArray(candidates.id, created));
});

const findingsOf = (candidateId: string) => db.select().from(integrityFindings).where(eq(integrityFindings.candidateId, candidateId));

test("a recruiter works an observation from the review list through the Integrity tab", async ({ page }) => {
  await signIn(page, "recruiter@example.com");

  // The review list shows open observations, needs review first, and filters by check and job.
  await page.goto(`/integrity?rule=profile_url.shared&job=${jobId}`);
  await expect(page.getByRole("heading", { name: "Integrity review", level: 1 })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: first.name });
  await expect(row).toContainText("Needs review");
  await expect(page.getByRole("row").filter({ hasText: second.name })).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText(/fraud|fake|score/i);

  // Into the candidate, carrying the list's filters back.
  await row.getByRole("link", { name: first.name }).click();
  await expect(page).toHaveURL(new RegExp(`/candidates/${first.id}/integrity\\?review=1&job=${jobId}&rule=profile_url.shared`));
  const tabs = page.getByRole("navigation", { name: "Candidate sections" });
  await expect(tabs.getByRole("link", { name: /^Integrity/ })).toHaveAttribute("aria-current", "page");
  const card = page.getByRole("article").filter({ hasText: "Professional profile link" });
  await expect(card).toContainText("Needs review");
  await expect(card.getByRole("link", { name: second.name })).toBeVisible();
  await card.getByText("What this can and cannot show").click();
  await expect(card).toContainText("Does not show");

  // Dismissing needs a reason.
  await card.getByRole("button", { name: "Dismiss as not an issue" }).click();
  await expect(card.locator("p[role=alert]")).toContainText("Add a reason");
  await card.getByLabel(/Note/).fill("Same person added twice by two recruiters.");
  await card.getByRole("button", { name: "Dismiss as not an issue" }).click();
  await expect(page.getByRole("article").filter({ hasText: "Professional profile link" })).toContainText("Dismissed");
  const dismissed = (await findingsOf(first.id)).find((f) => f.ruleId === "profile_url.shared");
  expect(dismissed?.status).toBe("dismissed");

  // Reopen, then resolve with a note; the history keeps every decision.
  const again = page.getByRole("article").filter({ hasText: "Professional profile link" });
  await again.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("article").filter({ hasText: "Professional profile link" }).getByRole("button", { name: "Resolve" })).toBeVisible();
  const reopened = page.getByRole("article").filter({ hasText: "Professional profile link" });
  await reopened.getByLabel(/Note/).fill("Records merged.");
  await reopened.getByRole("button", { name: "Resolve" }).click();
  const resolved = page.getByRole("article").filter({ hasText: "Professional profile link" });
  await expect(resolved).toContainText("Resolved");
  await expect(resolved.getByRole("list", { name: "Review history" })).toContainText("Records merged.");

  // Mark another observation reviewed, and recheck.
  const phone = page.getByRole("article").filter({ hasText: "Phone number" });
  await phone.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(page.getByRole("article").filter({ hasText: "Phone number" })).toContainText("Reviewed");
  await page.getByRole("button", { name: "Recheck now" }).click();
  await expect(page.locator("p[role=status]").first()).toContainText("Checked.");
  // A person's decision survives a recheck.
  expect((await findingsOf(first.id)).find((f) => f.ruleId === "profile_url.shared")?.status).toBe("resolved");

  // Back to the list with the same filters; the open-only default no longer lists it.
  await page.getByRole("link", { name: "Back to integrity review" }).click();
  await expect(page).toHaveURL(/\/integrity\?.*rule=profile_url.shared/);
  await expect(page.getByRole("row").filter({ hasText: first.name })).toHaveCount(0);
  await page.goto(`/integrity?status=resolved&rule=profile_url.shared`);
  await expect(page.getByRole("row").filter({ hasText: first.name })).toHaveCount(1);

  // The profile shows the tab with the open count.
  await page.goto(`/candidates/${second.id}`);
  await expect(page.getByRole("navigation", { name: "Candidate sections" })).toContainText("open observation");

  // Nothing about the applications changed.
  const apps = await db.select().from(applications).where(inArray(applications.candidateId, created));
  expect(apps.every((a) => a.status === "active" && a.rejectionReason === null)).toBe(true);
});

test("filters: a date window with nothing in it, and junk values, are handled", async ({ page }) => {
  await signIn(page, "recruiter@example.com");
  await page.goto("/integrity?from=2000-01-01&to=2000-01-02&status=all");
  await expect(page.getByText("No observations match these filters.")).toBeVisible();
  await page.goto("/integrity?status=bogus&rule=nope&job=x");
  await expect(page.getByRole("heading", { name: "Integrity review" })).toBeVisible();
  await expect(page.getByLabel("Status")).toHaveValue("open");
});

for (const who of ["interviewer", "executive"] as const) {
  test(`${who}s cannot reach integrity observations`, async ({ page }) => {
    // The seed's interviewers have names like dana.interviewer@; pick any active one.
    const [interviewer] = await db
      .select({ email: users.email })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(and(eq(roles.key, "interviewer"), eq(users.active, true), like(users.email, "%.interviewer@example.com")))
      .limit(1);
    const email = who === "interviewer" ? interviewer.email : "executive@example.com";
    await signIn(page, email);
    expect((await page.goto("/integrity"))?.status()).toBe(403);
    expect((await page.goto(`/candidates/${first.id}/integrity`))?.status()).toBe(403);
    await page.goto("/candidates");
    await expect(page.getByRole("link", { name: "Integrity review" })).toHaveCount(0);
  });
}

test("hiring managers see observations on their own jobs by default, read only, and an admin can turn that off", async ({ page }) => {
  const [hm] = await db.select({ id: users.id }).from(users).where(eq(users.email, "hiring.manager@example.com"));
  const made: string[] = [];
  const jobIds: string[] = [];
  try {
    for (const mine of [true, false]) {
      const [job] = await db
        .insert(jobs)
        .values({ title: `HM access ${suffix} ${mine ? "mine" : "other"}`, slug: `hm-access-${randomUUID()}`, status: "open" })
        .returning({ id: jobs.id });
      jobIds.push(job.id);
      const [stage] = await db.insert(stages).values({ jobId: job.id, name: "Applied", position: 0 }).returning({ id: stages.id });
      if (mine) await db.insert(jobTeam).values({ jobId: job.id, userId: hm.id, teamRole: "hiring_manager" });
      const [c] = await db
        .insert(candidates)
        .values({ fullName: `HM ${mine ? "Mine" : "Other"} ${suffix}`, email: `hm-${randomUUID()}@example.com`, linkedinUrl: `https://linkedin.com/in/hm-${suffix}` })
        .returning({ id: candidates.id });
      made.push(c.id);
      await db.insert(applications).values({ candidateId: c.id, jobId: job.id, stageId: stage.id });
    }
    const [mine, other] = made;
    await runIntegrityCheck(mine, "manual");

    await signIn(page, "hiring.manager@example.com");
    await page.goto(`/candidates/${mine}/integrity`);
    await expect(page.getByText("Professional profile link also appears on another candidate record").first()).toBeVisible();
    // Read only: no review buttons, and the other job's candidate is not named.
    await expect(page.getByRole("button", { name: /^(Mark reviewed|Resolve|Dismiss)/ })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(`HM Other ${suffix}`);
    expect((await page.goto(`/candidates/${other}/integrity`))?.status()).toBe(404);
    await page.goto("/integrity");
    await expect(page.getByRole("row").filter({ hasText: `HM Mine ${suffix}` })).toHaveCount(1);
    await expect(page.getByRole("row").filter({ hasText: `HM Other ${suffix}` })).toHaveCount(0);

    // An admin turns hiring manager access off.
    await signIn(page, "admin@example.com");
    await page.goto("/settings/integrity");
    await page.getByRole("checkbox", { name: "Hiring Manager can see observations" }).uncheck();
    await page.getByRole("button", { name: "Save access" }).click();
    await expect(page.locator("p[role=status]").last()).toContainText("Saved");

    await signIn(page, "hiring.manager@example.com");
    expect((await page.goto(`/candidates/${mine}/integrity`))?.status()).toBe(403);
    expect((await page.goto("/integrity"))?.status()).toBe(403);
  } finally {
    await db.delete(settings).where(eq(settings.key, "integrity_access"));
    if (made.length) await db.delete(candidates).where(inArray(candidates.id, made));
    if (jobIds.length) await db.delete(jobs).where(inArray(jobs.id, jobIds));
  }
});
