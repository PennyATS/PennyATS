/**
 * Talent pool rediscovery (#251): suggest past applicants who may fit a job.
 *
 * This file holds the pure, testable parts: turning a job into search terms, deciding who counts
 * as a silver medalist, and building the plain reasons shown next to each suggestion. The SQL that
 * finds candidates lives in `rediscovery-query.ts` so these rules can be unit tested without a
 * database.
 *
 * Principles (see #251 and ROADMAP.md): suggestions are explainable and for human review. There
 * is no numeric fit score and no hidden ranking input. EEO self-identification data is never an
 * input here; nothing in this file receives it.
 */

/** Words that say nothing about fit. Kept short on purpose; Postgres drops its own stop words too. */
const STOP_WORDS = new Set([
  "a", "about", "above", "across", "after", "all", "also", "an", "and", "any", "are", "as", "at",
  "be", "been", "being", "both", "but", "by", "can", "do", "does", "each", "for", "from", "have",
  "has", "how", "in", "including", "into", "is", "it", "its", "may", "more", "most", "must", "new",
  "of", "on", "or", "other", "our", "out", "over", "per", "role", "roles", "should", "such", "team",
  "teams", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "to",
  "up", "us", "use", "using", "we", "well", "what", "when", "where", "which", "while", "who",
  "will", "with", "within", "work", "working", "would", "you", "your", "year", "years",
  "experience", "ability", "strong", "good", "great", "looking", "join", "company", "job",
  "responsibilities", "requirements", "qualifications", "preferred", "required", "plus",
]);

const MAX_TERMS = 24;
const MIN_TERM_LENGTH = 2;
const MAX_TERM_LENGTH = 40;

/**
 * Terms to look for, most useful first. Words from the title come first, then the most frequent
 * words from the description. Letters, digits, and the characters that matter in tech names
 * (`c++`, `c#`, `node.js`) survive; everything else is a separator. Never throws.
 */
