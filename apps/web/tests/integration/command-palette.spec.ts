/**
 * Command palette Phase 1 (#249): opens from Ctrl/Cmd+K and a visible trigger, lists only what
 * each role may use, searches candidates through the permission-aware endpoint, and passes axe.
 */
import AxeBuilder from "@axe-core/playwright";
import { eq } from "drizzle-orm";
import { applications, candidates, createDb, jobs } from "@pennyats/db";
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { seededUsers } from "./api-helpers";

const PASSWORD = "pennyats-demo";
const db = createDb(process.env.TEST_DATABASE_URL);

async function signIn(browser: Browser, email: string, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const page = await (await newClientContext(browser, { viewport })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  // The product tour steals focus / Escape; skip it if it shows up.
  const tour = page.getByTestId("product-tour");
  if (await tour.isVisible().catch(() => false)) await page.getByTestId("tour-skip").click();
  return page;
}

async function openPalette(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  return page.getByRole("dialog", { name: "Command palette" });
}

async function optionLabels(page: Page): Promise<string[]> {
  return page.getByRole("dialog", { name: "Command palette" }).getByRole("option").allTextContents();
}

test("opens from the shortcut and the visible trigger, traps focus, restores it, and Escape closes", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com");
  const trigger = page.getByRole("button", { name: /Search or jump to/i });
  await trigger.focus();
  await openPalette(page);
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  const search = dialog.getByRole("combobox");
  await expect(search).toBeFocused();

  // Tab stays inside the dialog (search <-> close).
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Close command palette" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await page.context().close();
});

test("arrow keys move, Enter opens a destination, and ? opens the shortcut sheet", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com");
  await openPalette(page);
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.type("Hiring reports");
  await expect(dialog.getByRole("option", { name: /Hiring reports/i })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/reports/);
  await expect(page.getByRole("heading", { name: /Hiring reports|Reports/i })).toBeVisible();

  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect(page.getByText("Open the command palette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  await page.context().close();
});

test("Admin, Recruiter, Interviewer, and Executive see different destinations and actions", async ({ browser }) => {
  const cases = [
    {
      email: "admin@example.com",
      has: ["All candidates", "New job", "Add candidate…", "Roles", "Audit log"],
      missing: [] as string[],
    },
    {
      email: "recruiter@example.com",
      has: ["All candidates", "Add candidate…"],
      missing: ["Roles", "Audit log"],
    },
    {
      email: "interviewer",
      has: ["Home", "All jobs", "Keyboard shortcuts", "Sign out"],
      missing: ["New job", "Add candidate…", "Hiring reports", "Roles", "Import candidates"],
    },
    {
      email: "executive@example.com",
      has: ["Executive dashboard", "Hiring reports", "Sign out"],
      missing: ["All candidates", "Active candidates", "Add candidate…", "Integrity review", "Home"],
    },
  ];

  for (const c of cases) {
    const email = c.email === "interviewer" ? (await seededUsers()).interviewer.email : c.email;
    const page = await signIn(browser, email);
    await openPalette(page);
    const box = page.getByRole("combobox");
    for (const want of c.has) {
      await box.fill(want);
      const now = (await optionLabels(page)).join("\n");
      expect(now, `${email} should see ${want}`).toContain(want);
    }
    for (const miss of c.missing) {
      await box.fill(miss);
      const now = (await optionLabels(page)).join("\n");
      expect(now, `${email} should not see ${miss}`).not.toContain(miss);
    }
    await page.context().close();
  }
});

test("candidate results match Candidates page visibility and stay under eight", async ({ browser }) => {
  const [sample] = await db
    .select({ name: candidates.fullName, id: candidates.id })
    .from(candidates)
    .innerJoin(applications, eq(applications.candidateId, candidates.id))
    .limit(1);
  if (!sample) throw new Error("Seed candidates are missing.");
  const token = sample.name.split(/\s+/)[0] ?? sample.name;
  expect(token.length).toBeGreaterThanOrEqual(2);

  const page = await signIn(browser, "admin@example.com");
  await openPalette(page);
  await page.getByRole("combobox").fill(token);
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog.getByRole("option").filter({ hasText: sample.name })).toBeVisible({ timeout: 10_000 });
  const people = dialog.getByRole("option").filter({ has: page.locator(".avatar-initials") });
  expect(await people.count()).toBeLessThanOrEqual(8);

  // Executive has no candidates.view: the endpoint refuses and the palette shows no people.
  await page.context().close();
  const exec = await signIn(browser, "executive@example.com");
  await openPalette(exec);
  await exec.getByRole("combobox").fill(token);
  await exec.waitForTimeout(400);
  await expect(exec.getByRole("dialog", { name: "Command palette" }).getByRole("option").filter({ has: exec.locator(".avatar-initials") })).toHaveCount(0);
  const denied = await exec.request.get(`/api/palette/candidates?q=${encodeURIComponent(token)}`);
  expect(denied.status()).toBe(403);
  await exec.context().close();
});

test("confidential jobs are hidden from people who cannot see them", async ({ browser }) => {
  // Admins have jobs.view_confidential; recruiters do not, and they are not on this job's team.
  const secretTitle = `Palette Secret ${Date.now()}`;
  const [secret] = await db
    .insert(jobs)
    .values({ title: secretTitle, slug: `palette-secret-${Date.now()}`, status: "open", confidential: true })
    .returning({ id: jobs.id });

  try {
    const admin = await signIn(browser, "admin@example.com");
    await openPalette(admin);
    await admin.getByRole("combobox").fill(secretTitle);
    await expect(admin.getByRole("option", { name: new RegExp(secretTitle) })).toBeVisible();
    await admin.context().close();

    const recruiter = await signIn(browser, "recruiter@example.com");
    await openPalette(recruiter);
    await recruiter.getByRole("combobox").fill(secretTitle);
    await recruiter.waitForTimeout(300);
    await expect(recruiter.getByRole("option", { name: new RegExp(secretTitle) })).toHaveCount(0);
    await recruiter.context().close();
  } finally {
    await db.delete(jobs).where(eq(jobs.id, secret.id));
  }
});

test("axe finds no violations on the open palette, and 375px does not overflow", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com", { width: 375, height: 812 });
  await page.getByRole("button", { name: /Search or jump to|Jump to/i }).first().click();
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();

  const results = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);

  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dims.scrollWidth, "overflow at 375px").toBeLessThanOrEqual(dims.innerWidth);
  await page.context().close();
});

test("captures light, dark, and mobile screenshots of the palette", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com");
  await page.evaluate(() => localStorage.setItem("pennyats:theme", "light"));
  await page.reload();
  await openPalette(page);
  await page.screenshot({ path: "test-results/command-palette-light.png", fullPage: false });
  await page.keyboard.press("Escape");

  await page.evaluate(() => localStorage.setItem("pennyats:theme", "dark"));
  await page.reload();
  await openPalette(page);
  await page.screenshot({ path: "test-results/command-palette-dark.png", fullPage: false });
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => localStorage.setItem("pennyats:theme", "light"));
  await page.reload();
  await page.getByRole("button", { name: /Search or jump to|Jump to/i }).first().click();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await page.screenshot({ path: "test-results/command-palette-mobile.png", fullPage: false });
  await page.context().close();
});
