/**
 * Executive dashboard (#245): executives see aggregates only, people without the permission are
 * refused, the CSV downloads follow the same rule, and the page fits a phone screen.
 */
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { seededUsers } from "./api-helpers";

const PASSWORD = "pennyats-demo";

async function signIn(browser: Browser, email: string, width = 1280): Promise<Page> {
  const page = await (await newClientContext(browser, { viewport: { width, height: 900 } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("an executive sees the dashboard sections and the CSV downloads work", async ({ browser }) => {
  const page = await signIn(browser, "executive@example.com");
  const res = await page.goto("/dashboards/executive?period=all&compare=1");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Executive dashboard", level: 1 })).toBeVisible();
  for (const title of ["Open positions by department", "Applicants and hires by month", "Where applicants come from", "Why candidates leave"]) {
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  }
  for (const table of ["funnel", "speed", "sources", "reasons", "plan", "ages"]) {
    const csv = await page.request.get(`/api/dashboards/executive/${table}`);
    expect(csv.status(), table).toBe(200);
    expect(csv.headers()["content-type"]).toContain("text/csv");
  }
  expect((await page.request.get("/api/dashboards/executive/nope")).status()).toBe(404);
  await page.context().close();
});

test("an interviewer is refused the page and its CSV downloads", async ({ browser }) => {
  const { interviewer } = await seededUsers();
  const page = await signIn(browser, interviewer.email);
  const res = await page.goto("/dashboards/executive");
  expect(res?.status()).toBe(403);
  const csv = await page.request.get("/api/dashboards/executive/funnel");
  expect([401, 403, 404]).toContain(csv.status());
  await page.context().close();
});

test("the dashboard has no horizontal overflow at phone width", async ({ browser }) => {
  const page = await signIn(browser, "executive@example.com", 375);
  await page.goto("/dashboards/executive?period=all&compare=1");
  await expect(page.getByRole("heading", { name: "Executive dashboard", level: 1 })).toBeVisible();
  const { scroll, inner } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(scroll).toBeLessThanOrEqual(inner);
  await page.context().close();
});
