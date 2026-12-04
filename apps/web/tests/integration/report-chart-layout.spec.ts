import { inArray, eq } from "drizzle-orm";
import { activity, applications, candidates, createDb, jobs, stages } from "@pennyats/db";
import { expect, test, type Page } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);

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

test("long unbroken labels in jobs, departments, stages, sources, and rejection reasons never overflow at 375px or 1280px", async ({ page }) => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const longTitle = `Principal_Distributed_Systems_Reliability_Architect_LongUnbrokenTitle_${suffix}`;
  const longDept = `Department_Platform_Infrastructure_Reliability_Operations_Unbroken_${suffix}`;
  const longLocation = `Location_SanFranciscoBayArea_RemoteNorthAmerica_Unbroken_${suffix}`;
  const longStage = `Stage_Initial_Technical_Architecture_Screening_Unbroken_${suffix}`;
  const longSource = `Source_Inbound_Partner_Referral_Campaign_LongUnbrokenIdentifier_${suffix}`;
  const longReason = `Reason_Insufficient_Distributed_Systems_Scale_Experience_Unbroken_${suffix}`;

  const createdCandidateIds: string[] = [];
  let createdJobId: string | null = null;

  try {
    const [job] = await db
      .insert(jobs)
      .values({
        slug: `overflow-regression-${suffix}`.toLowerCase(),
        title: longTitle,
        department: longDept,
        location: longLocation,
        status: "open",
        headcount: 2,
      })
      .returning({ id: jobs.id });
    createdJobId = job.id;

    const insertedStages = await db
      .insert(stages)
      .values([
        { jobId: job.id, name: longStage, position: 0 },
        { jobId: job.id, name: "Offer", position: 1 },
      ])
      .returning({ id: stages.id });

    const insertedCandidates = await db
      .insert(candidates)
      .values([
        { fullName: `Overflow_Active_${suffix}`, email: `overflow.active.${suffix}@example.com`, source: longSource },
        { fullName: `Overflow_Hired_${suffix}`, email: `overflow.hired.${suffix}@example.com`, source: longSource },
        { fullName: `Overflow_Rejected_${suffix}`, email: `overflow.rejected.${suffix}@example.com`, source: longSource },
      ])
      .returning({ id: candidates.id });
    createdCandidateIds.push(...insertedCandidates.map((c) => c.id));

    const insertedApps = await db
      .insert(applications)
      .values([
        { candidateId: insertedCandidates[0].id, jobId: job.id, stageId: insertedStages[0].id, status: "active" },
        { candidateId: insertedCandidates[1].id, jobId: job.id, stageId: insertedStages[1].id, status: "hired" },
        {
          candidateId: insertedCandidates[2].id,
          jobId: job.id,
          stageId: insertedStages[0].id,
          status: "rejected",
          rejectionReason: longReason,
        },
      ])
      .returning({ id: applications.id });

    await db.insert(activity).values({
      applicationId: insertedApps[1].id,
      type: "hired",
      data: {},
    });

    await signIn(page);

    const urls = [
      "/dashboards/executive?period=all&compare=1",
      "/reports?period=365",
      `/reports?job=${job.id}&period=365`,
      "/",
      "/dashboards/jobs",
      `/jobs/${job.id}`,
    ];

    for (const width of [375, 1280] as const) {
      await page.setViewportSize({ width, height: 812 });
      for (const theme of ["light", "dark"] as const) {
        await page.evaluate((t) => localStorage.setItem("pennyats:theme", t), theme);
        for (const url of urls) {
          await page.goto(url);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          if (width === 375 && url.startsWith("/dashboards/executive")) {
            // Also widen ViewsRail link metrics to match Linux DejaVu Sans glyph widths (#244).
            await page.addStyleTag({ content: `nav[aria-label="Views"] a { letter-spacing: 0.04em; }` });
          }
          const overflow = await page.evaluate(() => {
            const inner = window.innerWidth;
            const scroll = document.documentElement.scrollWidth;
            const culprits =
              scroll > inner
                ? [...document.querySelectorAll<HTMLElement>("main *")]
                    .map((el) => ({
                      tag: el.tagName.toLowerCase(),
                      cls: (el.className?.toString?.() ?? "").slice(0, 60),
                      right: Math.round(el.getBoundingClientRect().right),
                    }))
                    .filter((x) => x.right > inner)
                    .slice(0, 6)
                : [];
            return { scroll, inner, culprits };
          });
          expect(
            overflow.scroll,
            `${url} (${theme} @ ${width}px) overflowed: ${JSON.stringify(overflow.culprits)}`,
          ).toBeLessThanOrEqual(overflow.inner);
        }
      }
    }
  } finally {
    if (createdCandidateIds.length) {
      await db.delete(candidates).where(inArray(candidates.id, createdCandidateIds));
    }
    if (createdJobId) {
      await db.delete(jobs).where(eq(jobs.id, createdJobId));
    }
  }
});
