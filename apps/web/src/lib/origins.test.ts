import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  assertOrigins, candidateBasePath, classifyRequest, decidePublicRequest, getOrigins, isPublicPath,
  jobPublicUrl, normalizeAssetPrefix, parseOrigin, publicPath, publicUrl, staffUrl,
} from "./origins";

const SPLIT = { APP_URL: "https://ats.acme.com", PUBLIC_CAREERS_URL: "https://acme.com" };

test("parseOrigin accepts origins and tolerates one trailing slash", () => {
  assert.deepEqual(parseOrigin("APP_URL", "https://ats.acme.com"), { ok: true, origin: "https://ats.acme.com" });
  assert.deepEqual(parseOrigin("APP_URL", "https://ats.acme.com/"), { ok: true, origin: "https://ats.acme.com" });
  assert.deepEqual(parseOrigin("APP_URL", " http://localhost:3000 "), { ok: true, origin: "http://localhost:3000" });
});

test("parseOrigin rejects paths, credentials, queries and other schemes with a clear message", () => {
  for (const bad of ["https://acme.com/careers", "https://u:p@acme.com", "https://acme.com?x=1", "ftp://acme.com", "acme.com", ""]) {
    const parsed = parseOrigin("PUBLIC_CAREERS_URL", bad);
    assert.equal(parsed.ok, false, bad);
    if (!parsed.ok) assert.match(parsed.error, /PUBLIC_CAREERS_URL/);
  }
  const path = parseOrigin("PUBLIC_CAREERS_URL", "https://acme.com/careers");
  assert.ok(!path.ok && /no path/.test(path.error) && /added by PennyATS/.test(path.error));
});

test("with only APP_URL both origins are the same and nothing is split", () => {
  const origins = getOrigins({ APP_URL: "https://ats.acme.com/" });
  assert.equal(origins.staff, "https://ats.acme.com");
  assert.equal(origins.public, "https://ats.acme.com");
  assert.equal(origins.split, false);
  assert.deepEqual(origins.errors, []);
});

test("PUBLIC_CAREERS_URL equal to APP_URL is not a split", () => {
  assert.equal(getOrigins({ APP_URL: "https://a.com", PUBLIC_CAREERS_URL: "https://a.com/" }).split, false);
});

test("two origins are split", () => {
  const origins = getOrigins(SPLIT);
  assert.equal(origins.split, true);
  assert.equal(origins.staff, "https://ats.acme.com");
  assert.equal(origins.public, "https://acme.com");
});

test("configuration errors are collected and assertOrigins throws one readable error", () => {
  assert.match(getOrigins({ PUBLIC_CAREERS_URL: "https://acme.com" }).errors.join(" "), /APP_URL is not/);
  assert.match(getOrigins({ APP_URL: "https://ats.acme.com", PUBLIC_CAREERS_URL: "nope" }).errors.join(" "), /full URL/);
  assert.match(getOrigins({ APP_URL: "http://a.com", PUBLIC_CAREERS_URL: "https://a.com" }).errors.join(" "), /same host/);
  assert.throws(() => assertOrigins({ APP_URL: "https://a.com/x" }), /Invalid origin configuration/);
  assert.doesNotThrow(() => assertOrigins({}));
});

test("plain http in production warns unless it is a local address", () => {
  assert.equal(getOrigins({ APP_URL: "http://ats.acme.com", NODE_ENV: "production" }).warnings.length, 1);
  assert.equal(getOrigins({ APP_URL: "http://127.0.0.1:3100", NODE_ENV: "production" }).warnings.length, 0);
  assert.equal(getOrigins({ APP_URL: "http://ats.acme.com", NODE_ENV: "development" }).warnings.length, 0);
});

test("staffUrl and publicUrl choose the origin by who opens the link", () => {
  assert.equal(staffUrl("/invite/abc", SPLIT), "https://ats.acme.com/invite/abc");
  assert.equal(staffUrl("reset/abc", SPLIT), "https://ats.acme.com/reset/abc");
  assert.equal(publicUrl("/careers/eng", SPLIT), "https://acme.com/careers/eng");
  assert.equal(jobPublicUrl("eng", SPLIT), "https://acme.com/careers/eng");
});

test("candidate token pages move under /careers only when the origins are split", () => {
  assert.equal(publicUrl("/book/tok", SPLIT), "https://acme.com/careers/book/tok");
  assert.equal(publicUrl("/availability/tok", SPLIT), "https://acme.com/careers/availability/tok");
  assert.equal(publicUrl("/verify-email/tok", SPLIT), "https://acme.com/careers/verify-email/tok");
  // Single origin: identical to before, so links already sent still work.
  const single = { APP_URL: "https://ats.acme.com" };
  assert.equal(publicUrl("/book/tok", single), "https://ats.acme.com/book/tok");
  assert.equal(publicUrl("/careers/eng", single), "https://ats.acme.com/careers/eng");
  assert.equal(publicPath("/book/x", false), "/book/x");
  assert.equal(candidateBasePath("/careers/book/x"), "/careers");
  assert.equal(candidateBasePath("/book/x"), "");
});

test("a host smuggled into a path is refused", () => {
  assert.throws(() => publicUrl("https://evil.example/x", SPLIT));
  assert.throws(() => staffUrl("//evil.example/x", SPLIT));
});

const origins = getOrigins(SPLIT);

test("a request is public when Host or X-Forwarded-Host names the public host", () => {
  assert.equal(classifyRequest({ host: "acme.com" }, origins), "public");
  assert.equal(classifyRequest({ host: "ats.acme.com", forwardedHost: "acme.com" }, origins), "public");
  assert.equal(classifyRequest({ host: "acme.com", forwardedHost: "ats.acme.com" }, origins), "public");
});

