import { eq, inArray } from "drizzle-orm";
import { createDb, userOnboarding, users } from "@pennyats/db";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Customizable Home (#209): default layout, edit mode, picker, reorder, Table / Chart,
// Cancel, Save, Reset, per-user isolation, keyboard use, and a narrow screen.

const db = createDb(process.env.TEST_DATABASE_URL);
const PASSWORD = "pennyats-demo";
const ADMIN = "admin@example.com";
const RECRUITER = "recruiter@example.com";

async function userIds() {
  const rows = await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, [ADMIN, RECRUITER]));
  const byEmail = new Map(rows.map((r) => [r.email, r.id]));
  if (!byEmail.get(ADMIN) || !byEmail.get(RECRUITER)) throw new Error("seed users missing");
  return { admin: byEmail.get(ADMIN)!, recruiter: byEmail.get(RECRUITER)! };
}

/** No saved layouts, and the first-run tour marked seen so it doesn't cover the page. */
async function resetUsers(ids: string[]) {
  const now = new Date();
  for (const userId of ids) {
    await db
      .insert(userOnboarding)
      .values({ userId, tourSeenAt: now, homeLayout: null, updatedAt: now })
      .onConflictDoUpdate({ target: userOnboarding.userId, set: { tourSeenAt: now, homeLayout: null, updatedAt: now } });
  }
}

