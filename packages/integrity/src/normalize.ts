import { createHash } from "node:crypto";

/** Short, stable hash used for evidence and finding keys. Not a secret. */
export function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** Lowercased, trimmed email, or null when it does not look like an address. */
export function normalizeEmail(input: string | null | undefined): string | null {
  const value = (input ?? "").trim().toLowerCase();
  // Linear scan instead of a regex: the input is applicant-supplied, and an address longer
  // than 254 characters is not valid anyway.
  if (value.length < 5 || value.length > 254) return null;
  const at = value.indexOf("@");
  if (at < 1 || at !== value.lastIndexOf("@")) return null;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 32 || code === 127) return null;
  }
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  if (dot < 1 || dot === domain.length - 1) return null;
  return value;
}

/**
 * A comparison key that folds Gmail dots and plus tags. A weak signal only: two addresses
 * with the same key are worth a look, not proof of anything.
 */
export function emailAliasKey(input: string | null | undefined): string | null {
  const email = normalizeEmail(input);
  if (!email) return null;
  const [local, domain] = email.split("@") as [string, string];
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const base = local.split("+")[0]!.replace(/\./g, "");
    return base ? `${base}@gmail.com` : null;
  }
  return email;
}

const PLACEHOLDER_DIGITS = new Set(["1234567890", "0123456789", "9876543210"]);

/**
 * A comparison key for a phone number: digits only, extension removed, a leading North
 * American country code folded. Returns null for numbers that are too short or too long,
 * and for obvious placeholders (all one digit, 1234567890), because many unrelated people
 * type those and matching on them would be noise.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  let value = (input ?? "").trim().toLowerCase();
  // No real number (with formatting and an extension) is this long; refusing it up front also
  // bounds the work done on applicant-supplied text.
  if (!value || value.length > 64) return null;
  // Drop an extension such as "x123", "ext. 12", or "#45". Trimmed above, so only `$` anchors the end.
  value = value.replace(/(?:ext\.?|extension|x|#)\s*\d+$/, "");
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length < 7 || digits.length > 15) return null;
  if (/^(\d)\1+$/.test(digits)) return null;
  if (PLACEHOLDER_DIGITS.has(digits)) return null;
  return digits;
}

/** Hosts where the first path segment names a person, so a bare host is not a profile. */
const PROFILE_HOSTS = new Set([
  "linkedin.com",
  "github.com",
  "gitlab.com",
  "twitter.com",
  "x.com",
  "facebook.com",
  "instagram.com",
  "stackoverflow.com",
  "dribbble.com",
  "behance.net",
  "medium.com",
]);

function stripHost(host: string): string {
  let h = host.toLowerCase().replace(/\.$/, "");
  h = h.replace(/^(www|m|mobile)\./, "");
  // Country and language subdomains of LinkedIn, for example uk.linkedin.com.
  if (/^[a-z]{2,3}\.linkedin\.com$/.test(h)) h = "linkedin.com";
  return h;
}

/**
 * A canonical key for a professional profile URL, or null when the value is not a usable
 * profile address. Scheme, case, `www.`, trailing slashes, query strings, and fragments
 * are ignored, so tracking parameters never hide a match.
 */
export function normalizeProfileUrl(input: string | null | undefined): string | null {
  let raw = (input ?? "").trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = stripHost(url.hostname);
  if (!host.includes(".")) return null;

  const segments = url.pathname
    .split("/")
    .map((s) => {
      try {
        return decodeURIComponent(s).trim().toLowerCase();
      } catch {
        return s.trim().toLowerCase();
      }
    })
    .filter(Boolean);

  if (host === "linkedin.com") {
    const kind = segments[0];
    const slug = segments[1];
    if ((kind === "in" || kind === "pub" || kind === "company") && slug) return `linkedin.com/${kind}/${slug}`;
    return null;
  }
  if (PROFILE_HOSTS.has(host)) {
    const first = segments[0];
    return first ? `${host}/${first}` : null;
  }
  // Any other host: host plus path. A bare host is accepted (a personal site).
  return segments.length ? `${host}/${segments.join("/")}` : host;
}

/** A name key that ignores case, accents, punctuation, and word order. */
export function normalizeName(input: string | null | undefined): string | null {
  const value = (input ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // Apostrophes join a name ("O'Brien" is one word); other punctuation separates words.
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!value.length) return null;
  return value.sort().join(" ");
}
