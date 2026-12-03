import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  auditLog,
  hashPassword,
  jobs,
  roleIdFor,
  roles,
  settings,
  userOnboarding,
  users,
} from "@pennyats/db";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { db } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const DEMO_PASSWORD = "pennyats-demo";
const SYNTHETIC_PASSWORD = "synthetic-audit-pass-1234";
const cleanupUserIds: string[] = [];
const cleanupJobIds: string[] = [];

async function signIn(browser: Browser, email: string, password = DEMO_PASSWORD): Promise<Page> {
  const page = await (
    await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 20}` },
    })
  ).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test.afterAll(async () => {
  for (const jobId of cleanupJobIds) {
    await db.delete(jobs).where(eq(jobs.id, jobId));
  }
  for (const userId of cleanupUserIds) {
    await db.delete(users).where(eq(users.id, userId));
  }
});

test("records access, auth, settings, and confidentiality audit events without secrets, filters and exports CSV, and gates by audit.view", async ({
  browser,
}) => {
  // 1. Failed sign-in logs auth_sign_in_failed without the attempted password.
  const wrongPw = `wrong-secret-${randomUUID().slice(0, 8)}`;
  const failPage = await (
    await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "203.0.113.55" } })
  ).newPage();
  await failPage.goto("/login");
  await failPage.getByLabel("Email").fill("admin@example.com");
  await failPage.getByLabel("Password").fill(wrongPw);
  await failPage.getByRole("button", { name: "Sign in" }).click();
  await expect(failPage.locator('p[role="alert"]')).toContainText("Email or password is incorrect");
  await failPage.context().close();

  const [failedEntry] = await db
    .select()
    .from(auditLog)
    .where(eq(auditLog.action, "auth_sign_in_failed"))
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  expect(failedEntry).toBeTruthy();
  expect(JSON.stringify(failedEntry.data)).not.toContain(wrongPw);

  // 2. Successful admin sign-in logs auth_sign_in.
  const admin = await signIn(browser, "admin@example.com");
  const recruiter = await signIn(browser, "recruiter@example.com");

  // Create a synthetic teammate to exercise role change, deactivation, reactivation, and password reset issuance.
  const targetEmail = `teammate.${randomUUID().slice(0, 8)}@example.com`;
  const [targetUser] = await db
    .insert(users)
    .values({
      email: targetEmail,
      name: "Audit Teammate",
      passwordHash: await hashPassword(SYNTHETIC_PASSWORD),
      roleId: await roleIdFor(db, "interviewer"),
      active: true,
    })
    .returning({ id: users.id });
  cleanupUserIds.push(targetUser.id);
  await db.insert(userOnboarding).values({ userId: targetUser.id, tourSeenAt: new Date() });

  // Head of Talent holds audit.view without settings.manage.
  const hotEmail = `hot.${randomUUID().slice(0, 8)}@example.com`;
  const [hotUser] = await db
    .insert(users)
    .values({
      email: hotEmail,
      name: "Synthetic Head of Talent",
      passwordHash: await hashPassword(SYNTHETIC_PASSWORD),
      roleId: await roleIdFor(db, "head_of_talent"),
      active: true,
    })
    .returning({ id: users.id });
  cleanupUserIds.push(hotUser.id);
  await db.insert(userOnboarding).values({ userId: hotUser.id, tourSeenAt: new Date() });
  const headOfTalent = await signIn(browser, hotEmail, SYNTHETIC_PASSWORD);

  try {
    // 3. Invite creation, role change, password reset issuance, and deactivation on /settings/users.
    const inviteEmail = `invited.${randomUUID().slice(0, 8)}@example.com`;
    await admin.goto("/settings/users");
    await admin.getByLabel("Email").fill(inviteEmail);
    await admin.getByRole("button", { name: "Send or create invite" }).click();
    await expect(admin.locator("main")).toContainText(inviteEmail);

    const row = admin.getByRole("row", { name: new RegExp(targetEmail) });
    await row.locator('select[name="role"]').selectOption("recruiter");
    await row.getByRole("button", { name: "Save", exact: true }).click();
    await expect(row).toContainText("Role saved.");

    await row.getByRole("button", { name: "Send or create reset link" }).click();
    await expect(row).toContainText("Reset link for");

    await row.getByRole("checkbox", { name: "Confirm", exact: true }).check();
    await row.getByRole("button", { name: "Deactivate" }).click();
    await expect(row).toContainText("User deactivated.");

    // 4. Settings change records key + before/after.
    await admin.goto("/settings/email");
    await admin.getByRole("textbox", { name: "Company name" }).fill(`Audit Co ${randomUUID().slice(0, 4)}`);
    await admin.getByRole("button", { name: "Save" }).click();
    await expect(admin.locator("main")).toContainText("Company name saved.");

    // 5. Confidential job creation logs job_confidentiality_changed.
    await admin.goto("/jobs/new");
    const jobTitle = `Confidential Audit Role ${randomUUID().slice(0, 6)}`;
    await admin.getByLabel("Title").fill(jobTitle);
    await admin.locator('input[name="confidential"]').check();
    await admin.getByRole("button", { name: "Create job" }).click();
    await expect(admin).toHaveURL(/\/jobs\/[0-9a-f-]+$/);
    const createdJobId = admin.url().split("/jobs/")[1];
    if (createdJobId) cleanupJobIds.push(createdJobId);

    // 6. Access control: Recruiter (no audit.view) gets 403 on /settings/audit (#105) and 404 on /api/audit/export.
    expect((await recruiter.request.get("/settings/audit")).status()).toBe(403);
    expect((await recruiter.request.get("/api/audit/export")).status()).toBe(404);

    // Head of Talent (has audit.view) can view /settings/audit and download CSV, without retention edit controls.
    await headOfTalent.goto("/settings/audit");
    await expect(headOfTalent.getByRole("heading", { name: "Audit log", level: 1 })).toBeVisible();
    await expect(headOfTalent.getByRole("heading", { name: "Audit log retention" })).toHaveCount(0);

    // 7. Filtering by action and exporting CSV on /settings/audit.
    const today = new Date().toISOString().slice(0, 10);
    await admin.goto(`/settings/audit?action=user_role_changed&from=${today}&to=${today}`);
    await expect(admin.locator("table")).toContainText("Changed a user's role");
    await expect(admin.locator("table")).toContainText(targetEmail);

    const csvRes = await admin.request.get(
      `/api/audit/export?action=user_role_changed&from=${today}&to=${today}`,
    );
    expect(csvRes.status()).toBe(200);
    expect(csvRes.headers()["content-type"]).toContain("text/csv");
    const csvBody = await csvRes.text();
    expect(csvBody).toContain("user_role_changed");
    expect(csvBody).toContain(targetEmail);

    // Verify all expected event actions were persisted in Postgres.
    const [adminRow] = await db
      .select({ id: users.id, roleKey: roles.key })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(eq(users.email, "admin@example.com"));
    const adminEvents = await db
      .select({ action: auditLog.action, data: auditLog.data })
      .from(auditLog)
      .where(eq(auditLog.actorId, adminRow.id))
      .orderBy(desc(auditLog.createdAt))
      .limit(30);
    const actions = adminEvents.map((e) => e.action);
    expect(actions).toContain("auth_sign_in");
    expect(actions).toContain("user_invited");
    expect(actions).toContain("user_role_changed");
    expect(actions).toContain("password_reset_issued");
    expect(actions).toContain("user_deactivated");
    expect(actions).toContain("settings_changed");
    expect(actions).toContain("job_confidentiality_changed");

    // 8. Audit retention setting purges expired entries while keeping recent entries.
    const [oldEntry] = await db
      .insert(auditLog)
      .values({
        action: "settings_changed",
        actorId: adminRow.id,
        data: { key: "legacy_check", before: null, after: { ok: true } },
        createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
      })
      .returning({ id: auditLog.id });

    await admin.goto("/settings/audit");
    await admin.getByLabel("Delete audit entries older than (months)").fill("6");
    await admin.getByRole("button", { name: "Save audit retention" }).click();
    await expect(admin.locator("main")).toContainText("Audit retention saved.");

    await admin.goto("/settings/audit");
    await admin.getByLabel("Confirm permanent deletion of expired audit entries").check();
    await admin.getByRole("button", { name: "Purge expired audit entries" }).click();
    // "Deleted" alone matches other audit-table labels (e.g. "Deleted a candidate").
    await expect(admin.getByRole("status")).toContainText(/Deleted \d+ expired/);

    const remainingOld = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.id, oldEntry.id)));
    expect(remainingOld).toHaveLength(0);
  } finally {
    await db.delete(settings).where(eq(settings.key, "company"));
    await admin.context().close();
    await recruiter.context().close();
    await headOfTalent.context().close();
  }
});
