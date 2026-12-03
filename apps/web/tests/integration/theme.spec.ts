import { eq } from "drizzle-orm";
import { applications, createDb, jobs } from "@pennyats/db";
import { expect, test, newClientContext } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);

async function signIn(page: import("./fixtures").Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

function luminance(value: string) {
  // A production build minifies #ffffff to #fff, so expand the short form.
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value.trim());
  const hex = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : value;
  const channels = [1, 3, 5].map((i) => parseInt(hex.trim().slice(i, i + 2), 16) / 255);
  return channels
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}

function contrast(a: string, b: string) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

test("theme follows the OS, persists before paint, and toggles in desktop and mobile navigation", async ({ browser }) => {
  const context = await newClientContext(browser, { colorScheme: "dark" });
  const page = await context.newPage();
  await page.addInitScript(() => {
    requestAnimationFrame(() => {
      document.documentElement.dataset.firstFrameTheme = document.documentElement.dataset.theme;
    });
  });
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-first-frame-theme", "dark");

  await page.evaluate(() => localStorage.setItem("pennyats:theme", "light"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-first-frame-theme", "light");
  await signIn(page);
  await page.getByRole("button", { name: /^Account:/ }).click();
  const desktopToggle = page.getByRole("menuitemcheckbox", { name: "Switch to dark mode" });
  await desktopToggle.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("pennyats:theme"))).toBe("dark");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-first-frame-theme", "dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Open navigation menu").click();
  await page.getByRole("navigation", { name: "Mobile navigation" })
    .getByRole("button", { name: "Switch to light mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.goto("/careers");
  await expect(page.locator("html")).toHaveAttribute("data-first-frame-theme", "light");
  await context.close();
});

test("pipeline, scorecard, reports, and careers use readable colors in both themes", async ({ page }) => {
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.slug, "senior-software-engineer"));
  const [application] = await db.select({ id: applications.id }).from(applications).limit(1);
  if (!job || !application) throw new Error("Synthetic seed data is missing.");
  await signIn(page);
  const urls = [
    `/jobs/${job.id}?view=board`,
    `/applications/${application.id}/scorecard`,
    "/reports",
    "/careers",
  ];
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => localStorage.setItem("pennyats:theme", value), theme);
    for (const url of urls) {
      const response = await page.goto(url);
      expect(response?.status(), url).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator("main h1").first()).toBeVisible();
      const colors = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        const token = (name: string) => style.getPropertyValue(name).trim();
        return {
          bg: token("--bg"), surface: token("--surface"), text: token("--text"),
          muted: token("--muted"), accent: token("--accent"),
          accentContrast: token("--accent-contrast"),
          surfaces: [...document.querySelectorAll<HTMLElement>("main .card, main .stage-tab, main .report-section, main .table, main .data-table-scroll")]
            .map((element) => getComputedStyle(element).backgroundColor),
        };
      });
      for (const [foreground, background] of [[colors.text, colors.bg], [colors.text, colors.surface],
        [colors.muted, colors.bg], [colors.accent, colors.surface], [colors.accentContrast, colors.accent]]) {
        expect(contrast(foreground, background), `${url} ${theme}: ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(colors.surfaces.length, `${url} has a themed surface`).toBeGreaterThan(0);
      if (theme === "dark") expect(colors.surfaces, `${url} has a light-only surface`).not.toContain("rgb(255, 255, 255)");
    }
  }
});
