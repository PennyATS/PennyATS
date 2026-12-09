/**
 * Public and staff origins (#333). Pure: no Next.js, database, or Node imports, so the middleware
 * (edge runtime), server code, scripts, and unit tests all share it.
 *
 * `APP_URL` is the staff origin: the signed-in app and API. `PUBLIC_CAREERS_URL` is the public
 * origin: careers pages, the apply flow, and candidate token pages. It defaults to `APP_URL`, so an
 * install that sets only `APP_URL` behaves exactly as before (one origin, `split` false).
 *
 * Every absolute URL goes through `staffUrl` or `publicUrl`. Which one is a decision about the
 * reader, not the page: a link a candidate opens is public, a link staff open is staff.
 */

type Env = Record<string, string | undefined>;

export type Origins = {
  /** Staff origin (APP_URL) with no trailing slash, or null when unset or invalid. */
  staff: string | null;
  /** Public origin (PUBLIC_CAREERS_URL, else APP_URL), or null when neither is usable. */
  public: string | null;
  /** True when the two origins differ. Host enforcement only applies then. */
  split: boolean;
  /** Fatal configuration problems; startup refuses to run with any. */
  errors: string[];
  /** Things that work but are probably a mistake (for example plain http in production). */
  warnings: string[];
};

export type ParsedOrigin = { ok: true; origin: string } | { ok: false; error: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Validate one origin variable. A single trailing slash is tolerated; any other path is not. */
export function parseOrigin(name: string, raw: string): ParsedOrigin {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: `${name} must be a full URL such as https://ats.example.com (got "${value}").` };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, error: `${name} must start with https:// (or http:// for local testing), not ${url.protocol}//.` };
  }
  if (url.username || url.password) {
    return { ok: false, error: `${name} must not contain a username or password.` };
  }
  if (url.search || url.hash) {
    return { ok: false, error: `${name} must not contain a query string or fragment.` };
  }
  if (url.pathname !== "/") {
    return {
      ok: false,
      error: `${name} must be an origin with no path (got "${url.pathname}"). Use https://example.com, not https://example.com${url.pathname}. Paths such as /careers are added by PennyATS.`,
    };
  }
  return { ok: true, origin: url.origin };
}

/** Read and validate both origins. Never throws; callers decide what to do with `errors`. */
export function getOrigins(env: Env = process.env): Origins {
  const errors: string[] = [];
  const warnings: string[] = [];
  const appRaw = env.APP_URL?.trim();
  const publicRaw = env.PUBLIC_CAREERS_URL?.trim();

  let staff: string | null = null;
  if (appRaw) {
    const parsed = parseOrigin("APP_URL", appRaw);
    if (parsed.ok) staff = parsed.origin;
    else errors.push(parsed.error);
  }
  let publicOrigin: string | null = staff;
  if (publicRaw) {
    const parsed = parseOrigin("PUBLIC_CAREERS_URL", publicRaw);
    if (parsed.ok) publicOrigin = parsed.origin;
    else {
      errors.push(parsed.error);
      publicOrigin = null;
    }
  }
  if (publicRaw && !appRaw) {
    errors.push("PUBLIC_CAREERS_URL is set but APP_URL is not. Set APP_URL to the staff origin, for example https://ats.example.com.");
  }

  const split = Boolean(staff && publicOrigin && staff !== publicOrigin);
  if (split && staff && publicOrigin) {
    if (new URL(staff).host === new URL(publicOrigin).host) {
      // Same host, different scheme: the host check cannot tell the two apart.
      errors.push("APP_URL and PUBLIC_CAREERS_URL use the same host. They must differ by host (or port), not only by http and https.");
    }
  }

  const production = env.NODE_ENV === "production";
  for (const [name, origin] of [["APP_URL", staff], ["PUBLIC_CAREERS_URL", publicRaw ? publicOrigin : null]] as const) {
    if (!origin || !production) continue;
    const url = new URL(origin);
    if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
      warnings.push(`${name} is plain http (${origin}). Use https in production so cookies are Secure and links are safe.`);
    }
  }
  return { staff, public: publicOrigin, split, errors, warnings };
}

/** Throws one readable error listing every configuration problem. Called at startup. */
export function assertOrigins(env: Env = process.env): Origins {
  const origins = getOrigins(env);
  if (origins.errors.length > 0) {
    throw new Error(`Invalid origin configuration:\n- ${origins.errors.join("\n- ")}`);
  }
  return origins;
}

/** Normalize a path: leading slash, no scheme or host smuggled in. */
function cleanPath(path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) {
    throw new Error(`Expected a path, got "${path}".`);
  }
  return path.startsWith("/") ? path : `/${path}`;
}

/** Candidate token pages that live at the site root on the staff origin. */
const TOKEN_PAGE_PREFIXES = ["/book/", "/availability/", "/verify-email/"];

/**
 * The path a candidate-facing link uses. With two origins the main site forwards only `/careers*`,
 * so token pages are reachable under `/careers/` (rewritten to the real routes by next.config).
 * With one origin nothing changes, so links already sent keep working.
 */
