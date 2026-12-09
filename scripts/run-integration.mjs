import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  console.error("Set TEST_DATABASE_URL to a disposable local Postgres database ending in _test.");
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(testDatabaseUrl);
} catch {
  console.error("TEST_DATABASE_URL must be a valid Postgres URL.");
  process.exit(1);
}

const databaseName = decodeURIComponent(parsed.pathname.slice(1));
if (
  !["postgres:", "postgresql:"].includes(parsed.protocol) ||
  !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) ||
  !databaseName.endsWith("_test")
) {
  console.error("TEST_DATABASE_URL must point to local Postgres and a database ending in _test.");
  process.exit(1);
}

// The app runs as a restricted role so row-level security applies to every test (#119).
const appPassword = "pennyats-app-test";
const appUrl = new URL(testDatabaseUrl);
appUrl.username = "pennyats_app";
appUrl.password = appPassword;

const env = {
  ...process.env,
  APP_DB_PASSWORD: appPassword,
  APP_DATABASE_URL: appUrl.toString(),
  DATABASE_URL: testDatabaseUrl,
  APP_URL: "http://127.0.0.1:3100",
  AI_PROVIDER: "",
  AI_API_KEY: "",
};
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const requestedSpecs = process.argv.slice(2).filter((arg) => arg !== "--");
// The two-origin scenario (#333) needs its own build and server setup, so it has its own runner.
const originsRequested = requestedSpecs.some((spec) => spec.includes("origins"));
const mainSpecs = requestedSpecs.filter((spec) => !spec.includes("origins"));
const runMain = requestedSpecs.length === 0 || mainSpecs.length > 0;
const runOrigins = requestedSpecs.length === 0 || originsRequested;

const production = process.env.INTEGRATION_SERVER === "production";

for (const args of [
  // Upgrade path for the role presets migration (#95), in its own throwaway database.
  ["--filter", "@pennyats/db", "exec", "tsx", "src/check-role-migration.ts"],
  ["db:migrate"],
  ["db:seed"],
  ["db:app-role"],
  // The browser suite runs against `next start`, so build with the same environment first (#230).
  ...(production && runMain ? [["--filter", "@pennyats/web", "build"]] : []),
  ...(runMain ? [["--filter", "@pennyats/web", "test:integration", ...mainSpecs]] : []),
]) {
  const result = spawnSync(pnpm, args, {
    cwd: root,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (runOrigins) {
  const result = spawnSync(process.execPath, ["scripts/run-origins.mjs"], { cwd: root, env, stdio: "inherit" });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
