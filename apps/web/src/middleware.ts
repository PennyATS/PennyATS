import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ORIGIN_KIND_HEADER, classifyRequest, decidePublicRequest, getOrigins, isProbePath, normalizeAssetPrefix } from "@/lib/origins";

// Next.js reads the request CSP to nonce its own inline hydration scripts.
// Keep the static baseline headers in next.config.ts; this policy and the origin rules vary by request.
export function middleware(request: NextRequest) {
  const origins = getOrigins();
  const { pathname } = request.nextUrl;
  const kind = classifyRequest(
    { host: request.headers.get("host"), forwardedHost: request.headers.get("x-forwarded-host") },
    origins,
  );

  // Public origin (#333): only the careers allowlist is served, and writes must come from this site.
  if (kind === "public" && origins.public) {
    const assetPrefix = normalizeAssetPrefix(process.env.CAREERS_ASSET_PREFIX);
    const decision = decidePublicRequest({
      method: request.method,
      pathname,
      origin: request.headers.get("origin"),
      publicOrigin: origins.public,
      assetPrefix,
    });
    if (decision.action === "redirect") {
      return withHeaders(NextResponse.redirect(new URL(decision.location, origins.public), 308), kind, origins.public);
    }
    if (decision.action === "deny") {
      return withHeaders(new NextResponse("Not found", { status: decision.status, headers: { "Content-Type": "text/plain" } }), kind, origins.public);
    }
  }

  const headers = new Headers(request.headers);
  headers.set(ORIGIN_KIND_HEADER, kind);
  // The staff session cookie is never read on the public origin, even if a proxy forwards it.
  if (kind === "public") headers.delete("cookie");

  if (pathname.startsWith("/api/") || isProbePath(pathname) || pathname.includes("/_next/static/")) {
    return withHeaders(NextResponse.next({ request: { headers } }), kind, origins.public);
  }

  const nonce = crypto.randomUUID();
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    // React components use style props and Tailwind injects styles in development.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${process.env.NODE_ENV === "development" ? " ws: wss:" : ""}`,
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return withHeaders(response, kind, origins.public);
}

/** Response headers that depend on which origin answered. */
function withHeaders(response: NextResponse, kind: "public" | "staff" | "single", publicOrigin: string | null) {
  const origins = getOrigins();
  // HSTS follows the origin that answered. The public origin may be a path on someone's main
  // site, so it never asks browsers to pin every subdomain.
  const origin = kind === "public" ? publicOrigin : origins.staff;
  if (origin?.startsWith("https://")) {
    response.headers.set("Strict-Transport-Security", kind === "public" ? "max-age=31536000" : "max-age=31536000; includeSubDomains");
  }
  response.headers.set("X-Content-Type-Options", "nosniff");
  // Staff pages are never indexed; with two origins the staff host is also told so in robots.txt.
  if (kind === "staff") response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image/|favicon.ico).*)"],
};
