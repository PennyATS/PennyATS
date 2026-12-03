import { expect, test, type Page } from "@playwright/test";

async function section(page: Page, title: string) {
  return page.locator("section.report-section").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
}

async function signIn(page: Page) {
  await page.goto("/reports");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  const tour = page.getByTestId("product-tour");
  if (await tour.isVisible().catch(() => false)) {
    await page.getByTestId("tour-skip").click();
    await expect(tour).toHaveCount(0);
  }
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
}

test("report chart hover and keyboard navigation preserve layout, line chart renders cleanly, and mobile has no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto("/reports?period=365");
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();

  for (const title of ["By job", "Interviewers"]) {
    const chart = await section(page, title);
    const row = chart.locator("ul").last().locator("li").first();
    const before = await chart.evaluate((el) => el.getBoundingClientRect().height);
    await row.hover();
    expect(await chart.evaluate((el) => el.getBoundingClientRect().height)).toBe(before);
  }

  const trend = await section(page, "Applications and hires over time");
  const next = await section(page, "Time in stage");
  const top = await next.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const lineSvg = trend.locator("svg[role='img']").first();

  // Line chart renders monotone curve + gradient area fill + non-colliding X-axis ticks.
  await expect(lineSvg.locator("linearGradient")).toHaveCount(1);
  await expect(lineSvg.locator("path")).toHaveCount(2);
  const xTickBoxes = await lineSvg.locator("text").evaluateAll((nodes) =>
    nodes
      .filter((n) => n.getAttribute("y") && Number(n.getAttribute("y")) > 160)
      .map((n) => n.getBoundingClientRect()),
  );
  expect(xTickBoxes.length).toBeGreaterThanOrEqual(3);
  for (let i = 1; i < xTickBoxes.length; i += 1) {
    expect(xTickBoxes[i].left).toBeGreaterThanOrEqual(xTickBoxes[i - 1].right + 4);
  }

  // Hovering and keyboard navigating the line chart updates aria-label/tooltip without resizing sections.
  await lineSvg.hover({ position: { x: 100, y: 80 } });
  expect(await next.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)).toBe(top);
  await page.mouse.move(0, 0);

  await lineSvg.focus();
  const focusedLabel = await lineSvg.getAttribute("aria-label");
  expect(focusedLabel).toMatch(/Applications \d/);
  await page.keyboard.press("ArrowLeft");
  const prevLabel = await lineSvg.getAttribute("aria-label");
  expect(prevLabel).toMatch(/Applications \d/);
  expect(prevLabel).not.toBe(focusedLabel);
  expect(await next.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)).toBe(top);
  await page.keyboard.press("Escape");
  expect(await lineSvg.getAttribute("aria-label")).toBeNull();

  // Every chart keeps a working table toggle.
  await trend.getByRole("button", { name: "Show table" }).click();
  await expect(trend.locator("table")).toBeVisible();
  await trend.getByRole("button", { name: "Show graph" }).click();
  await expect(lineSvg).toBeVisible();

  for (const title of ["Sources", "Rejection reasons"]) {
    const chart = await section(page, title);
    const svg = await chart.locator("svg[role='img']").boundingBox();
    const legend = await chart.locator("ul[aria-label='Legend']").boundingBox();
    expect(svg && legend).toBeTruthy();
    expect(legend!.x - (svg!.x + svg!.width)).toBeLessThanOrEqual(24);
  }

  // Check 375px mobile width in both light and dark modes across Reports, Executive, Home, and Job overview.
  const firstJobId = await page.evaluate(() => {
    const opts = [...document.querySelectorAll<HTMLOptionElement>("#job option")];
    return opts.find((o) => o.value && !o.textContent?.includes("(closed)"))?.value ?? opts[1]?.value ?? "";
  });

  await page.setViewportSize({ width: 375, height: 812 });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("pennyats:theme", t), theme);
    for (const url of ["/reports?period=365", "/dashboards/executive", "/", ...(firstJobId ? [`/jobs/${firstJobId}`] : [])]) {
      await page.goto(url);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(dims.scrollWidth, `${url} (${theme}) overflow at 375px`).toBeLessThanOrEqual(dims.innerWidth);
    }
  }
});
