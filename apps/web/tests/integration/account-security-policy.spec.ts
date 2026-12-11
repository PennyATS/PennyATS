// Workspace account-security policy (#234): password rules, session timeouts, required two-factor.
// Policy changes are written to the `settings` table directly and removed after every test, so no
// other spec ever runs under a changed policy. Time is moved by editing session and policy rows,
// not by waiting.
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { auditLog, hashPassword, invites, mfaChallenges, passwordResets, roleIdFor, sessions, settings, userOnboarding, users } from "@pennyats/db";
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { ACCOUNT_SECURITY_KEY, DEFAULT_POLICY, type AccountSecurityPolicy } from "../../src/lib/account-security";
import { hashToken, newToken } from "../../src/lib/auth";
import { generateTotpCode, TOTP_PERIOD_SECONDS } from "../../src/lib/mfa";
import { db, makeKey, scopesForRole } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const PASSWORD = "synthetic-policy-pass-1234";
const createdUserIds: string[] = [];
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function setPolicy(overrides: Partial<AccountSecurityPolicy>) {
  const value = { ...DEFAULT_POLICY, ...overrides };
  await db.insert(settings).values({ key: ACCOUNT_SECURITY_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

test.afterEach(async () => {
  await db.delete(settings).where(eq(settings.key, ACCOUNT_SECURITY_KEY));
});

test.afterAll(async () => {
  if (createdUserIds.length > 0) await db.delete(users).where(inArray(users.id, createdUserIds));
});

async function createUser(label: string, roleKey = "recruiter") {
  const email = `${label}.${randomUUID().slice(0, 8)}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, name: `Synthetic ${label}`, passwordHash: await hashPassword(PASSWORD), roleId: await roleIdFor(db, roleKey), active: true })
    .returning({ id: users.id, email: users.email });
  createdUserIds.push(user.id);
  await db.insert(userOnboarding).values({ userId: user.id, tourSeenAt: new Date() });
  return user;
}

async function signIn(browser: Browser, email: string, password = PASSWORD): Promise<Page> {
  const page = await (await newClientContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  return page;
}

async function policyRow() {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, ACCOUNT_SECURITY_KEY));
  return row?.value as AccountSecurityPolicy | undefined;
}

// --- who can change the policy ---------------------------------------------------------------

test("an admin saves the policy and it is audited; a recruiter is refused", async ({ browser }) => {
  const recruiter = await signIn(browser, "recruiter@example.com", "pennyats-demo");
  const admin = await signIn(browser, "admin@example.com", "pennyats-demo");
  try {
    await recruiter.goto("/settings/security-policy");
    await expect(recruiter.getByRole("heading", { name: /You don.t have access/ })).toBeVisible();
    expect(await policyRow()).toBeUndefined();

    await admin.goto("/settings/security-policy");
    await expect(admin.getByRole("heading", { name: "Security policy" })).toBeVisible();
    await admin.getByLabel("Minimum length").fill("12");
    await admin.getByLabel("Sign out after being idle (minutes)").fill("45");
    await admin.getByRole("button", { name: "Save security policy" }).click();
    await expect(admin.getByRole("status")).toContainText("Saved");

    const saved = await policyRow();
    expect(saved?.passwordMinLength).toBe(12);
    expect(saved?.sessionIdleMinutes).toBe(45);
    expect(saved?.sessionAbsoluteHours).toBe(24 * 30);

    const [entry] = await db.select({ data: auditLog.data }).from(auditLog).where(eq(auditLog.action, "settings_changed")).orderBy(desc(auditLog.createdAt)).limit(1);
    expect((entry.data as { key: string }).key).toBe(ACCOUNT_SECURITY_KEY);

    // An out-of-range value is refused with a plain message and nothing changes.
    await admin.getByLabel("Minimum length").evaluate((el) => (el as HTMLInputElement).form!.setAttribute("novalidate", ""));
    await admin.getByLabel("Minimum length").fill("3");
    await admin.getByRole("button", { name: "Save security policy" }).click();
    await expect(admin.locator('p[role="alert"]')).toContainText("Minimum password length must be a whole number from 8 to 64");
    expect((await policyRow())?.passwordMinLength).toBe(12);
  } finally {
    await recruiter.context().close();
    await admin.context().close();
  }
});

// --- password policy -------------------------------------------------------------------------

test("weak passwords are refused when changing a password, resetting one, and accepting an invite", async ({ browser }) => {
  await setPolicy({ passwordMinLength: 14 });
  const user = await createUser("weakpw");
  const page = await signIn(browser, user.email);
  const anon = await (await newClientContext(browser)).newPage();
  try {
    // Personal change (#101).
    await page.goto("/settings/security");
    const change = async (next: string) => {
      await page.getByLabel("Current password").fill(PASSWORD);
      await page.getByLabel(/^New password/).fill(next);
      await page.getByLabel("Confirm new password").fill(next);
      await page.getByRole("button", { name: "Change password" }).click();
    };
    await change("short-one");
    await expect(page.locator('p[role="alert"]')).toContainText("at least 14 characters");
    await change("Password123!!!!!");
    await expect(page.locator('p[role="alert"]')).toContainText("too easy to guess");
    const strong = "blue lantern over cactus";
    await change(strong);
    await expect(page.getByRole("status")).toContainText("Password changed");

    // Reset link.
    const token = newToken();
    await db.insert(passwordResets).values({ tokenHash: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + HOUR) });
    await anon.goto(`/reset/${token}`);
    await expect(anon.getByLabel(/Password \(/)).toBeVisible();
    await expect(anon.getByText("Password (14+ characters)")).toBeVisible();
    await anon.getByLabel(/Password \(/).fill("qwertyuiop1234");
    await anon.getByLabel("Confirm password").fill("qwertyuiop1234");
    await anon.getByRole("button", { name: "Reset password" }).click();
    await expect(anon.locator('p[role="alert"]')).toContainText("too easy to guess");

    // Invite.
    const inviteToken = newToken();
    const inviteEmail = `invitee.${randomUUID().slice(0, 8)}@example.com`;
    await db.insert(invites).values({
      tokenHash: hashToken(inviteToken),
      email: inviteEmail,
      roleId: await roleIdFor(db, "recruiter"),
      expiresAt: new Date(Date.now() + HOUR),
    });
    await anon.goto(`/invite/${inviteToken}`);
    await anon.getByLabel("Your name").fill("Ivy Invitee");
    const emailName = inviteEmail.split("@")[0];
    await anon.getByLabel(/Password \(/).fill(emailName.padEnd(14, "1"));
    await anon.getByLabel("Confirm password").fill(emailName.padEnd(14, "1"));
    await anon.getByRole("button", { name: "Create account" }).click();
    await expect(anon.locator('p[role="alert"]')).toBeVisible();
    const created = await db.select({ id: users.id }).from(users).where(eq(users.email, inviteEmail));
    expect(created).toHaveLength(0);
  } finally {
    await page.context().close();
    await anon.context().close();
  }
});

// --- session timeouts ------------------------------------------------------------------------

test("an idle session ends on the next request, on pages and route handlers, and ends its MFA challenge", async ({ browser }) => {
  await setPolicy({ sessionIdleMinutes: 30 });
  const user = await createUser("idle", "admin");
  const page = await signIn(browser, user.email);
  try {
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/jobs/);
    expect((await page.request.get("/api/reports/jobs")).status()).not.toBe(404);

    await db.insert(mfaChallenges).values({ id: hashToken(newToken()), userId: user.id, expiresAt: new Date(Date.now() + 5 * MINUTE) });
    await db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 31 * MINUTE) }).where(eq(sessions.userId, user.id));

    expect((await page.request.get("/api/reports/jobs")).status()).toBe(404);
    expect(await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
    expect(await db.select({ id: mfaChallenges.id }).from(mfaChallenges).where(eq(mfaChallenges.userId, user.id))).toHaveLength(0);
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/login/);
  } finally {
    await page.context().close();
  }
});

test("activity keeps a session inside the idle limit", async ({ browser }) => {
  await setPolicy({ sessionIdleMinutes: 30 });
  const user = await createUser("active", "admin");
  const page = await signIn(browser, user.email);
  try {
    await db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 20 * MINUTE) }).where(eq(sessions.userId, user.id));
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/jobs/);
    const [row] = await db.select({ lastSeenAt: sessions.lastSeenAt }).from(sessions).where(eq(sessions.userId, user.id));
    expect(Date.now() - row.lastSeenAt.getTime()).toBeLessThan(MINUTE);
  } finally {
    await page.context().close();
  }
});

test("the absolute lifetime ends a session however active it is, and shortening it applies to open sessions", async ({ browser }) => {
  const user = await createUser("absolute", "admin");
  const page = await signIn(browser, user.email);
  try {
    // A 30-day session started 10 hours ago is fine until the lifetime is cut to 8 hours.
    await db.update(sessions).set({ createdAt: new Date(Date.now() - 10 * HOUR) }).where(eq(sessions.userId, user.id));
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/jobs/);
    await setPolicy({ sessionAbsoluteHours: 8 });
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/login/);
    expect(await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
  } finally {
    await page.context().close();
  }
});

test("new sessions get the configured lifetime", async ({ browser }) => {
  await setPolicy({ sessionAbsoluteHours: 2 });
  const user = await createUser("lifetime");
  const page = await signIn(browser, user.email);
  try {
    const [row] = await db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.userId, user.id));
    const ms = row.expiresAt.getTime() - Date.now();
    expect(ms).toBeGreaterThan(2 * HOUR - 2 * MINUTE);
    expect(ms).toBeLessThanOrEqual(2 * HOUR);
  } finally {
    await page.context().close();
  }
});

// --- required two-factor sign-in -------------------------------------------------------------

async function ensureFreshTotpWindow() {
  const remainingMs = TOTP_PERIOD_SECONDS * 1000 - (Date.now() % (TOTP_PERIOD_SECONDS * 1000));
  if (remainingMs < 5_000) await new Promise((resolve) => setTimeout(resolve, remainingMs + 250));
}

test("required two-factor: reminder in the grace period, redirect after it, enrollment ends it, API keys unaffected", async ({ browser }) => {
  const user = await createUser("enforce");
  const key = await makeKey(user.id, scopesForRole("recruiter"));
  await setPolicy({ mfaMode: "all", mfaGraceDays: 7, mfaEnforcedAt: new Date().toISOString() });

  // Signing in sends the person straight to enrollment, with a reason.
  const page = await signIn(browser, user.email);
  try {
    await expect(page).toHaveURL(/\/settings\/security/);
    await expect(page.getByRole("alert").filter({ hasText: "Your workspace requires two-factor sign-in" })).toBeVisible();

    // During the grace period everything else still works, with a reminder.
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/jobs/);
    await expect(page.getByRole("note")).toContainText("Your workspace requires two-factor sign-in");

    // After the grace period, everything but enrollment redirects there.
    await setPolicy({ mfaMode: "all", mfaGraceDays: 7, mfaEnforcedAt: new Date(Date.now() - 8 * DAY).toISOString() });
    for (const path of ["/jobs", "/candidates", "/settings/sessions", "/settings/profile"]) {
      const res = await page.request.get(path, { maxRedirects: 0 });
      expect([302, 303, 307, 308], path).toContain(res.status());
      expect(res.headers()["location"] ?? "", path).toContain("/settings/security");
    }
    expect((await page.request.get("/api/reports/jobs")).status()).toBe(404);
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/settings\/security\?mfa=required/);
    await expect(page.getByText(/grace period is over/)).toBeVisible();

    // API keys act as the user and are not subject to the requirement.
    const api = await page.request.get("/api/v1/jobs", { headers: { Authorization: `Bearer ${key.key}` } });
    expect(api.status()).toBe(200);

    // Enrollment itself is reachable, and finishing it lifts the redirect.
    await page.getByRole("button", { name: "Start two-factor setup" }).click();
    const rawSecret = ((await page.getByTestId("totp-setup-key").textContent()) ?? "").replace(/\s+/g, "");
    await ensureFreshTotpWindow();
    await page.getByLabel("Authenticator code (6 digits)").fill(generateTotpCode(rawSecret, Date.now()));
    await page.getByRole("button", { name: "Activate two-factor sign-in" }).click();
    await expect(page.getByRole("status")).toContainText("Two-factor sign-in is active");
    await page.goto("/jobs");
    await expect(page).toHaveURL(/\/jobs/);
    await expect(page.getByRole("note")).toHaveCount(0);
  } finally {
    await page.context().close();
  }
});

test("a role-based requirement only covers those roles, and an admin sees who has not enrolled", async ({ browser }) => {
  const covered = await createUser("covered", "recruiter");
  const exempt = await createUser("exempt", "hiring_manager");
  await setPolicy({ mfaMode: "roles", mfaRoleKeys: ["recruiter"], mfaGraceDays: 0, mfaEnforcedAt: new Date(Date.now() - DAY).toISOString() });

  const coveredPage = await signIn(browser, covered.email);
  const exemptPage = await signIn(browser, exempt.email);
  const admin = await signIn(browser, "admin@example.com", "pennyats-demo");
  try {
    await coveredPage.goto("/jobs");
    await expect(coveredPage).toHaveURL(/\/settings\/security\?mfa=required/);
    await exemptPage.goto("/jobs");
    await expect(exemptPage).toHaveURL(/\/jobs/);

    await admin.goto("/settings/security-policy");
    await expect(admin.getByRole("heading", { name: "Who has set it up" })).toBeVisible();
    await expect(admin.getByRole("cell", { name: covered.email })).toBeVisible();
    await expect(admin.getByRole("cell", { name: exempt.email })).toHaveCount(0);
  } finally {
    await coveredPage.context().close();
    await exemptPage.context().close();
    await admin.context().close();
  }
});

test("an admin cannot require two-factor before enrolling themselves, and nothing is saved", async ({ browser }) => {
  const admin = await signIn(browser, "admin@example.com", "pennyats-demo");
  try {
    await admin.goto("/settings/security-policy");
    await admin.getByLabel("Required for everyone").check();
    await admin.getByRole("button", { name: "Save security policy" }).click();
    await expect(admin.locator('p[role="alert"]')).toContainText("Set up two-factor sign-in on your own account first");
    expect(await policyRow()).toBeUndefined();
  } finally {
    await admin.context().close();
  }
});
