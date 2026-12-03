import { randomUUID } from "node:crypto";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { applications, hashPassword, jobTeam, jobs, notifications, roleIdFor, stages, userOnboarding, users } from "@pennyats/db";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { db, seededUsers } from "./api-helpers";

test.describe.configure({ mode: "serial" });
const initialPassword = "personal-test-password-123";
const nextPassword = "personal-test-password-456";
const created: string[] = [];

async function syntheticUser() {
  const [user] = await db.insert(users).values({ email: `personal.${randomUUID()}@example.com`, name: "Original Name", roleId: await roleIdFor(db, "recruiter"), passwordHash: await hashPassword(initialPassword) }).returning({ id: users.id, email: users.email });
  created.push(user.id);
  await db.insert(userOnboarding).values({ userId: user.id, tourSeenAt: new Date() });
  return user;
}

async function signIn(browser: Browser, email: string, password = initialPassword) {
  const ip = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test.afterAll(async () => {
  for (const id of created) await db.delete(users).where(eq(users.id, id));
});

test("profile name and timezone save and appear in navigation and local times", async ({ browser }) => {
  const user = await syntheticUser();
  const page = await signIn(browser, user.email);
  try {
    await test.step("save profile", async () => {
      await page.goto("/settings/profile");
      await page.getByLabel("Name *").fill("  Updated Name  ");
      await page.getByLabel("Timezone").selectOption("America/Los_Angeles");
      await page.getByLabel("Avatar initials color").selectOption("blue");
      await page.getByRole("button", { name: "Save profile" }).click();
      await expect(page.getByRole("status")).toContainText("Profile saved");
    });
    await test.step("show saved profile", async () => {
      await expect(page.getByRole("button", { name: "Account: Updated Name" })).toBeVisible();
      await page.reload();
      await expect(page.getByLabel("Timezone")).toHaveValue("America/Los_Angeles");
      await expect(page.locator('.avatar-initials[data-avatar-color="blue"]').first()).toBeVisible();
    });
    await test.step("display saved timezone", async () => {
      const [app] = await db.select({ id: applications.id }).from(applications).limit(1);
      await db.insert(notifications).values({ userId: user.id, kind: "application", applicationId: app.id, createdAt: new Date("2026-07-01T12:00:00Z") });
      await page.goto("/notifications");
      await expect(page.locator("time").first()).toContainText(/5:00\s*AM/i);
    });
  } finally {
    await page.context().close().catch(() => {});
  }
});

test("password change rejects the wrong current password, revokes other sessions, and retains this one", async ({ browser }) => {
  const user = await syntheticUser();
  const other = await signIn(browser, user.email);
  const current = await signIn(browser, user.email);
  try {
    await current.goto("/settings/security");
    await current.getByLabel("Current password").first().fill("wrong-password");
    await current.getByLabel("New password *", { exact: true }).fill(nextPassword);
    await current.getByLabel("Confirm new password").fill(nextPassword);
    await current.getByRole("button", { name: "Change password" }).click();
    await expect(current.getByRole("alert").first()).toContainText("Current password is incorrect");
    await current.getByLabel("Current password").first().fill(initialPassword);
    await current.getByLabel("New password *", { exact: true }).fill(nextPassword);
    await current.getByLabel("Confirm new password").fill(nextPassword);
    await current.getByRole("button", { name: "Change password" }).click();
    await expect(current.getByRole("status").first()).toContainText("Password changed");
    await current.goto("/settings/profile");
    await expect(current.getByRole("heading", { name: "Profile" })).toBeVisible();
    await other.goto("/settings/profile");
    await expect(other).toHaveURL(/\/login/);
  } finally {
    await current.context().close();
    await other.context().close();
  }
});

test("stage-move preference suppresses new rows and allows them again when enabled", async ({ browser }) => {
  const { recruiter } = await seededUsers();
  const [recipient] = await db.select({ preferences: users.notificationPreferences }).from(users).where(eq(users.id, recruiter.id));
  const candidates = await db.select({ appId: applications.id, candidateId: applications.candidateId, jobId: jobs.id, stageId: applications.stageId }).from(applications).innerJoin(jobs, eq(jobs.id, applications.jobId)).innerJoin(jobTeam, and(eq(jobTeam.jobId, jobs.id), eq(jobTeam.userId, recruiter.id))).where(and(isNull(jobs.recruiterId), isNull(jobs.hiringManagerId), eq(jobs.status, "open"), eq(applications.status, "active"))).limit(30);
  const target = candidates.find((row) => row.stageId !== null);
  if (!target) throw new Error("Seeded recruiter needs an active application on an open team job.");
  const options = await db.select({ id: stages.id }).from(stages).where(and(eq(stages.jobId, target.jobId), ne(stages.id, target.stageId!))).limit(1);
  expect(options.length).toBeGreaterThan(0);
  const admin = await signIn(browser, "admin@example.com", "pennyats-demo");
  const count = async () => (await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(notifications).where(and(eq(notifications.userId, recruiter.id), eq(notifications.kind, "stage_changed"), eq(notifications.applicationId, target.appId))))[0].n;
  try {
    await db.update(users).set({ notificationPreferences: { ...recipient.preferences, stage_changed: false } }).where(eq(users.id, recruiter.id));
    const before = await count();
    await admin.goto(`/candidates/${target.candidateId}`);
    await admin.locator(`select#stage-${target.appId}`).selectOption(options[0].id);
    await admin.locator(`select#stage-${target.appId}`).locator("xpath=../..").getByRole("button", { name: "Move" }).click();
    await expect.poll(async () => (await db.select({ stageId: applications.stageId }).from(applications).where(eq(applications.id, target.appId)))[0].stageId).toBe(options[0].id);
    expect(await count()).toBe(before);
    await db.update(users).set({ notificationPreferences: { ...recipient.preferences, stage_changed: true } }).where(eq(users.id, recruiter.id));
    await admin.reload();
    await admin.locator(`select#stage-${target.appId}`).selectOption(target.stageId!);
    await admin.locator(`select#stage-${target.appId}`).locator("xpath=../..").getByRole("button", { name: "Move" }).click();
    await expect.poll(count).toBe(before + 1);
  } finally {
    await db.update(users).set({ notificationPreferences: recipient.preferences }).where(eq(users.id, recruiter.id));
    await admin.context().close();
  }
});
