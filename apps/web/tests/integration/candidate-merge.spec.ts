import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  applicationNotes, applications, auditLog, candidateAliases, candidates, createDb, emails, interviews, jobs, notes,
  scorecards, users,
} from "@pennyats/db";
import { expect, test } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);

async function signIn(page: import("@playwright/test").Page, email = "admin@example.com") {
  await page.goto("/candidates");
  if (/\/login$/.test(page.url())) {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  }
}

test("merging two profiles keeps every child record, resolves the old id, and records who merged", async ({ page }) => {
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
  const open = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.status, "open"), eq(jobs.confidential, false))).limit(2);
  if (open.length < 2) throw new Error("Synthetic seed needs two open jobs.");
  const [job1, job2] = open;
  const suffix = randomUUID().slice(0, 8);

  const [keep] = await db.insert(candidates).values({ fullName: `Merge Keep ${suffix}`, email: `merge-keep-${suffix}@example.com`, tags: ["alpha"] }).returning({ id: candidates.id });
  const [dupe] = await db.insert(candidates).values({ fullName: `Merge Dupe ${suffix}`, email: `merge-dupe-${suffix}@example.com`, phone: "555-0101", tags: ["beta"], resumeKey: `merge-test-${suffix}.txt`, resumeName: "old.txt" }).returning({ id: candidates.id });
  const [keepApp] = await db.insert(applications).values({ candidateId: keep.id, jobId: job1.id, status: "rejected" }).returning({ id: applications.id });
  const [dupeSame] = await db.insert(applications).values({ candidateId: dupe.id, jobId: job1.id, status: "active" }).returning({ id: applications.id });
  const [dupeOther] = await db.insert(applications).values({ candidateId: dupe.id, jobId: job2.id, status: "active" }).returning({ id: applications.id });
  await db.insert(notes).values({ candidateId: dupe.id, authorId: admin.id, body: `Dupe note ${suffix}` });
  await db.insert(applicationNotes).values([
    { applicationId: keepApp.id, kind: "phone_screen", body: "Keep screen", authorId: admin.id },
    { applicationId: dupeSame.id, kind: "phone_screen", body: "Dupe screen", authorId: admin.id },
  ]);
  const [interview] = await db.insert(interviews).values({ applicationId: dupeSame.id, name: "Panel", stageName: "Interview" }).returning({ id: interviews.id });
  await db.insert(scorecards).values({ applicationId: dupeSame.id, authorId: admin.id, stageName: "Interview", interviewId: interview.id, recommendation: "yes" });
  await db.insert(emails).values({ candidateId: dupe.id, applicationId: dupeSame.id, subject: "Hello", body: "Hi", status: "skipped" });

  try {
    await signIn(page);
    await page.goto(`/candidates/merge?keep=${keep.id}&merge=${dupe.id}`);
    await expect(page.getByRole("heading", { name: "Merge two profiles" })).toBeVisible();
    // The active application on the shared job is suggested over the rejected one.
    await expect(page.getByText("It is still active.")).toBeVisible();
    await page.getByLabel(/I checked that these are the same person/).check();
    await page.getByRole("button", { name: "Merge profiles" }).click();
    await expect(page).toHaveURL(new RegExp(`/candidates/${keep.id}`));

    expect(await db.select().from(candidates).where(eq(candidates.id, dupe.id))).toHaveLength(0);
    const apps = await db.select().from(applications).where(eq(applications.candidateId, keep.id));
    expect(apps.map((a) => a.jobId).sort()).toEqual([job1.id, job2.id].sort());
    expect(apps.find((a) => a.jobId === job1.id)?.id).toBe(dupeSame.id); // the active one stayed
    expect(apps.find((a) => a.jobId === job2.id)?.id).toBe(dupeOther.id);
    expect(await db.select().from(notes).where(eq(notes.candidateId, keep.id))).toHaveLength(1);
    expect(await db.select().from(emails).where(eq(emails.candidateId, keep.id))).toHaveLength(1);
    expect(await db.select().from(scorecards).where(eq(scorecards.applicationId, dupeSame.id))).toHaveLength(1);
    expect(await db.select().from(interviews).where(eq(interviews.applicationId, dupeSame.id))).toHaveLength(1);
    // Same note kind on both: the second is appended, not lost.
    const [screen] = await db.select().from(applicationNotes).where(eq(applicationNotes.applicationId, dupeSame.id));
    expect(screen.body).toContain("Dupe screen");
    expect(screen.body).toContain("Keep screen");
    const [survivor] = await db.select().from(candidates).where(eq(candidates.id, keep.id));
    expect(survivor.tags.sort()).toEqual(["alpha", "beta"]);
    expect(survivor.phone).toBe("555-0101"); // filled from the merged profile
    expect(survivor.resumeKey).toBe(`merge-test-${suffix}.txt`);

    const [alias] = await db.select().from(candidateAliases).where(eq(candidateAliases.id, dupe.id));
    expect(alias.candidateId).toBe(keep.id);
    expect(alias.mergedBy).toBe(admin.id);
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, "candidate_merged"), eq(auditLog.actorType, "user")))
      .orderBy(auditLog.createdAt).then((rows) => rows.filter((r) => (r.data as { mergedId?: string }).mergedId === dupe.id));
    expect(audit.actorType).toBe("user");

    // The old profile link opens the surviving profile.
    await page.goto(`/candidates/${dupe.id}`);
    await expect(page).toHaveURL(new RegExp(`/candidates/${keep.id}`));
    await expect(page.getByText("1 duplicate profile was merged into this one.")).toBeVisible();
  } finally {
    await db.delete(candidates).where(inArray(candidates.id, [keep.id, dupe.id]));
  }
});