export function jobTerms(job: { title: string; description?: string | null }, max: number = MAX_TERMS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (term: string) => {
    if (seen.has(term) || out.length >= max) return;
    seen.add(term);
    out.push(term);
  };

  const tokens = (text: string) =>
    text
      .toLowerCase()
      .slice(0, 20_000)
      .split(/[^\p{L}\p{N}+#.]+/u)
      .map((t) => t.replace(/^[.+#]+|\.+$/g, ""))
      .filter((t) => t.length >= MIN_TERM_LENGTH && t.length <= MAX_TERM_LENGTH && !STOP_WORDS.has(t) && !/^\d+$/.test(t));

  for (const t of tokens(job.title)) push(t);

  const counts = new Map<string, number>();
  for (const t of tokens(job.description ?? "")) counts.set(t, (counts.get(t) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [t] of ranked) push(t);
  return out;
}

/**
 * A `websearch_to_tsquery` string that matches any of the terms: `python or django or "c++"`.
 * Each term is double quoted so punctuation cannot be read as an operator. Empty when there are
 * no terms, and callers must treat that as "no suggestions" rather than "everyone".
 */
export function toWebSearchQuery(terms: readonly string[]): string {
  return terms
    .map((t) => t.replace(/["\\]/g, ""))
    .filter(Boolean)
    .map((t) => `"${t}"`)
    .join(" or ");
}

/**
 * Rejection reasons that say nothing against the person: the role, the timing, or their own
 * choice. A rejected candidate who got far enough and has one of these is a silver medalist.
 * Anything not listed (including free text, fraud, duplicates, and skills gaps) is not.
 */
export const NON_DISQUALIFYING_REASONS: readonly string[] = [
  "Hired another candidate",
  "Position filled",
  "Position closed or on hold",
  "Compensation mismatch",
  "Location or relocation mismatch",
  "Candidate withdrew interest",
  "Accepted another offer",
  "Overqualified",
];

/** Stage names that mean a real conversation happened, in any workspace's wording. */
const INTERVIEW_OR_LATER = /interview|on-?site|panel|final|offer|reference|take[- ]?home|assessment|case study/i;

export function reachedInterview(stageName: string | null | undefined, hasScorecard: boolean): boolean {
  return hasScorecard || (!!stageName && INTERVIEW_OR_LATER.test(stageName));
}

/** Standard reason part of a stored reason (the note after an em dash is dropped). */
function reasonKey(stored: string | null): string | null {
  if (!stored) return null;
  return stored.split(" — ")[0] ?? null;
}

export type PriorApplication = {
  jobTitle: string;
  status: "active" | "hired" | "rejected" | "withdrawn";
  stageName: string | null;
  rejectionReason: string | null;
  hasScorecard: boolean;
  appliedAt: Date;
};

export function isSilverMedalist(app: PriorApplication): boolean {
  if (app.status !== "rejected" && app.status !== "withdrawn") return false;
  if (!reachedInterview(app.stageName, app.hasScorecard)) return false;
  const key = reasonKey(app.rejectionReason);
  return key !== null && NON_DISQUALIFYING_REASONS.includes(key);
}

export type ReasonKind = "match" | "prior_job" | "stage" | "recency" | "tags" | "scorecard" | "silver_medalist";

export type Reason = { kind: ReasonKind; text: string };

export type ReasonInput = {
  /** Highlighted snippets from full-text search, already limited to fields the viewer may read. */
  snippets: readonly string[];
  /** Terms from the job that appear in the candidate's profile, for a plain "matched" line. */
  matchedTerms: readonly string[];
  /** The candidate's applications on other jobs, newest first. Only jobs the viewer can see. */
  priorApplications: readonly PriorApplication[];
  /** Candidate tags that also appear on the job's own terms. */
  sharedTags: readonly string[];
  /** Latest scorecard recommendation label from a prior job, or null if none. */
  latestRecommendation: string | null;
  now: Date;
};

export type ReasonViewer = {
  /** `scorecards.view_all` on the prior job. Without it, scorecard-derived reasons are omitted. */
  canSeeScorecards: boolean;
};

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export function monthsAgo(date: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - date.getTime()) / MONTH_MS));
}

function ago(months: number): string {
  if (months < 1) return "this month";
  if (months === 1) return "1 month ago";
  if (months < 24) return `${months} months ago`;
  return `${Math.floor(months / 12)} years ago`;
}

/**
 * The plain reasons shown next to a suggestion. Every line is derived from data the viewer is
 * allowed to see; the caller is responsible for only passing prior applications and snippets from
 * jobs and fields the viewer can read, and this function additionally drops scorecard-derived
 * lines unless the viewer may see them.
 */
export function buildReasons(input: ReasonInput, viewer: ReasonViewer): Reason[] {
  const reasons: Reason[] = [];

  if (input.matchedTerms.length > 0) {
    reasons.push({ kind: "match", text: `Profile mentions ${input.matchedTerms.slice(0, 6).join(", ")}` });
  }
  for (const snippet of input.snippets.slice(0, 2)) {
    reasons.push({ kind: "match", text: snippet });
  }

  const [latest] = input.priorApplications;
  if (latest) {
    reasons.push({ kind: "prior_job", text: `Applied for ${latest.jobTitle} ${ago(monthsAgo(latest.appliedAt, input.now))}` });
    if (latest.stageName) {
      reasons.push({ kind: "stage", text: `Reached ${latest.stageName}` });
    }
  }

  const medalist = input.priorApplications.find(isSilverMedalist);
  if (medalist) {
    reasons.push({ kind: "silver_medalist", text: `Silver medalist for ${medalist.jobTitle}: got to ${medalist.stageName ?? "an interview"}, then ${reasonKey(medalist.rejectionReason)?.toLowerCase() ?? "not selected"}` });
  }

  if (input.sharedTags.length > 0) {
    reasons.push({ kind: "tags", text: `Shared tags: ${input.sharedTags.join(", ")}` });
  }

  if (viewer.canSeeScorecards && input.latestRecommendation) {
    reasons.push({ kind: "scorecard", text: `Latest scorecard recommendation: ${input.latestRecommendation}` });
  }

  return reasons;
}

/**
 * Orders matches by how many of the job's terms they have, counting a term for less the more of
 * the pool also has it ("senior" and "engineer" tell you little; "kubernetes" tells you more), and
 * title words double. The number only decides the order; it is never returned or shown.
 */
export function orderByDistinctiveTerms<T extends { matched: readonly string[]; rank: number; id: string }>(
  rows: readonly T[],
  titleTerms: ReadonlySet<string>,
): T[] {
  const n = rows.length;
  const df = new Map<string, number>();
  for (const r of rows) for (const t of r.matched) df.set(t, (df.get(t) ?? 0) + 1);
  const weight = (t: string) => Math.log((n + 1) / ((df.get(t) ?? 0) + 1)) * (titleTerms.has(t) ? 2 : 1);
  const score = new Map(rows.map((r) => [r.id, r.matched.reduce((sum, t) => sum + weight(t), 0)]));
  return [...rows].sort((a, b) => score.get(b.id)! - score.get(a.id)! || b.rank - a.rank || a.id.localeCompare(b.id));
}

/** Default look-back window for suggestions, in months (#251). */
export const DEFAULT_WINDOW_MONTHS = 24;
