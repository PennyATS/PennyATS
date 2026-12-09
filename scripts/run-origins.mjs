// Two-origin scenario (#333): build with the careers asset prefix, then run the Caddy-fronted tests.
// Expects the same environment as scripts/run-integration.mjs (database already migrated and seeded).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const env = {
  ...process.env,
  APP_URL: "http://ats.acme.test:3200",
  PUBLIC_CAREERS_URL: "http://acme.test:3300",
  CAREERS_ASSET_PREFIX: "/careers-assets",
};

const steps = [
  // The asset prefix and the allowed form origin are fixed at build time, so this rebuilds .next. Run it after the
  // main suite (scripts/run-integration.mjs does); the main suite needs the build without the prefix.
  ...(process.env.INTEGRATION_SERVER === "production" ? [["--filter", "@pennyats/web", "build"]] : []),
];
// One run per stub main site. CI sets ORIGINS_PROXIES=caddy,nginx; the default is Caddy.
for (const proxy of (process.env.ORIGINS_PROXIES ?? "caddy").split(",").map((p) => p.trim()).filter(Boolean)) {
  steps.push({ proxy, args: ["--filter", "@pennyats/web", "exec", "playwright", "test", "-c", "playwright.origins.config.ts"] });
}
for (const step of steps) {
  const args = Array.isArray(step) ? step : step.args;
  console.log(Array.isArray(step) ? "origins: build" : `origins: tests behind ${step.proxy}`);
  const result = spawnSync(pnpm, args, { cwd: root, env: Array.isArray(step) ? env : { ...env, ORIGINS_PROXY: step.proxy }, stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
