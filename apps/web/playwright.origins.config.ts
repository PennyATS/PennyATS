import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Two-origin scenario (#333): a Caddy stub main site at acme.test forwards only /careers* to PennyATS,
// and the staff app is at ats.acme.test. Run with `pnpm test:integration origins.spec.ts`, which builds
// the app with the careers asset prefix first (scripts/run-origins.mjs).
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error("Set TEST_DATABASE_URL to a disposable local Postgres database ending in _test.");
const database = new URL(testDatabaseUrl);
if (
  !["postgres:", "postgresql:"].includes(database.protocol) ||
  !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) ||
  !decodeURIComponent(database.pathname.slice(1)).endsWith("_test")
) {
  throw new Error("TEST_DATABASE_URL must point to local Postgres and a database ending in _test.");
}

export const STAFF_ORIGIN = "http://ats.acme.test:3200";
export const PUBLIC_ORIGIN = "http://acme.test:3300";
const production = process.env.INTEGRATION_SERVER === "production";
const proxy = process.env.ORIGINS_PROXY === "nginx" ? "nginx" : "caddy";
process.env.DATABASE_URL = testDatabaseUrl;
process.env.AUTH_SECRET ||= "pennyats-integration-test-secret";

export const ORIGINS_ENV = {
  APP_URL: STAFF_ORIGIN,
  PUBLIC_CAREERS_URL: PUBLIC_ORIGIN,
  CAREERS_ASSET_PREFIX: "/careers-assets",
  PENNYATS_DIST_DIR: ".next-origins",
};

export default defineConfig({
  testDir: "./tests/integration",
  testMatch: "origins.spec.ts",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: process.env.CI ? [["github"], ["junit", { outputFile: "test-results/junit-origins.xml" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      // Resolve the two test hostnames to this machine without touching /etc/hosts.
      args: ["--host-resolver-rules=MAP acme.test 127.0.0.1, MAP ats.acme.test 127.0.0.1"],
    },
  },
  webServer: [
    {
      command: production ? "pnpm exec next start -p 3200" : "pnpm exec next dev -p 3200",
      url: "http://127.0.0.1:3200/api/live",
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: testDatabaseUrl,
        APP_DATABASE_URL: process.env.APP_DATABASE_URL ?? "",
        ...ORIGINS_ENV,
        AI_PROVIDER: "",
        AI_API_KEY: "",
        AUTH_SECRET: process.env.AUTH_SECRET,
        SMTP_HOST: "",
        WEBHOOK_RETRY_BASE_MS: "300",
      },
    },
    {
      // The stub main site: Caddy by default, Nginx with ORIGINS_PROXY=nginx. Both forward only /careers*.
      command: proxy === "nginx"
        ? `${process.env.NGINX_BIN ?? "nginx"} -e stderr -c ${path.resolve("tests/origins/nginx.conf")}`
        : `${process.env.CADDY_BIN ?? "caddy"} run --config tests/origins/Caddyfile --adapter caddyfile`,
      url: "http://127.0.0.1:3300/",
      timeout: 30_000,
      reuseExistingServer: false,
    },
  ],
});