export function publicPath(path: string, split: boolean): string {
  const clean = cleanPath(path);
  if (split && TOKEN_PAGE_PREFIXES.some((prefix) => clean.startsWith(prefix))) return `/careers${clean}`;
  return clean;
}

/** Absolute link to the staff app (invites, resets, notifications, calendar callback). */
export function staffUrl(path: string, env: Env = process.env): string {
  return `${getOrigins(env).staff ?? ""}${cleanPath(path)}`;
}

/** Absolute link a candidate opens (careers, apply, confirmations, scheduling, verification). */
export function publicUrl(path: string, env: Env = process.env): string {
  const origins = getOrigins(env);
  return `${origins.public ?? ""}${publicPath(path, origins.split)}`;
}

/** Like publicUrl, but throws when no origin is configured, so a link with no host is never sent to a candidate. */
export function publicUrlStrict(path: string, env: Env = process.env): string {
  if (!getOrigins(env).public) throw new Error("APP_URL is not set, so a candidate link cannot be built.");
  return publicUrl(path, env);
}

/** Link target for a candidate token page, chosen from the page the person is already on. */
export function candidateBasePath(currentPathname: string): string {
  return currentPathname.startsWith("/careers/") ? "/careers" : "";
}

/** Public job URL, for JobPosting data, canonical tags, and the sitemap. */
export function jobPublicUrl(slug: string, env: Env = process.env): string {
  return publicUrl(`/careers/${slug}`, env);
}

/** Candidate-facing paths the public origin serves. Everything else is a 404 there. */
export function isPublicPath(pathname: string, assetPrefix: string = ""): boolean {
  if (pathname === "/careers" || pathname.startsWith("/careers/")) return true;
  if (pathname === "/robots.txt" || pathname === "/favicon.ico") return true;
  if (pathname.startsWith("/_next/static/")) return true;
  if (assetPrefix && (pathname === assetPrefix || pathname.startsWith(`${assetPrefix}/`))) {
    // Only the static build output lives under the prefix.
    return pathname.startsWith(`${assetPrefix}/_next/static/`);
  }
  return false;
}

/** Probe endpoints load balancers call by IP; they reveal nothing and are allowed on any host. */
export function isProbePath(pathname: string): boolean {
  return pathname === "/api/health" || pathname === "/api/live" || pathname === "/api/ready";
}

/** Request header the middleware sets for server code (robots, sitemap, domain check). Clients cannot supply it. */
export const ORIGIN_KIND_HEADER = "x-pennyats-origin";

export type RequestKind = "public" | "staff" | "single";

function firstValue(value: string | null | undefined): string {
  return (value ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
}

/**
 * Which origin a request arrived on. Both the `Host` header and `X-Forwarded-Host` are considered,
 * and the most restrictive answer wins: if either names the public host the request is public.
 * That keeps a proxy that forwards more than intended (or one that preserves Host and forwards a
 * client-supplied `X-Forwarded-Host`) from unlocking staff routes on the public hostname.
 * A request is staff only when one of them names the staff host and neither names the public host
 * (a proxy often rewrites Host to its upstream address and carries the real name in
 * `X-Forwarded-Host`). Anything else, such as an unknown host, is treated as public so a
 * misrouted request fails closed.
 */
export function classifyRequest(
  headers: { host?: string | null; forwardedHost?: string | null },
  origins: Pick<Origins, "staff" | "public" | "split">,
): RequestKind {
  if (!origins.split || !origins.staff || !origins.public) return "single";
  const staffHost = new URL(origins.staff).host.toLowerCase();
  const publicHost = new URL(origins.public).host.toLowerCase();
  const hosts = [firstValue(headers.host), firstValue(headers.forwardedHost)].filter(Boolean);
  if (hosts.some((host) => host === publicHost)) return "public";
  if (hosts.some((host) => host === staffHost)) return "staff";
  return "public";
}

export type PublicDecision =
  | { action: "allow" }
  | { action: "redirect"; location: string }
  | { action: "deny"; status: 403 | 404; reason: string };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** The public origin's gatekeeping: route allowlist and a same-site check on writes. */
export function decidePublicRequest(input: {
  method: string;
  pathname: string;
  /** The Origin request header. */
  origin: string | null;
  publicOrigin: string;
  assetPrefix?: string;
}): PublicDecision {
  const { method, pathname, origin, publicOrigin } = input;
  if (pathname === "/") return { action: "redirect", location: "/careers" };
  if (isProbePath(pathname)) return { action: "allow" };
  if (!isPublicPath(pathname, input.assetPrefix ?? "")) {
    return { action: "deny", status: 404, reason: "not a public route" };
  }
  if (!SAFE_METHODS.has(method.toUpperCase())) {
    // Browsers always send Origin on cross-origin and form POSTs. A missing or foreign one is not our site.
    if (!origin || origin !== publicOrigin) {
      return { action: "deny", status: 403, reason: "cross-site request" };
    }
  }
  return { action: "allow" };
}

/** Normalize a build-time asset prefix like "careers-assets/" to "/careers-assets", or "". */
export function normalizeAssetPrefix(raw: string | undefined): string {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  if (!value) return "";
  return value.startsWith("/") ? value : `/${value}`;
}
