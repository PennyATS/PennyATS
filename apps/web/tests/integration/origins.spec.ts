// Two-origin scenario (#333). A Caddy stub "main site" at acme.test forwards only /careers* to PennyATS;
// the staff app is at ats.acme.test. Everything the docs promise for that setup is proven here:
// docs/careers.md only describes configurations these tests exercise.
//
// Run: pnpm test:integration origins.spec.ts (builds with CAREERS_ASSET_PREFIX, then uses
// playwright.origins.config.ts). Needs Caddy on PATH or CADDY_BIN.
import { randomUUID } from "node:crypto";
import http from "node:http";
import { and, eq } from "drizzle-orm";
import { applications, candidates, createDb, jobs } from "@pennyats/db";
import { expect, test } from "./fixtures";

const db = createDb(process.env.TEST_DATABASE_URL);

const STAFF = "http://ats.acme.test:3200";
const PUBLIC = "http://acme.test:3300";
const STAFF_HOST = "ats.acme.test:3200";
const PUBLIC_HOST = "acme.test:3300";
const JOB_SLUG = "senior-software-engineer";

type Raw = { status: number; headers: http.IncomingHttpHeaders; body: string };

/** A request straight to the app (127.0.0.1:3200) with the headers a proxy would send. */
function raw(path: string, headers: Record<string, string>, method = "GET", body?: string, port = 3200): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method, headers: body ? { "content-length": String(Buffer.byteLength(body)), ...headers } : headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const asPublic = (path: string, extra: Record<string, string> = {}, method = "GET", body?: string) =>
  raw(path, { host: PUBLIC_HOST, ...extra }, method, body);
/** A request through the Caddy stub (the main site) or the careless proxy. Node cannot resolve acme.test, so it connects to localhost and names the host. */
const viaProxy = (path: string, port = 3300, host = PUBLIC_HOST) => raw(path, { host }, "GET", undefined, port);
const asStaff = (path: string, extra: Record<string, string> = {}) => raw(path, { host: STAFF_HOST, ...extra });

async function openJob() {
  const [job] = await db.select({ id: jobs.id, slug: jobs.slug, title: jobs.title }).from(jobs).where(eq(jobs.slug, JOB_SLUG));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");
  return job;
}

