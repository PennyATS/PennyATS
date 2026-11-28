import { eq } from "drizzle-orm";
import { createDb, userOnboarding, users } from "@pennyats/db";
import { expect, test } from "@playwright/test";

const db = createDb(process.env.TEST_DATABASE_URL);

async function clearAdminTour() {
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
  if (!admin) throw new Error("seed admin missing");
  await db.delete(userOnboarding).where(eq(userOnboarding.userId, admin.id));
  return admin.id;
}

async function markAdminTourSeen(userId: string) {
  const now = new Date();
  await db
    .insert(userOnboarding)
    .values({ userId, tourSeenAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: userOnboarding.userId, set: { tourSeenAt: now, updatedAt: now } });
}

test("first-run tour, skip, and replay from Settings", async ({ page }) => {
  const adminId = await clearAdminTour();
  try {
    await test.step("first sign-in shows the tour once", async () => {
      await page.goto("/login");
      await page.getByLabel("Email").fill("admin@example.com");
      await page.getByLabel("Password").fill("pennyats-demo");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByTestId("product-tour")).toBeVisible();
      await expect(page.getByRole("dialog")).toContainText("Welcome to PennyATS");
      await page.getByTestId("tour-next").click();
      await expect(page.getByRole("dialog")).toContainText("Jobs");
    });

    await test.step("skip records the tour as seen", async () => {
      await page.getByTestId("tour-skip").click();
      await expect(page.getByTestId("product-tour")).toHaveCount(0);
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
      await expect(page.getByTestId("product-tour")).toHaveCount(0);
    });

    await test.step("replay from Settings", async () => {
      await page.goto("/settings/setup");
      await expect(page.getByRole("heading", { name: "Setup checklist", level: 1 })).toBeVisible();
      await page.getByTestId("replay-tour").click();
      await expect(page.getByTestId("product-tour")).toBeVisible();
      await expect(page.getByRole("dialog")).toContainText("Welcome to PennyATS");
      await page.getByTestId("tour-skip").click();
      await expect(page.getByTestId("product-tour")).toHaveCount(0);
    });
  } finally {
    // Always restore so later parallel/serial specs aren't blocked by an open tour.
    await markAdminTourSeen(adminId);
  }
});
