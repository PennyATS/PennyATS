import { eq } from "drizzle-orm";
import { auditLog } from "@pennyats/db";
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { db } from "./api-helpers";

const password = "pennyats-demo";

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newClientContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("ending other sessions takes effect on their next request", async ({ browser }) => {
  const older = await signIn(browser, "admin@example.com");
  const current = await signIn(browser, "admin@example.com");
  try {
    await current.goto("/settings/sessions");
    await expect(current.getByRole("heading", { name: "Active sessions" })).toBeVisible();
    await current.getByRole("button", { name: "Sign out all other sessions" }).click();
    await expect(current.getByRole("status")).toContainText("Signed out");
    await current.goto("/settings/sessions");
    await expect(current.getByText("This session")).toBeVisible();
    await older.goto("/settings/sessions");
    await expect(older).toHaveURL(/\/login/);
  } finally {
    await older.context().close();
    await current.context().close();
  }
});

test("an admin can revoke another user's sessions and the event is audited", async ({ browser }) => {
  const recruiter = await signIn(browser, "recruiter@example.com");
  const admin = await signIn(browser, "admin@example.com");
  try {
    await admin.goto("/settings/users");
    const row = admin.getByRole("row", { name: /recruiter@example\.com/ });
    await row.getByRole("checkbox", { name: "Confirm sign-out" }).check();
    await row.getByRole("button", { name: "Sign out all sessions" }).click();
    await expect(row.getByRole("status")).toContainText("Signed out");
    await recruiter.goto("/settings/sessions");
    await expect(recruiter).toHaveURL(/\/login/);
    const events = await db.select({ data: auditLog.data }).from(auditLog)
      .where(eq(auditLog.action, "user_sessions_revoked"));
    expect(events.some((event) => typeof event.data.targetUserId === "string")).toBe(true);
  } finally {
    await recruiter.context().close();
    await admin.context().close();
  }
});