test.describe("careers on the main site, ATS on its own host", () => {
  test("a candidate browses, opens a job, and applies through the forwarding proxy", async ({ page, context }) => {
    const job = await openJob();
    const responses: { url: string; status: number; setCookie: string | undefined }[] = [];
    page.on("response", async (response) => {
      responses.push({ url: response.url(), status: response.status(), setCookie: (await response.allHeaders())["set-cookie"] });
    });

    await page.goto(`${PUBLIC}/careers`);
    await expect(page.getByRole("heading", { name: "Open roles", level: 1 })).toBeVisible();
    // Links stay on the main site, with no hostname baked in.
    await expect(page.getByRole("link", { name: job.title })).toHaveAttribute("href", `/careers/${job.slug}`);
    await page.getByRole("link", { name: job.title }).click();
    await expect(page).toHaveURL(`${PUBLIC}/careers/${job.slug}`);
    await expect(page.getByRole("heading", { name: job.title, level: 1 })).toBeVisible();

    // JobPosting data and the canonical tag use the public origin, never the staff host.
    const jsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent()) ?? "{}");
    expect(jsonLd["@type"]).toBe("JobPosting");
    expect(jsonLd.url).toBe(`${PUBLIC}/careers/${job.slug}`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${PUBLIC}/careers/${job.slug}`);

    const suffix = randomUUID().slice(0, 8);
    const email = `origins-${suffix}@example.com`;
    await page.getByLabel("Full name").fill(`Origins Candidate ${suffix}`);
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Submit application" }).click();
    await expect(page.getByRole("heading", { name: "Application received", level: 3 })).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(`${PUBLIC}/careers/${job.slug}`);

    const [candidate] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, email));
    expect(candidate).toBeTruthy();
    const [application] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.candidateId, candidate.id), eq(applications.jobId, job.id)));
    expect(application).toBeTruthy();

    // The apply-start counter posted to /careers/funnel/start through the proxy, and was accepted.
    expect(responses.find((r) => r.url === `${PUBLIC}/careers/funnel/start`)?.status).toBe(200);

    // No cookie of any kind is set while a candidate uses the public origin.
    expect(responses.filter((r) => r.setCookie), "responses that set a cookie").toEqual([]);
    expect((await context.cookies()).filter((c) => c.domain.includes("acme.test"))).toEqual([]);
  });

  test("careers assets load from the prefix, and the main site keeps its own /_next and /api", async ({ page }) => {
    const urls: string[] = [];
    page.on("response", (response) => urls.push(response.url()));
    await page.goto(`${PUBLIC}/careers`);
    await page.waitForLoadState("networkidle");

    const assets = urls.filter((url) => /\.(js|css)(\?|$)/.test(url));
    expect(assets.length, "careers page loads scripts and styles").toBeGreaterThan(0);
    for (const url of assets) {
      expect(url.startsWith(`${PUBLIC}/careers-assets/_next/static/`), url).toBe(true);
      const response = await viaProxy(new URL(url).pathname);
      expect(response.status, url).toBe(200);
      expect(response.body, url).not.toContain("main-site");
    }
    // The hydrated form is interactive, so the prefixed JavaScript really ran.
    await page.goto(`${PUBLIC}/careers/${JOB_SLUG}`);
    await page.getByLabel("Full name").fill("Hydration check");
    await expect(page.getByLabel("Full name")).toHaveValue("Hydration check");

    // Paths the main site owns never reach PennyATS.
    expect((await viaProxy("/_next/static/chunks/site.js")).body).toBe("main-site _next");
    expect((await viaProxy("/api/v1/jobs")).body).toBe("main-site api");
    expect((await viaProxy("/")).body).toBe("main-site home");
  });

  test("the public origin answers 404 for everything but careers, however it is reached", async () => {
    for (const path of ["/login", "/jobs", "/admin", "/settings/users", "/candidates", "/api/v1/jobs", "/api/reports/funnel", "/api/palette/candidates", "/book/abc", "/availability/abc", "/setup", "/invite/abc", "/reset/abc"]) {
      const response = await asPublic(path);
      expect(response.status, `${path} on the public host`).toBe(404);
      expect(response.headers["set-cookie"], path).toBeUndefined();
    }
    for (const path of ["/careers", `/careers/${JOB_SLUG}`, "/careers/branding/logo", "/robots.txt", "/careers/sitemap.xml"]) {
      expect([200, 404], path).toContain((await asPublic(path)).status);
    }
    expect((await asPublic("/careers")).status).toBe(200);
    expect((await asPublic("/")).status).toBe(308);
    expect((await asPublic("/")).headers.location).toBe(`${PUBLIC}/careers`);

    // A client-supplied X-Forwarded-Host cannot turn a public request into a staff one.
    expect((await asPublic("/login", { "x-forwarded-host": STAFF_HOST })).status).toBe(404);
    expect((await asPublic("/api/v1/jobs", { "x-forwarded-host": STAFF_HOST })).status).toBe(404);

    // A proxy that rewrites Host but sets X-Forwarded-Host is identified by the forwarded name.
    expect((await raw("/login", { host: "127.0.0.1:3200", "x-forwarded-host": PUBLIC_HOST })).status).toBe(404);
    expect((await raw("/careers", { host: "127.0.0.1:3200", "x-forwarded-host": PUBLIC_HOST })).status).toBe(200);
    expect((await raw("/login", { host: "127.0.0.1:3200", "x-forwarded-host": STAFF_HOST })).status).toBe(200);
    // An unrecognised host fails closed.
    expect((await raw("/login", { host: "127.0.0.1:3200" })).status).toBe(404);
    expect((await raw("/login", { host: "evil.example" })).status).toBe(404);

    // Probes work on any host, and reveal nothing.
    expect((await raw("/api/live", { host: "127.0.0.1:3200" })).status).toBe(200);

    // A careless proxy that forwards every path still cannot expose the app (proxy :3301 keeps Host).
    for (const path of ["/login", "/jobs", "/api/v1/jobs", "/admin"]) {
      expect((await viaProxy(path, 3301, "acme.test:3301")).status, path).toBe(404);
    }
    expect((await viaProxy("/careers", 3301, "acme.test:3301")).status).toBe(200);
  });

  test("cross-site writes to the public origin are refused", async () => {
    const job = await openJob();
    const json = { "content-type": "application/json" };
    const body = JSON.stringify({ jobId: job.id, kind: "start" });
    for (const origin of ["https://evil.example", "http://ats.acme.test:3200", "null"]) {
      expect((await asPublic("/careers/funnel/start", { ...json, origin }, "POST", body)).status, origin).toBe(403);
    }
    expect((await asPublic("/careers/funnel/start", json, "POST", body)).status, "no Origin header").toBe(403);
    expect((await asPublic("/careers/funnel/start", { ...json, origin: PUBLIC }, "POST", body)).status).toBe(200);
    // The apply form is a server action posted to the job page: same rule.
    const action = { "next-action": "0".repeat(40), "content-type": "text/plain;charset=UTF-8" };
    expect((await asPublic(`/careers/${JOB_SLUG}`, { ...action, origin: "https://evil.example" }, "POST", "[]")).status).toBe(403);
  });

  test("indexing: staff host is noindex with a disallow-all robots.txt, public host publishes a sitemap", async () => {
    const staffRobots = await asStaff("/robots.txt");
    expect(staffRobots.body).toContain("Disallow: /");
    expect(staffRobots.body).not.toContain("Allow: /careers");
    expect(staffRobots.headers["x-robots-tag"]).toContain("noindex");
    expect((await asStaff("/login")).headers["x-robots-tag"]).toContain("noindex");
    expect((await asStaff(`/careers/${JOB_SLUG}`)).headers["x-robots-tag"]).toContain("noindex");

    const publicRobots = await asPublic("/robots.txt");
    expect(publicRobots.body).toContain("Allow: /careers");
    expect(publicRobots.body).toContain(`Sitemap: ${PUBLIC}/careers/sitemap.xml`);
    expect(publicRobots.headers["x-robots-tag"]).toBeUndefined();

    // Through the proxy, the main site serves the sitemap at /careers/sitemap.xml.
    const response = await viaProxy("/careers/sitemap.xml");
    expect(response.status).toBe(200);
    const xml = response.body;
    const open = await db.select({ slug: jobs.slug }).from(jobs).where(and(eq(jobs.status, "open"), eq(jobs.confidential, false)));
    const listed = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort();
    expect(listed).toEqual([`${PUBLIC}/careers`, ...open.map((j) => `${PUBLIC}/careers/${j.slug}`)].sort());
    const hidden = await db.select({ slug: jobs.slug }).from(jobs).where(eq(jobs.confidential, true));
    for (const job of hidden) expect(xml).not.toContain(job.slug);
  });

  test("staff links point at the staff host, the session cookie stays there, and the public host ignores it", async ({ page, context }) => {
    await page.goto(`${STAFF}/login`);
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    // Host-only cookie: no Domain attribute, so it is never sent to acme.test.
    const session = (await context.cookies(STAFF)).find((c) => c.httpOnly);
    expect(session, "session cookie").toBeTruthy();
    expect(session!.domain).toBe("ats.acme.test");
    expect(await context.cookies(PUBLIC)).toEqual([]);

    // The public host never accepts it, even if a proxy forwards it: no session, no staff page, no Set-Cookie.
    const cookie = `${session!.name}=${session!.value}`;
    for (const path of ["/jobs", "/api/v1/jobs", "/settings/users"]) {
      const response = await asPublic(path, { cookie });
      expect(response.status, path).toBe(404);
    }
    const careers = await asPublic("/careers", { cookie });
    expect(careers.status).toBe(200);
    expect(careers.headers["set-cookie"]).toBeUndefined();
    // The same cookie on the staff host still works.
    expect((await asStaff("/jobs", { cookie })).status).toBe(200);

    // Invite and reset links are built from APP_URL.
    await page.goto(`${STAFF}/settings/users`);
    const invitee = `invitee-${randomUUID().slice(0, 8)}@example.com`;
    await page.getByLabel("Email").fill(invitee);
    await page.getByRole("button", { name: "Send or create invite" }).click();
    await expect(page.getByText(`${STAFF}/invite/`)).toBeVisible();
    await expect(page.getByText(`${PUBLIC}/invite/`)).toHaveCount(0);

    await page.goto(`${STAFF}/settings/users`);
    await page.getByRole("button", { name: "Send or create reset link" }).first().click();
    await expect(page.getByText(`${STAFF}/reset/`)).toBeVisible();

    // The job board link on a job page goes to the public origin.
    const job = await openJob();
    await page.goto(`${STAFF}/jobs/${job.id}`);
    await expect(page.getByRole("link", { name: /Job board/ })).toHaveAttribute("href", `${PUBLIC}/careers/${job.slug}`);

    // The domain check page shows both origins and the sample posting URL.
    await page.goto(`${STAFF}/settings/domain`);
    await expect(page.getByRole("heading", { name: "Domain check", level: 1 })).toBeVisible();
    await expect(page.getByText(STAFF, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(PUBLIC, { exact: false }).first()).toBeVisible();
    await expect(page.getByText(new RegExp(`^${PUBLIC}/careers/[a-z0-9-]+$`))).toBeVisible();
    await expect(page.getByText(/Two origins/)).toBeVisible();
  });

  test("a candidate scheduling link uses the public origin and works through the proxy", async ({ page }) => {
    const job = await openJob();
    const [target] = await db
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(eq(applications.jobId, job.id), eq(applications.status, "active")))
      .limit(1);
    expect(target, "an active application on the seeded job").toBeTruthy();

    await page.goto(`${STAFF}/login`);
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    await page.goto(`${STAFF}/candidates/${target.candidateId}`);
    await page.getByRole("button", { name: /availability/i }).first().click();
    const link = await page.getByLabel("Availability link").inputValue();
    expect(link.startsWith(`${PUBLIC}/careers/availability/`), link).toBe(true);

    // The candidate opens it on the main site: it renders there, with no staff chrome.
    const candidatePage = await page.context().newPage();
    await candidatePage.goto(link);
    await expect(candidatePage).toHaveURL(link);
    await expect(candidatePage.getByText(/availability/i).first()).toBeVisible();
    await expect(candidatePage.getByRole("link", { name: /Settings|Jobs/ })).toHaveCount(0);

    // The root-level route is not reachable on the public host; only the /careers one is.
    const token = link.split("/").pop()!;
    expect((await asPublic(`/availability/${token}`)).status).toBe(404);
    expect((await viaProxy(`/careers/availability/${token}`)).status).toBe(200);
    expect((await viaProxy("/careers/availability/not-a-real-token")).status).toBe(404);
  });
});
