import type { Origins } from "./origins";

/**
 * Rules behind Settings > Domain (#333). Pure: the page passes in what it read from the request.
 * Each finding says what is wrong in plain words and what to change.
 */

export type SeenHeaders = {
  host: string | null;
  forwardedHost: string | null;
  forwardedProto: string | null;
  forwardedFor: string | null;
};

export type DomainFinding = { level: "problem" | "note"; text: string };

function hostOf(origin: string | null): string | null {
  return origin ? new URL(origin).host.toLowerCase() : null;
}

export function domainFindings(input: {
  origins: Origins;
  seen: SeenHeaders;
  assetPrefix: string;
}): DomainFinding[] {
  const { origins, seen, assetPrefix } = input;
  const out: DomainFinding[] = [];

  for (const error of origins.errors) out.push({ level: "problem", text: error });
  for (const warning of origins.warnings) out.push({ level: "problem", text: warning });
  if (!origins.staff) {
    out.push({ level: "problem", text: "APP_URL is not set. Invite and password reset links cannot be built. Set it to the address staff use, for example https://ats.example.com." });
  }

  const staffHost = hostOf(origins.staff);
  const seenHost = (seen.forwardedHost?.split(",")[0] ?? seen.host ?? "").trim().toLowerCase();
  if (staffHost && seenHost && seenHost !== staffHost) {
    out.push({
      level: "problem",
      text: `You opened this page as ${seenHost}, but APP_URL says staff use ${staffHost}. Invite and reset links will point at ${staffHost}. Either open the app there or fix APP_URL.`,
    });
  }
  if (seen.host && seen.forwardedHost && seen.host.toLowerCase() !== seen.forwardedHost.split(",")[0].trim().toLowerCase()) {
    out.push({ level: "note", text: `The proxy sends Host: ${seen.host} and X-Forwarded-Host: ${seen.forwardedHost}. That is fine: PennyATS reads both and treats a request as public if either names the public host.` });
  }

  const httpsOrigin = Boolean(origins.staff?.startsWith("https://"));
  if (httpsOrigin && !seen.forwardedProto) {
    out.push({ level: "problem", text: "No X-Forwarded-Proto header arrived. If a proxy terminates HTTPS in front of PennyATS, have it send X-Forwarded-Proto: https." });
  } else if (httpsOrigin && seen.forwardedProto && seen.forwardedProto.split(",")[0].trim() !== "https") {
    out.push({ level: "problem", text: `APP_URL is https but this request arrived as ${seen.forwardedProto}. Redirect http to https at the proxy.` });
  }
  if (!seen.forwardedFor) {
    out.push({ level: "problem", text: "No X-Forwarded-For header arrived. Rate limits on the apply form and login would count every visitor as one address. Have the proxy send X-Forwarded-For." });
  }

  if (origins.split) {
    if (!assetPrefix) {
      out.push({ level: "note", text: "CAREERS_ASSET_PREFIX is not set. If your main site is itself a Next.js site, forwarded careers pages can collide with its /_next files. Set it (for example /careers-assets) when building PennyATS." });
    }
    out.push({ level: "note", text: "Anything the main site forwards beyond /careers* is still answered with 404 here, so it is safe to forward a little too much. Forward only /careers* anyway." });
  }
  return out;
}