test("a request is staff when a host header names the staff host and none names the public host", () => {
  assert.equal(classifyRequest({ host: "ats.acme.com" }, origins), "staff");
  assert.equal(classifyRequest({ host: "ats.acme.com", forwardedHost: "ats.acme.com" }, origins), "staff");
  assert.equal(classifyRequest({ host: "ATS.ACME.COM" }, origins), "staff");
  // A proxy that rewrites Host to its upstream address and names the real host in X-Forwarded-Host.
  assert.equal(classifyRequest({ host: "127.0.0.1:3000", forwardedHost: "ats.acme.com" }, origins), "staff");
  assert.equal(classifyRequest({ host: "127.0.0.1:3000", forwardedHost: "acme.com" }, origins), "public");
});

test("an unknown host fails closed to the public rules", () => {
  assert.equal(classifyRequest({ host: "internal:3000" }, origins), "public");
  assert.equal(classifyRequest({}, origins), "public");
});

test("a single-origin install never classifies requests", () => {
  assert.equal(classifyRequest({ host: "anything" }, getOrigins({ APP_URL: "https://a.com" })), "single");
  assert.equal(classifyRequest({ host: "anything" }, getOrigins({})), "single");
});

test("ports are part of the host", () => {
  const local = getOrigins({ APP_URL: "http://ats.acme.test:3200", PUBLIC_CAREERS_URL: "http://acme.test:3300" });
  assert.equal(classifyRequest({ host: "acme.test:3300" }, local), "public");
  assert.equal(classifyRequest({ host: "ats.acme.test:3200" }, local), "staff");
  assert.equal(classifyRequest({ host: "acme.test:3200" }, local), "public");
});

const decide = (method: string, pathname: string, origin: string | null = null) =>
  decidePublicRequest({ method, pathname, origin, publicOrigin: "https://acme.com", assetPrefix: "/careers-assets" });

test("the public origin serves the careers allowlist", () => {
  for (const p of ["/careers", "/careers/senior-engineer", "/careers/branding/logo", "/careers/sitemap.xml", "/careers/book/tok", "/robots.txt", "/_next/static/chunks/a.js", "/careers-assets/_next/static/chunks/a.js"]) {
    assert.deepEqual(decide("GET", p), { action: "allow" }, p);
  }
  assert.deepEqual(decide("GET", "/"), { action: "redirect", location: "/careers" });
});

test("the public origin answers 404 for staff routes, the API, and look-alike paths", () => {
  for (const p of ["/login", "/jobs", "/admin", "/settings/users", "/api/v1/jobs", "/api/reports/x", "/book/tok", "/availability/tok", "/invite/x", "/reset/x", "/careersX", "/careers-assets/secret", "/careers-assets", "/_next/data/x.json", "/_next/image", "/setup"]) {
    const decision = decide("GET", p);
    assert.equal(decision.action, "deny", p);
    if (decision.action === "deny") assert.equal(decision.status, 404, p);
  }
});

test("probe endpoints answer on any host", () => {
  for (const p of ["/api/health", "/api/live", "/api/ready"]) assert.deepEqual(decide("GET", p), { action: "allow" }, p);
});

test("writes on the public origin must come from the public origin", () => {
  assert.deepEqual(decide("POST", "/careers/eng", "https://acme.com"), { action: "allow" });
  for (const origin of [null, "https://evil.example", "https://ats.acme.com", "null", "http://acme.com"]) {
    const decision = decide("POST", "/careers/eng", origin);
    assert.equal(decision.action, "deny", String(origin));
    if (decision.action === "deny") assert.equal(decision.status, 403);
  }
  assert.equal(decide("DELETE", "/careers/eng", null).action, "deny");
  assert.equal(decide("POST", "/login", "https://acme.com").action, "deny");
});

test("normalizeAssetPrefix", () => {
  assert.equal(normalizeAssetPrefix(undefined), "");
  assert.equal(normalizeAssetPrefix("careers-assets/"), "/careers-assets");
  assert.equal(normalizeAssetPrefix("/careers-assets"), "/careers-assets");
});

/** Every page and route in the app, as the URL it answers. Dynamic segments become "x". */
function appRoutes(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      const segment = /^\(.*\)$/.test(name) ? "" : /^\[.*\]$/.test(name) ? "x" : name;
      out.push(...appRoutes(full, segment ? `${base}/${segment}` : base));
    } else if (/^(page|route)\.tsx?$/.test(name)) {
      out.push(base || "/");
    }
  }
  return out;
}

test("route allowlist: the only app routes the public origin serves are careers and robots.txt", () => {
  const routes = appRoutes(path.resolve(__dirname, "../app"));
  assert.ok(routes.length > 50, "found the app's routes");
  const served = routes.filter((route) => isPublicPath(route, "/careers-assets")).sort();
  const expected = routes.filter((route) => route === "/careers" || route.startsWith("/careers/") || route === "/robots.txt").sort();
  assert.deepEqual(served, expected);
  // Staff pages, the whole API, and the legacy token routes are all unreachable there.
  for (const route of routes) {
    if (served.includes(route)) continue;
    assert.equal(decide("GET", route).action === "allow" && !/^\/api\/(health|live|ready)$/.test(route), false, route);
  }
  for (const must of ["/careers", "/careers/x", "/careers/branding/logo", "/careers/funnel/start", "/careers/sitemap.xml", "/robots.txt"]) {
    assert.ok(served.includes(must), `${must} is served`);
  }
  for (const mustNot of ["/login", "/jobs", "/api/v1/jobs", "/book/x", "/availability/x", "/verify-email/x"]) {
    assert.ok(!served.includes(mustNot), `${mustNot} is not served`);
  }
});