test("a merge is blocked when both profiles have scored the same stage by the same interviewer, and nothing changes", async ({ page }) => {
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.status, "open"), eq(jobs.confidential, false))).limit(1);
  const suffix = randomUUID().slice(0, 8);
  const [a] = await db.insert(candidates).values({ fullName: `Block A ${suffix}`, email: `block-a-${suffix}@example.com` }).returning({ id: candidates.id });
  const [b] = await db.insert(candidates).values({ fullName: `Block B ${suffix}`, email: `block-b-${suffix}@example.com` }).returning({ id: candidates.id });
  const [appA] = await db.insert(applications).values({ candidateId: a.id, jobId: job.id }).returning({ id: applications.id });
  const [appB] = await db.insert(applications).values({ candidateId: b.id, jobId: job.id }).returning({ id: applications.id });
  await db.insert(scorecards).values([
    { applicationId: appA.id, authorId: admin.id, stageName: "Screen", recommendation: "yes" },
    { applicationId: appB.id, authorId: admin.id, stageName: "Screen", recommendation: "no" },
  ]);
  try {
    await signIn(page);
    await page.goto(`/candidates/merge?keep=${a.id}&merge=${b.id}`);
    await page.getByLabel(/I checked that these are the same person/).check();
    await page.getByRole("button", { name: "Merge profiles" }).click();
    await expect(page.locator("form [role=alert]")).toContainText("scored both applications for the same stage");
    expect(await db.select().from(candidates).where(inArray(candidates.id, [a.id, b.id]))).toHaveLength(2);
    expect(await db.select().from(applications).where(inArray(applications.id, [appA.id, appB.id]))).toHaveLength(2);
  } finally {
    await db.delete(candidates).where(inArray(candidates.id, [a.id, b.id]));
  }
});

test("without edit access to every candidate the merge screen refuses", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, "dana.interviewer@example.com");
  await page.goto(`/candidates/merge?keep=${randomUUID()}&merge=${randomUUID()}`);
  // A missing permission answers 403 with the standard page, never the merge form.
  await expect(page.getByRole("button", { name: "Merge profiles" })).toHaveCount(0);
  await context.close();
});
