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
  const tour = page.getByTestId("product-tour");
  if (await tour.isVisible().catch(() => false)) await page.getByTestId("tour-skip").click();
  return page;
}

/** Palette search only — page-level comboboxes (Period/Department/Location) also match role=combobox. */
function paletteSearch(page: Page) {
  return page.getByRole("combobox", { name: /^Search (candidates, )?jobs, pages, and actions$/ });
}

async function openPalette(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  await expect(paletteSearch(page)).toBeFocused();
  return dialog;
}

/** Option whose accessible name starts with the label (hints trail after it). */
function optionNamed(page: Page, label: string) {
  // Accessible name is "Label" plus optional hint/detail; match from the start only.
  return page.getByRole("dialog", { name: "Command palette" }).getByRole("option", { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`) });
}

test("opens from the shortcut and the visible trigger, traps focus, restores it, and Escape closes", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com");
  const trigger = page.getByRole("button", { name: /Search or jump to/i });
  await trigger.focus();
  const dialog = await openPalette(page);

  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Close command palette" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(paletteSearch(page)).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await page.context().close();
});

test("arrow keys move, Enter opens a destination, and ? opens the shortcut sheet", async ({ browser }) => {
  const page = await signIn(browser, "admin@example.com");
  const dialog = await openPalette(page);
  await page.keyboard.type("Hiring reports");
  await expect(optionNamed(page, "Hiring reports")).toBeVisible();
  await expect(dialog.getByRole("option", { selected: true })).toContainText("Hiring reports");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/reports/);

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
    const box = paletteSearch(page);
    for (const want of c.has) {
      await box.fill(want);
      await expect(optionNamed(page, want), `${email} should see ${want}`).toBeVisible();
    }
    for (const miss of c.missing) {
      await box.fill(miss);
      await expect(optionNamed(page, miss), `${email} should not see ${miss}`).toHaveCount(0);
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
  await paletteSearch(page).fill(token);
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog.getByRole("option").filter({ hasText: sample.name })).toBeVisible({ timeout: 10_000 });
  const people = dialog.getByRole("option").filter({ has: page.locator(".avatar-initials") });
  expect(await people.count()).toBeLessThanOrEqual(8);
  await page.context().close();

  const exec = await signIn(browser, "executive@example.com");
  await openPalette(exec);
  await paletteSearch(exec).fill(token);
  await expect.poll(async () => {
    return exec.getByRole("dialog", { name: "Command palette" }).getByRole("option").filter({ has: exec.locator(".avatar-initials") }).count();
  }).toBe(0);
  const denied = await exec.request.get(`/api/palette/candidates?q=${encodeURIComponent(token)}`);
  expect(denied.status()).toBe(403);
  await exec.context().close();
});

test("confidential jobs are hidden from people who cannot see them", async ({ browser }) => {
  const secretTitle = `Palette Secret ${Date.now()}`;
  const [secret] = await db
    .insert(jobs)
    .values({ title: secretTitle, slug: `palette-secret-${Date.now()}`, status: "open", confidential: true })
    .returning({ id: jobs.id });

  try {
    const admin = await signIn(browser, "admin@example.com");
    const adminJobs = await admin.request.get("/api/palette/jobs");
    expect(adminJobs.status()).toBe(200);
    expect((await adminJobs.json()).jobs.map((j: { title: string }) => j.title)).toContain(secretTitle);
    await openPalette(admin);
    await paletteSearch(admin).fill(secretTitle);
    await expect(optionNamed(admin, secretTitle)).toBeVisible();
    await admin.context().close();

    const recruiter = await signIn(browser, "recruiter@example.com");
    const recruiterJobs = await recruiter.request.get("/api/palette/jobs");
    expect(recruiterJobs.status()).toBe(200);
    expect((await recruiterJobs.json()).jobs.map((j: { title: string }) => j.title)).not.toContain(secretTitle);
    await openPalette(recruiter);
    await paletteSearch(recruiter).fill(secretTitle);
    await expect(optionNamed(recruiter, secretTitle)).toHaveCount(0);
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
