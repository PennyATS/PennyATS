/**
 * Admin workflow automation rule builder (#346): non-admins are denied, and an admin can create a
 * disabled draft, edit it to a new revision, confirm enable after reviewing the summary, pause it,
 * and archive it with transactional audit entries.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { auditLog, workflowRules } from "@pennyats/db";
import { expect, test, type Page } from "./fixtures";
import { db } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const suffix = randomUUID().slice(0, 6);
const ruleName = `Onsite Tag Rule ${suffix}`;
const editedName = `Onsite Tag Rule Updated ${suffix}`;

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(who);
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.afterAll(async () => {
  await db.delete(workflowRules).where(eq(workflowRules.name, ruleName));
  await db.delete(workflowRules).where(eq(workflowRules.name, editedName));
});

test("non-admins cannot open /settings/automations", async ({ page }) => {
  await signIn(page, "recruiter@example.com");
  const res = await page.goto("/settings/automations");
  expect(res?.status()).toBe(403);
});

test("admin creates draft, edits revision, confirms enable, pauses, and archives a rule", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto("/settings/automations");

  await expect(page.getByRole("heading", { name: "Automations" })).toBeVisible();

  // Create disabled draft
  await page.getByLabel("Rule name").fill(ruleName);
  await page.getByPlaceholder("e.g. onsite-ready").fill("onsite-ready");
  await expect(page.getByRole("region", { name: "Rule summary" })).toContainText('Add tag "onsite-ready"');
  await expect(page.getByRole("region", { name: "Rule summary" })).toContainText("appear across all of that candidate's applications");
  await page.getByRole("button", { name: "Save draft" }).click();

  await expect(page.getByRole("status")).toContainText("Saved as a disabled draft");
  await expect(page.getByText(ruleName)).toBeVisible();
  await expect(page.getByText("Paused")).toBeVisible();
  await expect(page.getByText("Rev 1")).toBeVisible();

  // Edit rule -> creates Rev 2
  await page.getByRole("button", { name: "Edit" }).first().click();
  await page.getByLabel("Rule name").fill(editedName);
  await page.getByRole("button", { name: "Save new revision" }).click();
  await expect(page.getByRole("status")).toContainText("Saved new rule revision");
  await expect(page.getByText(editedName)).toBeVisible();
  await expect(page.getByText("Rev 2")).toBeVisible();

  // Confirm enable -> Rev 3, Active
  await page.getByRole("button", { name: "Enable" }).first().click();
  await expect(page.getByRole("region", { name: "Confirm rule activation" })).toBeVisible();
  await page.getByRole("button", { name: "Confirm and enable" }).click();
  await expect(page.getByRole("status")).toContainText("Rule enabled");
  await expect(page.getByText("Active")).toBeVisible();

  // Pause -> Paused
  await page.getByRole("button", { name: "Pause" }).first().click();
  await expect(page.getByRole("status")).toContainText("Rule paused");

  // Archive -> removed and audited
  const [saved] = await db.select({ id: workflowRules.id }).from(workflowRules).where(eq(workflowRules.name, editedName));
  expect(saved).toBeTruthy();

  await page.getByRole("button", { name: "Archive" }).first().click();
  await expect(page.getByRole("status")).toContainText("Rule archived");

  const deletedAudits = await db
    .select()
    .from(auditLog)
    .where(sql`${auditLog.action} = 'workflow_rule_deleted' and ${auditLog.data}->>'rule_id' = ${saved.id}`);
  expect(deletedAudits.length).toBe(1);
});
