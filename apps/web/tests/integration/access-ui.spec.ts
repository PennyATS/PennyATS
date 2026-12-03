/**
 * Permission-aware UI (#105), signed in as the seeded user for each role preset: every link the
 * main navigation offers opens (no 403 or 404), each role lands on a page made for it, and a page
 * the role can't use answers 403 with the "You don't have access" page naming who to ask.
 */
import { expect, test, type Browser, type Page, newClientContext } from "./fixtures";
import { seededUsers } from "./api-helpers";

const PASSWORD = "pennyats-demo";

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newClientContext(browser, { viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/** Every href in the main navigation's folders, opening each one in turn. */
async function navLinks(page: Page): Promise<string[]> {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const hrefs = new Set<string>();
  const triggers = nav.locator("button[aria-haspopup=menu]");
  for (let i = 0; i < (await triggers.count()); i++) {
    await triggers.nth(i).click();
    for (const href of await nav.getByRole("menuitem").evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""))) hrefs.add(href);
    await page.keyboard.press("Escape");
  }
  return [...hrefs].filter(Boolean);
}

const PRESETS = [
  { email: "admin@example.com", lands: /\/$/ },
  { email: "head.of.talent@example.com", lands: /\/$/ },
  { email: "ta.manager@example.com", lands: /\/$/ },
  { email: "recruiter@example.com", lands: /\/$/ },
  { email: "coordinator@example.com", lands: /\/$/ },
  { email: "hiring.manager@example.com", lands: /\/$/ },
  { email: "executive@example.com", lands: /\/dashboards\/executive$/ },
  { email: "interviewer", lands: /\/$/ },
];

for (const preset of PRESETS) {
  test(`${preset.email}: every nav link opens and Home fits the role`, async ({ browser }) => {
    const email = preset.email === "interviewer" ? (await seededUsers()).interviewer.email : preset.email;
    const page = await signIn(browser, email);
    await page.goto("/");
    await expect(page).toHaveURL(preset.lands);
    const links = await navLinks(page);
    expect(links.length).toBeGreaterThan(1);
    for (const href of links) {
      expect((await page.request.get(href)).status(), `${email} ${href}`).toBe(200);
    }
    await page.context().close();
  });
}

test("a page the role can't use answers 403 and says who to ask", async ({ browser }) => {
  const page = await signIn(browser, "recruiter@example.com");
  const res = await page.goto("/settings/roles");
  expect(res?.status()).toBe(403);
  await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toBeVisible();
  await expect(page.getByText(/Your role \(Recruiter\) doesn't include it/)).toBeVisible();
  await expect(page.getByText(/To get access, ask/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to Home" })).toBeVisible();
  await page.context().close();
});
