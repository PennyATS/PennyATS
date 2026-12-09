import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// The .env file lives at the repo root, but Next only reads env files from apps/web.
// Load the root file too. Variables already set in the environment win.
const rootEnv = path.resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// Baseline security headers on every response (#121, docs/threat-model.md).
// The per-request nonce CSP and HSTS (which follows the origin that answered, #333) live in src/middleware.ts (#157).
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

// Build-time. With a prefix such as /careers-assets, pages load their JS and CSS from
// /careers-assets/_next/static/..., so a main site that forwards only /careers* never collides
// with its own /_next routes (#333). Leave unset for a single origin.
const rawPrefix = (process.env.CAREERS_ASSET_PREFIX ?? "").trim().replace(/\/+$/, "");
const assetPrefix = rawPrefix && !rawPrefix.startsWith("/") ? `/${rawPrefix}` : rawPrefix;

// Hosts whose browsers may post server actions here. Next compares Origin with Host or
// X-Forwarded-Host; naming the public host keeps the apply form working behind a proxy that
// rewrites Host.
const publicHost = (() => {
  try {
    return process.env.PUBLIC_CAREERS_URL ? new URL(process.env.PUBLIC_CAREERS_URL).host : null;
  } catch {
    return null;
  }
})();

const config: NextConfig = {
  poweredByHeader: false,
  // Test only: the two-origin scenario builds with a different asset prefix into its own directory (#333).
  ...(process.env.PENNYATS_DIST_DIR ? { distDir: process.env.PENNYATS_DIST_DIR } : {}),
  ...(assetPrefix ? { assetPrefix } : {}),
  // Candidate token pages and their data endpoint are also reachable under /careers, the one path a
  // main site forwards (#333). The real routes stay where they are so links already sent keep working.
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/careers/book/:token/slots", destination: "/api/book/:token/slots" },
        { source: "/careers/book/:path*", destination: "/book/:path*" },
        { source: "/careers/availability/:path*", destination: "/availability/:path*" },
        { source: "/careers/verify-email/:path*", destination: "/verify-email/:path*" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Standalone output is for the Docker image only (docker/Dockerfile sets this variable).
  // Building it creates symlinks, which fail on Windows without Developer Mode.
  output: process.env.PENNYATS_STANDALONE === "1" ? "standalone" : undefined,
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  transpilePackages: ["@pennyats/db", "@pennyats/ai", "@pennyats/integrity", "@pennyats/redact", "@pennyats/schema"],
  experimental: {
    // Resume uploads go through server actions; the default limit is 1 MB.
    serverActions: { bodySizeLimit: "6mb", ...(publicHost ? { allowedOrigins: [publicHost] } : {}) },
    // `forbidden()` and app/forbidden.tsx: a 403 "You don't have access" page (#105).
    authInterrupts: true,
  },
};

export default config;
