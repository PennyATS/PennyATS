import { expect, test } from "@playwright/test";

test.skip(process.env.DEMO_MODE !== "true", "Runs in the separate demo-mode CI pass.");

test("demo mode blocks profile, email, notification, and password changes", async ({ page }) => {
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.214" });
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);

  await page.goto("/settings/profile");
  await page.getByLabel("Name", { exact: true }).fill("Should Not Save");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("alert")).toContainText("disabled on the public demo");
  await page.getByLabel("New email").fill("blocked@example.com");
  await page.getByLabel("Current password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Change email" }).click();
  await expect(page.getByRole("alert").last()).toContainText("disabled on the public demo");
  await page.reload();
  await expect(page.getByLabel("Name", { exact: true })).not.toHaveValue("Should Not Save");

  await page.goto("/settings/notifications");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByRole("alert")).toContainText("disabled on the public demo");

  await page.goto("/settings/security");
  await page.getByLabel("Current password").first().fill("pennyats-demo");
  await page.getByLabel("New password").fill("blocked-password-123");
  await page.getByLabel("Confirm new password").fill("blocked-password-123");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert").first()).toContainText("disabled on the public demo");
});
