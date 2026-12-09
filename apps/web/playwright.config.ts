import { defineConfig, devices } from "@playwright/test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error("Set TEST_DATABASE_URL to a disposable local Postgres database ending in _test.");
}

const database = new URL(testDatabaseUrl);
if (
  !["postgres:", "postgresql:"].includes(database.protocol) ||
  !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) ||
  !decodeURIComponent(database.pathname.slice(1)).endsWith("_test")
) {
  throw new Error("TEST_DATABASE_URL must point to local Postgres and a database ending in _test.");
}

const baseURL = "http://127.0.0.1:3100";
// CI sets INTEGRATION_SERVER=production: scripts/run-integration.mjs builds the app first and the
// suite runs against `next start`, which is what self-hosters run (#230). `next dev` leaks heap with
// every request and restarts itself, dropping in-flight requests. Default stays dev for quick local runs.
const production = process.env.INTEGRATION_SERVER === "production";
process.env.DATABASE_URL = testDatabaseUrl;
// Tests seal webhook secrets the server must open, so both sides use the same AUTH_SECRET.
process.env.AUTH_SECRET ||= "pennyats-integration-test-secret";

// Wall-clock benchmarks never gate a merge (#304): they live in *.benchmark.spec.ts, are skipped by the
// normal run, and run in their own non-required CI job with PLAYWRIGHT_BENCHMARK=1.
const benchmark = process.env.PLAYWRIGHT_BENCHMARK === "1";

export default defineConfig({
  testDir: "./tests/integration",
  ...(benchmark ? { testMatch: "**/*.benchmark.spec.ts" } : { testIgnore: ["**/*.benchmark.spec.ts", "**/origins.spec.ts"] }),
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  // CI retries a failed test twice so one timing blip doesn't sink the run; a test that needs the retry is
  // reported as flaky, and traces from failed attempts are kept (#304). Benchmarks never retry.
  retries: process.env.CI && !benchmark ? 2 : 0,
  workers: 1,
  // CI also writes JUnit so the security suite's results can be published (#121).
  reporter: process.env.CI ? [["github"], ["junit", { outputFile: "test-results/junit.xml" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: production ? "pnpm exec next start -p 3100" : "pnpm exec next dev -p 3100",
    url: `${baseURL}/login`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: testDatabaseUrl,
      // Set by scripts/run-integration.mjs: the app connects as the restricted role (#119).
      APP_DATABASE_URL: process.env.APP_DATABASE_URL ?? "",
      APP_URL: baseURL,
      AI_PROVIDER: "",
      AI_API_KEY: "",
      AUTH_SECRET: process.env.AUTH_SECRET,
      EEO_COLLECTION_ENABLED: "true",
      // Never send real mail from tests, even if the local .env configures SMTP.
      SMTP_HOST: "",
      // Retry failed webhook deliveries after 300ms instead of 30s.
      WEBHOOK_RETRY_BASE_MS: "300",
    },
  },
});
