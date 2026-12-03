import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  auditLog,
  hashPassword,
  mfaChallenges,
  passwordResets,
  postgres,
  roleIdFor,
  sessions,
  userMfa,
  userOnboarding,
  userRecoveryCodes,
  users,
} from "@pennyats/db";
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { hashToken, newToken } from "../../src/lib/auth";
import { generateTotpCode, TOTP_PERIOD_SECONDS } from "../../src/lib/mfa";
import { db } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const INITIAL_PASSWORD = "synthetic-mfa-pass-1234";
const RESET_PASSWORD = "synthetic-reset-pass-5678";
const createdUserIds: string[] = [];

async function createSyntheticUser(label: string) {
  const email = `${label}.${randomUUID().slice(0, 8)}@example.com`;
  const passwordHash = await hashPassword(INITIAL_PASSWORD);
  const roleId = await roleIdFor(db, "recruiter");
  const [user] = await db
    .insert(users)
    .values({
      email,
      name: `Synthetic ${label}`,
      passwordHash,
      roleId,
      active: true,
    })
    .returning({ id: users.id, email: users.email });
  createdUserIds.push(user.id);
  await db.insert(userOnboarding).values({ userId: user.id, tourSeenAt: new Date() });
  return user;
}

/** Avoid crossing a 30s TOTP boundary mid-assertion so S-1, S, and S+1 are deterministic. */
async function ensureFreshTotpWindow() {
  const remainingMs = TOTP_PERIOD_SECONDS * 1000 - (Date.now() % (TOTP_PERIOD_SECONDS * 1000));
  if (remainingMs < 5_000) {
    await new Promise((resolve) => setTimeout(resolve, remainingMs + 250));
  }
}

