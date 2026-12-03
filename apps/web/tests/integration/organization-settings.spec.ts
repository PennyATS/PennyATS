/**
 * Settings hub and organization lists (#100) against a seeded database: the hub lists only the
 * pages a role may open, an admin edits rejection reasons, departments, and default stages, and
 * the candidate page and job form use them. Each list is reset to its default afterwards.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { applications, auditLog, settings } from "@pennyats/db";
import { expect, test, type Page } from "@playwright/test";
import { db } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const KEYS = ["org_rejection_reasons", "org_departments", "org_locations", "org_default_stages"];
const tag = randomUUID().slice(0, 6);

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(who);
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.beforeAll(async () => { await db.delete(settings).where(inArray(settings.key, KEYS)); });
test.afterAll(async () => { await db.delete(settings).where(inArray(settings.key, KEYS)); });

test("the hub shows each role only the settings it can open", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto("/settings");
  const main = page.getByRole("main");
  for (const name of ["Organization", "Roles", "Users and invites", "Integrity"]) await expect(main.getByRole("link", { name, exact: true }).first()).toBeVisible();

  await signIn(page, "recruiter@example.com");
  await page.goto("/settings");
  await expect(page.getByRole("main").getByRole("link", { name: "Organization", exact: true })).toHaveCount(0);
  expect((await page.goto("/settings/organization"))?.status()).toBe(403);
});

test("an admin edits the workspace lists and the app uses them", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto("/settings/organization");

  const reason = `Chose a counteroffer ${tag}`;
  await page.getByRole("textbox", { name: "Rejection reasons" }).fill(`# Candidate decided\n${reason}\nWithdrew\n# We decided\nNot enough experience`);
  await page.getByRole("button", { name: "Save rejection reasons" }).click();
  await expect(page.locator("p[role=status]").first()).toContainText("Saved");

  const department = `Robotics ${tag}`;
  await page.getByRole("textbox", { name: "Departments" }).fill(`${department}\nFinance`);
  await page.getByRole("button", { name: "Save departments" }).click();
  await expect(page.getByRole("textbox", { name: "Departments" })).toHaveValue(`${department}\nFinance`);

  await page.getByRole("textbox", { name: "Default pipeline stages" }).fill("Applied\nScreen\nOnsite\nOffer\nHired");
  await page.getByRole("button", { name: "Save default stages" }).click();
  await expect(page.getByRole("textbox", { name: "Default pipeline stages" })).toHaveValue("Applied\nScreen\nOnsite\nOffer\nHired");

  // A reason with the note separator is refused with a plain message.
  await page.getByRole("textbox", { name: "Rejection reasons" }).fill("Too far — maybe later");
  await page.getByRole("button", { name: "Save rejection reasons" }).click();
  await expect(page.getByText(/can't contain/)).toBeVisible();

  const audits = await db.select({ data: auditLog.data }).from(auditLog).where(eq(auditLog.action, "settings_changed"));
  expect(audits.some((a) => JSON.stringify(a.data).includes("org_departments"))).toBe(true);

  // The candidate page offers the workspace reasons, grouped.
  const [app] = await db.select({ candidateId: applications.candidateId }).from(applications).where(eq(applications.status, "active")).limit(1);
  await page.goto(`/candidates/${app.candidateId}`);
  const select = page.getByLabel("Rejection reason").first();
  await expect(select.locator("optgroup[label='Candidate decided'] option", { hasText: reason })).toHaveCount(1);
  await expect(select.locator("option", { hasText: "Technical skills gap" })).toHaveCount(0);

  // The job form suggests the departments.
  await page.goto("/jobs/new");
  await expect(page.locator(`datalist#org-departments option[value="${department}"]`)).toHaveCount(1);
});
