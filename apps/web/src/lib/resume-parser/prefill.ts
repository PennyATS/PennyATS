import { isEmail, isHttpUrl, normalizeEmail } from "../validation";
import type { ResumePrefill } from "./types";

const HEADING_WORDS = new Set([
  "resume",
  "curriculum",
  "vitae",
  "cv",
  "profile",
  "summary",
  "objective",
  "experience",
  "work",
  "employment",
  "education",
  "skills",
  "projects",
  "contact",
  "information",
  "details",
  "about",
  "references",
  "certifications",
  "publications",
  "awards",
  "languages",
  "confidential",
  "page",
]);

const ROLE_KEYWORDS = new Set([
  "engineer",
  "engineering",
  "developer",
  "architect",
  "manager",
  "director",
  "designer",
  "analyst",
  "scientist",
  "consultant",
  "specialist",
  "coordinator",
  "recruiter",
  "lead",
  "principal",
  "staff",
  "senior",
  "junior",
  "intern",
  "founder",
  "cto",
  "ceo",
  "vp",
  "head",
  "product",
  "software",
  "frontend",
  "backend",
  "fullstack",
  "devops",
  "sre",
  "data",
  "machine",
  "learning",
  "marketing",
  "sales",
  "operations",
  "finance",
  "counsel",
  "attorney",
  "nurse",
  "physician",
]);

const PROFILE_HOSTS = [
  "linkedin.com",
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "dribbble.com",
  "behance.net",
  "stackoverflow.com",
  "kaggle.com",
  "huggingface.co",
  "medium.com",
  "substack.com",
  "scholar.google.com",
  "orcid.org",
  "x.com",
  "twitter.com",
];

const TRAILING_URL_PUNCT = new Set([".", ",", ";", ":", "!", "?", ")", "]", ">", "'", '"']);

/** O(k) trailing punctuation trim without regex backtracking on adversarial inputs. */
function trimUrlPunctuation(raw: string): string {
  const trimmed = raw.trim();
  let end = trimmed.length;
  while (end > 0 && TRAILING_URL_PUNCT.has(trimmed[end - 1])) end--;
  return trimmed.slice(0, end);
}

function normalizeUrlCandidate(raw: string): string | null {
  if (!raw || raw.length > 512) return null;
  const cleaned = trimUrlPunctuation(raw);
  if (!cleaned || cleaned.length > 500) return null;
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  if (!isHttpUrl(withScheme)) return null;
  try {
    const parsed = new URL(withScheme);
    if (!parsed.hostname.includes(".")) return null;
    // Strip trailing slash from profile paths like /in/jane-doe/
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isLinkedInProfile(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      (host === "linkedin.com" || host.endsWith(".linkedin.com")) &&
      /^\/(in|pub)\/[a-z0-9._%-]+/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

function isLikelyProfileUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (PROFILE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      // Ignore bare homepages like https://linkedin.com with no handle.
      return parsed.pathname.length > 1;
    }
    // Personal portfolio domains (e.g. https://janedoe.dev) are valid profile URLs too.
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function extractEmail(text: string, links: readonly string[]): string | null {
  for (const link of links) {
    if (/^mailto:/i.test(link)) {
      const candidate = normalizeEmail(link.slice(7).split("?")[0] ?? "");
      if (isEmail(candidate)) return candidate;
    }
  }
  // Prefer contact details in the header region, then scan the rest.
  const regions = [text.slice(0, 1500), text.slice(1500)];
  const emailRe = /\b[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,189}\.[A-Z]{2,24}\b/gi;
  for (const region of regions) {
    for (const match of region.matchAll(emailRe)) {
      const candidate = normalizeEmail(match[0]);
      if (isEmail(candidate)) return candidate;
    }
  }
  return null;
}

function extractPhone(text: string): string | null {
  const regions = [text.slice(0, 1500), text.slice(1500)];
  // Bounded pattern for international and North American phone numbers.
  const phoneRe = /(?<![A-Za-z0-9])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?:[\s.-]?\d{1,4})?(?![A-Za-z0-9])/g;
  const dateRangeRe = /^\s*(?:19|20)\d{2}\s*[-–—/]\s*(?:19|20)\d{2}\s*$/;

  for (const region of regions) {
    for (const match of region.matchAll(phoneRe)) {
      const raw = match[0].trim();
      if (dateRangeRe.test(raw)) continue;
      // Reject patterns like 01/2020 - 05/2024 or YYYY-MM-DD
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
      const digits = raw.replace(/\D/g, "");
      if (digits.length < 10 || digits.length > 15) continue;
      // Require formatting or a leading '+' for 10+ digit strings so long numeric IDs don't match.
      if (!/[\s.()+-]/.test(raw) && digits.length !== 10 && digits.length !== 11) continue;
      return raw.replace(/\s+/g, " ").slice(0, 50);
    }
  }
  return null;
}

function extractUrls(text: string, links: readonly string[]): { linkedinUrl: string | null; profileUrls: string[] } {
  const candidates: string[] = [];

  for (const link of links) {
    if (/^mailto:/i.test(link)) continue;
    const normalized = normalizeUrlCandidate(link);
    if (normalized) candidates.push(normalized);
  }

  // Full URLs in text (bounded quantifier prevents linear/quadratic scans on giant tokens)
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>()[\]{}"']{1,512}/gi)) {
    const normalized = normalizeUrlCandidate(match[0]);
    if (normalized) candidates.push(normalized);
  }

  // Bare profile links commonly written without https:// in resume headers
  for (const match of text.matchAll(/\b(?:www\.)?(?:linkedin\.com\/(?:in|pub)|github\.com|gitlab\.com|bitbucket\.org)\/[A-Za-z0-9._~/%-]{1,200}/gi)) {
    const normalized = normalizeUrlCandidate(match[0]);
    if (normalized) candidates.push(normalized);
  }

  const seen = new Set<string>();
  const profileUrls: string[] = [];
  let linkedinUrl: string | null = null;

  for (const url of candidates) {
    if (!isLikelyProfileUrl(url)) continue;
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!linkedinUrl && isLinkedInProfile(url)) linkedinUrl = url;
    profileUrls.push(url);
    if (profileUrls.length >= 10) break;
  }

  return { linkedinUrl, profileUrls };
}