async function submitPasswordLogin(
  browser: Browser,
  email: string,
  password = INITIAL_PASSWORD,
  forwardedIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`,
): Promise<Page> {
  const page = await (
    await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": forwardedIp } })
  ).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  return page;
}

/**
 * Submit one wrong MFA code. Clear the field first (ActionForm reset is not reliable
 * enough under Playwright), then optionally poll mfa_challenges.attempts so a skipped
 * submit cannot look green from a stale Invalid alert.
 */
async function submitWrongMfaCode(
  page: Page,
  opts?: { userId?: string; expectedAttempts?: number; code?: string },
) {
  const code = opts?.code ?? "000000";
  const field = page.getByLabel("Authentication or recovery code");
  const verify = page.getByRole("button", { name: "Verify and sign in" });
  await expect(verify).toBeEnabled();
  await field.fill("");
  await field.fill(code);
  await expect(field).toHaveValue(code);
  await verify.click();
  if (opts?.userId != null && opts.expectedAttempts != null) {
    await expect
      .poll(async () => {
        const [row] = await db
          .select({ attempts: mfaChallenges.attempts })
          .from(mfaChallenges)
          .where(eq(mfaChallenges.userId, opts.userId!));
        return row?.attempts ?? -1;
      })
      .toBe(opts.expectedAttempts);
  }
  // Non-terminal attempts keep the challenge form; lockout redirects to password sign-in.
  if (opts?.expectedAttempts != null) {
    await expect(verify).toBeEnabled();
  }
}

test.afterAll(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
});

test("enrollment confirms TOTP before activation, restricts pre-MFA access, blocks replay, and preserves normal sign-in and session revocation", async ({
  browser,
}) => {
  const unenrolled = await createSyntheticUser("unenrolled");
  const enrolled = await createSyntheticUser("enrolled");

  // Unenrolled users still sign in straight to "/" without an MFA challenge.
  const normalPage = await submitPasswordLogin(browser, unenrolled.email);
  const setupPage = await submitPasswordLogin(browser, enrolled.email);
  let unconfirmedCheckPage: Page | null = null;
  let challengePage: Page | null = null;
  let replayPage: Page | null = null;

  try {
    await expect(normalPage).not.toHaveURL(/\/login/);
    await expect(setupPage).not.toHaveURL(/\/login/);

    await setupPage.goto("/settings/security");
    await expect(setupPage.getByRole("heading", { name: "Account security" })).toBeVisible();
    await setupPage.getByRole("button", { name: "Start two-factor setup" }).click();

    await expect(setupPage.getByAltText("Authenticator app setup QR code")).toHaveAttribute(
      "src",
      /^data:image\/svg\+xml;base64,/,
    );
    const formattedSecret = (await setupPage.getByTestId("totp-setup-key").textContent()) ?? "";
    const rawSecret = formattedSecret.replace(/\s+/g, "");
    expect(rawSecret.length).toBeGreaterThanOrEqual(16);

    // Raw DB secret is encrypted with versioned AES-256-GCM and not yet verified.
    const [pendingRow] = await db.select().from(userMfa).where(eq(userMfa.userId, enrolled.id));
    expect(pendingRow.verifiedAt).toBeNull();
    expect(pendingRow.secretEncrypted).toMatch(/^pam1\.auth1\./);
    expect(pendingRow.secretEncrypted).not.toContain(rawSecret);

    // Unconfirmed enrollment does NOT activate MFA on sign-in yet.
    unconfirmedCheckPage = await submitPasswordLogin(browser, enrolled.email);
    await expect(unconfirmedCheckPage).not.toHaveURL(/\/login/);

    // Wrong 6-digit code fails and keeps MFA inactive.
    await setupPage.getByLabel("Authenticator code (6 digits)").fill("000000");
    await setupPage.getByRole("button", { name: "Activate two-factor sign-in" }).click();
    await expect(setupPage.locator('p[role="alert"]')).toContainText("Invalid 6-digit authenticator code");
    const [stillPending] = await db.select().from(userMfa).where(eq(userMfa.userId, enrolled.id));
    expect(stillPending.verifiedAt).toBeNull();

    // Confirm with valid step S-1 so step S remains unused in the same 30s window.
    await ensureFreshTotpWindow();
    const now = Date.now();
    const enrollCode = generateTotpCode(rawSecret, now - TOTP_PERIOD_SECONDS * 1000);
    const loginCode = generateTotpCode(rawSecret, now);

    await setupPage.getByLabel("Authenticator code (6 digits)").fill(enrollCode);
    await setupPage.getByRole("button", { name: "Activate two-factor sign-in" }).click();
    await expect(setupPage.getByRole("status")).toContainText("Two-factor sign-in is active");

    const shownCodes = await setupPage.getByTestId("recovery-code-item").allTextContents();
    expect(shownCodes).toHaveLength(10);

    // Recovery codes are stored only as SHA-256 hashes, and audit payload omits secrets and codes.
    const storedCodes = await db
      .select()
      .from(userRecoveryCodes)
      .where(eq(userRecoveryCodes.userId, enrolled.id));
    expect(storedCodes).toHaveLength(10);
    for (const row of storedCodes) {
      expect(row.codeHash).toMatch(/^[a-f0-9]{64}$/);
      expect(shownCodes.some((plain) => row.codeHash.includes(plain.replace("-", "")))).toBe(false);
    }

    // Reloading hides both the setup key/QR and the one-time recovery codes permanently.
    await setupPage.goto("/settings/security");
    await expect(setupPage.getByTestId("totp-setup-key")).toHaveCount(0);
    await expect(setupPage.getByTestId("recovery-codes")).toHaveCount(0);
    await expect(setupPage.getByTestId("recovery-codes-remaining")).toContainText("10");

    // Password sign-in now issues a restricted pre-MFA challenge cookie, not a full session.
    challengePage = await submitPasswordLogin(browser, enrolled.email);
    await expect(challengePage).toHaveURL(/\/login\/mfa/);
    const preCookies = await challengePage.context().cookies();
    expect(preCookies.some((c) => c.name === "pennyats_session")).toBe(false);
    const challengeCookie = preCookies.find((c) => c.name === "pennyats_challenge");
    expect(challengeCookie?.httpOnly).toBe(true);
    expect(challengeCookie?.sameSite).toBe("Lax");

    // Protected pages and API routes reject access before MFA verification completes.
    for (const protectedPath of ["/jobs", "/candidates", "/settings/security", "/settings/sessions"]) {
      const res = await challengePage.request.get(protectedPath, { maxRedirects: 0 });
      expect([302, 303, 307, 308], protectedPath).toContain(res.status());
      expect(res.headers()["location"] ?? "").toContain("/login");
    }
    expect((await challengePage.request.get("/api/reports/jobs")).status()).toBe(404);

    // Incorrect code on challenge page does not create a session.
    await challengePage.getByLabel("Authentication or recovery code").fill("000000");
    await challengePage.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(challengePage.locator('p[role="alert"]')).toContainText("Invalid authentication code");
    expect((await challengePage.context().cookies()).some((c) => c.name === "pennyats_session")).toBe(false);

    // Valid TOTP code completes sign-in and grants normal session access.
    await challengePage.getByLabel("Authentication or recovery code").fill(loginCode);
    await challengePage.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(challengePage).not.toHaveURL(/\/login/);
    expect((await challengePage.request.get("/jobs", { maxRedirects: 0 })).status()).toBe(200);

    // Replaying the exact same accepted TOTP code on another login challenge is rejected.
    replayPage = await submitPasswordLogin(browser, enrolled.email);
    await expect(replayPage).toHaveURL(/\/login\/mfa/);
    await replayPage.getByLabel("Authentication or recovery code").fill(loginCode);
    await replayPage.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(replayPage.locator('p[role="alert"]')).toContainText("already used");
    expect((await replayPage.context().cookies()).some((c) => c.name === "pennyats_session")).toBe(false);

    // Compatibility with personal session revocation from PR #184.
    await challengePage.goto("/settings/sessions");
    await challengePage.getByRole("button", { name: "Sign out all other sessions" }).click();
    await expect(challengePage.getByRole("status")).toContainText("Signed out");
    await setupPage.goto("/settings/security");
    await expect(setupPage).toHaveURL(/\/login/);
  } finally {
    await normalPage.context().close();
    await setupPage.context().close();
    await unconfirmedCheckPage?.context().close();
    await challengePage?.context().close();
    await replayPage?.context().close();
  }
});

test("recovery codes work once, password reset enforces MFA, and disabling or regenerating requires recent reauthentication plus current factor", async ({
  browser,
}) => {
  const account = await createSyntheticUser("recovery");
  const ownerPage = await submitPasswordLogin(browser, account.email);
  let recoveryLoginPage: Page | null = null;
  let reusePage: Page | null = null;
  let resetPage: Page | null = null;
  let postDisablePage: Page | null = null;

  try {
    await ownerPage.goto("/settings/security");
    await ownerPage.getByRole("button", { name: "Start two-factor setup" }).click();
    const rawSecret = ((await ownerPage.getByTestId("totp-setup-key").textContent()) ?? "").replace(
      /\s+/g,
      "",
    );

    await ensureFreshTotpWindow();
    const enrollCode = generateTotpCode(rawSecret, Date.now() - TOTP_PERIOD_SECONDS * 1000);
    await ownerPage.getByLabel("Authenticator code (6 digits)").fill(enrollCode);
    await ownerPage.getByRole("button", { name: "Activate two-factor sign-in" }).click();
    await expect(ownerPage.getByRole("status")).toContainText("Two-factor sign-in is active");
    await expect(ownerPage.getByTestId("recovery-code-item")).toHaveCount(10);
    const codes = await ownerPage.getByTestId("recovery-code-item").allTextContents();
    expect(codes).toHaveLength(10);

    // Sign in with recovery code #0.
    recoveryLoginPage = await submitPasswordLogin(browser, account.email);
    await expect(recoveryLoginPage).toHaveURL(/\/login\/mfa/);
    await recoveryLoginPage.getByLabel("Authentication or recovery code").fill(codes[0]);
    await recoveryLoginPage.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(recoveryLoginPage).not.toHaveURL(/\/login/);
    await recoveryLoginPage.goto("/settings/security");
    await expect(recoveryLoginPage.getByTestId("recovery-codes-remaining")).toContainText("9");

    // Reusing consumed recovery code #0 fails.
    reusePage = await submitPasswordLogin(browser, account.email);
    await expect(reusePage).toHaveURL(/\/login\/mfa/);
    await reusePage.getByLabel("Authentication or recovery code").fill(codes[0]);
    await reusePage.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(reusePage.locator('p[role="alert"]')).toContainText("Invalid authentication code");

    // Password reset revokes existing sessions AND still enforces MFA before creating a new session.
    const resetToken = newToken();
    await db.insert(passwordResets).values({
      tokenHash: hashToken(resetToken),
      userId: account.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    resetPage = await (await newClientContext(browser)).newPage();
    await resetPage.goto(`/reset/${resetToken}`);
    await resetPage.getByLabel(/Password \(/).fill(RESET_PASSWORD);
    await resetPage.getByLabel("Confirm password").fill(RESET_PASSWORD);
    await resetPage.getByRole("button", { name: "Reset password" }).click();
    await expect(resetPage).toHaveURL(/\/login\/mfa/);
    expect((await resetPage.context().cookies()).some((c) => c.name === "pennyats_session")).toBe(false);

    // Earlier session was revoked by password reset.
    await recoveryLoginPage.goto("/settings/sessions");
    await expect(recoveryLoginPage).toHaveURL(/\/login/);

    // Complete MFA after password reset using recovery code #1.
    await resetPage.getByLabel("Authentication or recovery code").fill(codes[1]);
    await resetPage.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(resetPage).not.toHaveURL(/\/login/);

    // Age session's reauthenticatedAt beyond the 10-minute window to test reauthentication enforcement.
    await db
      .update(sessions)
      .set({ reauthenticatedAt: new Date(Date.now() - 20 * 60 * 1000) })
      .where(eq(sessions.userId, account.id));

    await resetPage.goto("/settings/security");
    await expect(resetPage.getByRole("heading", { name: "Confirm your password" })).toBeVisible();

    // Without recent reauthentication, both regenerate and disable are rejected and do not consume codes[2].
    await resetPage.locator("#regen-factor-code").fill(codes[2]);
    await resetPage.getByRole("button", { name: "Regenerate recovery codes" }).click();
    await expect(resetPage.locator('p[role="alert"]')).toContainText("Confirm your current password");

    await resetPage.locator("#disable-factor-code").fill(codes[2]);
    await resetPage.getByRole("button", { name: "Turn off two-factor sign-in" }).click();
    await expect(resetPage.locator('p[role="alert"]')).toContainText("Confirm your current password");

    // Wrong password fails reauthentication; valid password refreshes reauthenticatedAt.
    await resetPage.locator("#reauth-password").fill("wrong-password-1234");
    await resetPage.getByRole("button", { name: "Confirm password" }).click();
    await expect(resetPage.locator('p[role="alert"]')).toContainText("Current password is incorrect");

    await resetPage.locator("#reauth-password").fill(RESET_PASSWORD);
    await resetPage.getByRole("button", { name: "Confirm password" }).click();
    await expect(resetPage.getByRole("status")).toContainText("Password confirmed");

    // Regenerate recovery codes using codes[2] (still unconsumed because earlier attempts failed reauth).
    await resetPage.locator("#regen-factor-code").fill(codes[2]);
    await resetPage.getByRole("button", { name: "Regenerate recovery codes" }).click();
    await expect(resetPage.getByRole("status")).toContainText("Generated new recovery codes");
    const regeneratedCodes = await resetPage.getByTestId("recovery-code-item").allTextContents();
    expect(regeneratedCodes).toHaveLength(10);
    expect(regeneratedCodes).not.toEqual(codes);

    // Old unused code codes[3] is now invalid; wrong code cannot disable MFA; new code disables MFA.
    await resetPage.locator("#disable-factor-code").fill(codes[3]);
    await resetPage.getByRole("button", { name: "Turn off two-factor sign-in" }).click();
    await expect(resetPage.locator('p[role="alert"]')).toContainText("Enter a valid 6-digit authenticator code");

    await resetPage.locator("#disable-factor-code").fill(regeneratedCodes[0]);
    await resetPage.getByRole("button", { name: "Turn off two-factor sign-in" }).click();
    await expect(resetPage.getByRole("status")).toContainText("Two-factor sign-in turned off");

    // Audit trail records enrollment, recovery-code use, regeneration, and disablement without secrets/codes.
    const events = await db
      .select({ action: auditLog.action, data: auditLog.data })
      .from(auditLog)
      .where(eq(auditLog.actorId, account.id))
      .orderBy(desc(auditLog.createdAt));
    const actions = events.map((e) => e.action);
    expect(actions).toContain("mfa_enrolled");
    expect(actions).toContain("mfa_recovery_code_used");
    expect(actions).toContain("mfa_recovery_codes_regenerated");
    expect(actions).toContain("mfa_disabled");
    const serializedAudit = JSON.stringify(events);
    expect(serializedAudit).not.toContain(rawSecret);
    expect(serializedAudit).not.toContain("otpauth://");
    for (const c of [...codes, ...regeneratedCodes]) {
      expect(serializedAudit).not.toContain(c);
      expect(serializedAudit).not.toContain(c.replace("-", ""));
    }

    // Subsequent sign-in goes straight to "/" again now that MFA is disabled.
    postDisablePage = await submitPasswordLogin(browser, account.email, RESET_PASSWORD);
    await expect(postDisablePage).not.toHaveURL(/\/login/);
  } finally {
    await ownerPage.context().close();
    await recoveryLoginPage?.context().close();
    await reusePage?.context().close();
    await resetPage?.context().close();
    await postDisablePage?.context().close();
  }
});

test("MFA challenge enforces attempt and rate limits and row-level security isolates MFA tables per user", async ({
  browser,
}) => {
  const target = await createSyntheticUser("lockout");
  const other = await createSyntheticUser("other");
  const enrollPage = await submitPasswordLogin(browser, target.email);
  let bruteForcePage: Page | null = null;
  let rateLimitPage: Page | null = null;

  try {
    await enrollPage.goto("/settings/security");
    await enrollPage.getByRole("button", { name: "Start two-factor setup" }).click();
    const rawSecret = ((await enrollPage.getByTestId("totp-setup-key").textContent()) ?? "").replace(
      /\s+/g,
      "",
    );
    await ensureFreshTotpWindow();
    const code = generateTotpCode(rawSecret, Date.now() - TOTP_PERIOD_SECONDS * 1000);
    await enrollPage.getByLabel("Authenticator code (6 digits)").fill(code);
    await enrollPage.getByRole("button", { name: "Activate two-factor sign-in" }).click();
    await expect(enrollPage.getByRole("status")).toContainText("Two-factor sign-in is active");

    // Verify RLS isolation on user_mfa and user_recovery_codes under the restricted app role.
    if (process.env.APP_DATABASE_URL) {
      const appSql = postgres(process.env.APP_DATABASE_URL, { max: 1, onnotice: () => {} });
      try {
        await appSql.begin(async (sql) => {
          await sql`select set_config('pennyats.actor_id', ${other.id}, true), set_config('pennyats.flags', '', true)`;
          const mfaRows = await sql`select count(*)::int as n from user_mfa where user_id = ${target.id}`;
          const codeRows = await sql`select count(*)::int as n from user_recovery_codes where user_id = ${target.id}`;
          expect(mfaRows[0].n).toBe(0);
          expect(codeRows[0].n).toBe(0);
          expect((await sql`delete from user_mfa where user_id = ${target.id}`).count).toBe(0);
        });
      } finally {
        await appSql.end();
      }
    }

    // 5 incorrect codes invalidate the MFA challenge and force password sign-in again.
    const sharedIp = "198.51.100.77";
    bruteForcePage = await submitPasswordLogin(browser, target.email, INITIAL_PASSWORD, sharedIp);
    await expect(bruteForcePage).toHaveURL(/\/login\/mfa/);
    for (let attempt = 1; attempt <= 4; attempt++) {
      await submitWrongMfaCode(bruteForcePage, { userId: target.id, expectedAttempts: attempt });
      await expect(bruteForcePage.locator('p[role="alert"]')).toContainText("Invalid authentication code");
    }
    await submitWrongMfaCode(bruteForcePage);
    await expect(bruteForcePage).toHaveURL(/\/login\?mfa=locked$/);
    await expect(bruteForcePage.locator('p[role="alert"]')).toContainText(
      "Too many incorrect codes. Sign in with your password again.",
    );
    expect((await bruteForcePage.context().cookies()).some((c) => c.name === "pennyats_challenge")).toBe(false);

    await bruteForcePage.goto("/login/mfa");
    await expect(bruteForcePage).toHaveURL(/\/login$/);

    // Repeating attempts from the same IP+account hits the 15-minute verification rate limiter.
    rateLimitPage = await submitPasswordLogin(browser, target.email, INITIAL_PASSWORD, sharedIp);
    await expect(rateLimitPage).toHaveURL(/\/login\/mfa/);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await submitWrongMfaCode(rateLimitPage, { userId: target.id, expectedAttempts: attempt });
      await expect(rateLimitPage.locator('p[role="alert"]')).toContainText("Invalid authentication code");
    }
    await submitWrongMfaCode(rateLimitPage);
    await expect(rateLimitPage.locator('p[role="alert"]')).toContainText(
      "Too many verification attempts. Try again in 15 minutes.",
    );
  } finally {
    await enrollPage.context().close();
    await bruteForcePage?.context().close();
    await rateLimitPage?.context().close();
    // Ensure target MFA rows still exist prior to afterAll cascade cleanup.
    const [intact] = await db
      .select({ userId: userMfa.userId })
      .from(userMfa)
      .where(and(eq(userMfa.userId, target.id)));
    expect(intact?.userId).toBe(target.id);
  }
});