async function savedLayout(userId: string) {
  const [row] = await db.select({ homeLayout: userOnboarding.homeLayout }).from(userOnboarding).where(eq(userOnboarding.userId, userId));
  return row?.homeLayout ?? null;
}

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (
    await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 20}` } })
  ).newPage();
  await page.goto("/login");
  await page.evaluate(() => sessionStorage.setItem("pennyats:tour-seen", "1"));
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  return page;
}

async function widgetOrder(page: Page): Promise<string[]> {
  return page.locator("[data-home-widget]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.homeWidget!));
}

async function columnOf(page: Page, id: string): Promise<number> {
  return page.locator(`[data-home-widget="${id}"]`).evaluate((el) => {
    const column = el.parentElement!;
    return Array.from(column.parentElement!.children).indexOf(column);
  });
}

const DEFAULT_ORDER = ["interviews", "tasks", "pipeline", "activities", "review", "jobs"];

test("Home dashboard customization: default, edit, cancel, save, reset, isolation", async ({ browser }) => {
  const ids = await userIds();
  await resetUsers([ids.admin, ids.recruiter]);
  try {
    const page = await signIn(browser, ADMIN);

    await test.step("no saved layout shows the original Home", async () => {
      expect(await widgetOrder(page)).toEqual(DEFAULT_ORDER);
      await expect(page.getByRole("button", { name: "Edit Home" })).toBeVisible();
      await expect(page.getByRole("link", { name: "+ New job" })).toBeVisible();
      await expect(page.locator('[data-home-widget="pipeline"] [aria-pressed="true"]')).toHaveText("Chart");
      await expect(page.locator('[data-home-widget="review"] [aria-pressed="true"]')).toHaveText("Table");
      await expect(page.locator('[data-home-widget="tasks"]')).toHaveAttribute("data-tour", "home-tasks");
    });

    await test.step("Cancel discards pending edits", async () => {
      await page.getByRole("button", { name: "Edit Home" }).click();
      await page.getByRole("button", { name: "Remove Tasks" }).click();
      await page.getByRole("button", { name: "Move Jobs up" }).click();
      expect(await widgetOrder(page)).toEqual(["interviews", "pipeline", "activities", "jobs", "review"]);
      await page.getByRole("button", { name: "Cancel" }).click();
      expect(await widgetOrder(page)).toEqual(DEFAULT_ORDER);
      expect(await savedLayout(ids.admin)).toBeNull();
    });

    await test.step("add through the + picker with the keyboard, reorder, switch view, save", async () => {
      await page.getByRole("button", { name: "Edit Home" }).click();
      await page.getByRole("button", { name: "Remove Tasks" }).click();
      // Removing returns focus to that column's + slot; Enter opens the picker.
      await expect(page.getByRole("button", { name: "Add widget to main column" })).toBeFocused();
      await page.getByRole("button", { name: "Add widget to side column" }).focus();
      await page.keyboard.press("Enter");
      const picker = page.getByRole("dialog", { name: "Add a widget to the side column" });
      await expect(picker).toBeVisible();
      await expect(picker).toContainText("Interview feedback you still owe");
      await expect(picker.getByText("On page")).toHaveCount(5);
      await picker.getByRole("button", { name: "Add Tasks" }).focus();
      await page.keyboard.press("Enter");
      await expect(picker).toBeHidden();
      await expect(page.locator('[data-home-widget="tasks"] h2')).toBeFocused();
      expect(await columnOf(page, "tasks")).toBe(1);

      await page.getByRole("button", { name: "Move Tasks up" }).focus();
      for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
      // Three presses reach the top; focus then moves to Down (never Remove), so the fourth moves it back one.
      expect(await widgetOrder(page)).toEqual(["interviews", "pipeline", "activities", "tasks", "review", "jobs"]);

      await page.getByRole("group", { name: "Show Pipeline snapshot as" }).getByRole("button", { name: "Table" }).focus();
      await page.keyboard.press("Space");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByRole("status")).toHaveText("Home saved.");
    });

    await test.step("saved layout survives refresh, and table and chart totals agree", async () => {
      await page.reload();
      expect(await widgetOrder(page)).toEqual(["interviews", "pipeline", "activities", "tasks", "review", "jobs"]);
      const pipeline = page.locator('[data-home-widget="pipeline"]');
      await expect(pipeline.locator('[aria-pressed="true"]')).toHaveText("Table");
      const badge = (await pipeline.getByText(/^\d+ active$/).textContent())!.replace(" active", "");
      await expect(pipeline.locator("tfoot td")).toHaveText(badge);
      const rows = await pipeline.locator("tbody td:last-child").allTextContents();
      expect(rows.reduce((sum, n) => sum + Number(n), 0)).toBe(Number(badge));
      expect(await savedLayout(ids.admin)).not.toBeNull();
    });

    await test.step("the view toggle saves outside edit mode too", async () => {
      await page.getByRole("group", { name: "Show Application review as" }).getByRole("button", { name: "Chart" }).click();
      await expect.poll(async () => JSON.stringify(await savedLayout(ids.admin))).toContain('"review","view":"chart"');
      await page.reload();
      await expect(page.locator('[data-home-widget="review"] [aria-pressed="true"]')).toHaveText("Chart");
    });

    await test.step("layouts are per user", async () => {
      expect(await savedLayout(ids.recruiter)).toBeNull();
      const other = await signIn(browser, RECRUITER);
      const order = await widgetOrder(other);
      // The default hides Application review when there's nothing to review, as Home always has.
      expect(order).toEqual(DEFAULT_ORDER.filter((id) => order.includes(id)));
      expect(order.slice(0, 3)).toEqual(["interviews", "tasks", "pipeline"]);
      await other.context().close();
    });

    await test.step("stacks on a narrow screen without sideways scrolling", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.getByRole("button", { name: "Edit Home" }).click();
      const rightEdges = await page.locator("[data-home-widget]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right));
      for (const right of rightEdges) expect(right).toBeLessThanOrEqual(390);
      expect(await columnOf(page, "tasks")).toBe(1);
      const [a, b] = await Promise.all([
        page.locator('[data-home-widget="interviews"]').boundingBox(),
        page.locator('[data-home-widget="activities"]').boundingBox(),
      ]);
      expect(b!.y).toBeGreaterThan(a!.y);
      expect(Math.abs(b!.x - a!.x)).toBeLessThan(2);
    });

    await test.step("Reset to default restores the original layout", async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole("button", { name: "Reset to default" }).click();
      await expect(page.getByRole("status")).toHaveText("Home reset to the default layout.");
      expect(await savedLayout(ids.admin)).toBeNull();
      await page.reload();
      expect(await widgetOrder(page)).toEqual(DEFAULT_ORDER);
    });
    await page.context().close();
  } finally {
    await resetUsers([ids.admin, ids.recruiter]);
  }
});