function titleCaseAllCaps(name: string): string {
  const letters = name.replace(/[^\p{L}]/gu, "");
  if (!letters || letters !== letters.toUpperCase()) return name;
  return name.replace(/\p{L}+/gu, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
}

function isPlausibleName(segment: string): boolean {
  const trimmed = segment.trim();
  if (trimmed.length < 3 || trimmed.length > 60) return false;
  if (/[0-9@/:\\]/.test(trimmed)) return false;
  if (/\b(?:https?|www\.|\.com|\.org|\.net|\.io|\.dev)\b/i.test(trimmed)) return false;

  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 2 || tokens.length > 4) return false;

  // Reject single-word repeated headings or resume section titles.
  const lowerTokens = tokens.map((t) => t.toLowerCase().replace(/\.$/, ""));
  if (lowerTokens.every((t) => HEADING_WORDS.has(t))) return false;
  if (lowerTokens.some((t) => t === "resume" || t === "curriculum" || t === "vitae")) return false;
  if (lowerTokens.some((t) => ROLE_KEYWORDS.has(t))) return false;

  // Every token must look like a person's name part (letters, hyphens, apostrophes, optional initial dot).
  const tokenRe = /^\p{L}[\p{L}'’-]*\.?$/u;
  if (!tokens.every((t) => tokenRe.test(t))) return false;
  // At least two tokens must have >= 2 letters (avoid "A. B.").
  if (tokens.filter((t) => t.replace(/[^a-zA-Z\p{L}]/gu, "").length >= 2).length < 2) return false;

  return true;
}

function extractName(text: string): string | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12);

  for (const line of lines) {
    // Strip trailing contact info if the top line packs "Jane Doe | jane@example.com | 555-..."
    const lead = line.slice(0, 500).split(/\s*[|•·—]\s*|\t|\s{2,}/)[0]?.trim() ?? "";
    // Also tolerate "Name: Jane Doe"
    const cleaned = lead.replace(/^(?:full\s+)?name\s*:\s*/i, "").trim();
    if (isPlausibleName(cleaned)) {
      return titleCaseAllCaps(cleaned).slice(0, 200);
    }
  }
  return null;
}

/**
 * Pure, deterministic contact & profile prefill from extracted resume text and hyperlinks.
 * Makes no network or AI calls.
 */
export function extractResumePrefill(
  text: string | null | undefined,
  links: readonly string[] = [],
): ResumePrefill {
  const body = (text ?? "").trim();
  if (!body && links.length === 0) {
    return { fullName: null, email: null, phone: null, linkedinUrl: null, profileUrls: [] };
  }
  const email = extractEmail(body, links);
  const phone = extractPhone(body);
  const { linkedinUrl, profileUrls } = extractUrls(body, links);
  const fullName = extractName(body);
  return { fullName, email, phone, linkedinUrl, profileUrls };
}

export type PrefillableFormValues = {
  fullName: string;
  email: string;
  phone: string;
  linkedinUrl: string;
};

export type PrefillFieldKey = keyof PrefillableFormValues;

const PREFILL_KEYS: readonly PrefillFieldKey[] = ["fullName", "email", "phone", "linkedinUrl"];

/**
 * Merge extracted prefill values into form state without ever overwriting what the user typed
 * or edited (even if they typed while parsing was still running).
 */
export function mergePrefillValues(
  current: PrefillableFormValues,
  dirtyFields: ReadonlySet<PrefillFieldKey>,
  prefill: ResumePrefill,
): { next: PrefillableFormValues; applied: PrefillFieldKey[] } {
  const next: PrefillableFormValues = { ...current };
  const applied: PrefillFieldKey[] = [];
  for (const key of PREFILL_KEYS) {
    if (dirtyFields.has(key)) continue;
    if (current[key].trim() !== "") continue;
    const candidate = prefill[key]?.trim();
    if (!candidate) continue;
    next[key] = candidate;
    applied.push(key);
  }
  return { next, applied };
}
