import { DEFAULT_RULES, type RuleMeta, type Severity } from "@pennyats/integrity";

/*
 * Filters for the Integrity review list (#217), read from the URL so every view has a link and the
 * candidate's Integrity tab can carry the list's query string back. Pure, so it is unit tested.
 */

export const REVIEW_STATUSES = ["open", "reviewed", "dismissed", "resolved", "not_observed"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const STATUS_LABEL: Record<ReviewStatus, string> = {
  open: "Open",
  reviewed: "Reviewed",
  dismissed: "Dismissed",
  resolved: "Resolved",
  not_observed: "No longer observed",
};

export const SEVERITY_LABEL: Record<Severity, string> = { info: "Info", needs_review: "Needs review" };

export type ReviewFilters = {
  job?: string;
  rule?: string;
  /** "all" shows every status; the default is open observations only. */
  status: ReviewStatus | "all";
  severity?: Severity;
  /** First seen on or after / on or before, as YYYY-MM-DD. */
  from?: string;
  to?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RULE_IDS = new Set(DEFAULT_RULES.map((r) => r.meta.id));

function one(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s?.trim() || undefined;
}

function validDate(v: string | undefined): string | undefined {
  if (!v || !DATE.test(v)) return undefined;
  return Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) ? undefined : v;
}

export function readReviewFilters(sp: Record<string, string | string[] | undefined>): ReviewFilters {
  const job = one(sp.job);
  const rule = one(sp.rule);
  const status = one(sp.status);
  const severity = one(sp.severity);
  return {
    job: job && UUID.test(job) ? job : undefined,
    rule: rule && RULE_IDS.has(rule) ? rule : undefined,
    status: status === "all" || (REVIEW_STATUSES as readonly string[]).includes(status ?? "") ? (status as ReviewFilters["status"]) : "open",
    severity: severity === "info" || severity === "needs_review" ? severity : undefined,
    from: validDate(one(sp.from)),
    to: validDate(one(sp.to)),
  };
}

/** The filters as a query string, without the defaults, so a link carries exactly the view. */
export function reviewFiltersQuery(f: ReviewFilters): string {
  const params = new URLSearchParams();
  if (f.job) params.set("job", f.job);
  if (f.rule) params.set("rule", f.rule);
  if (f.status !== "open") params.set("status", f.status);
  if (f.severity) params.set("severity", f.severity);
  if (f.from) params.set("from", f.from);
  if (f.to) params.set("to", f.to);
  return params.toString();
}

export function hasReviewFilters(f: ReviewFilters): boolean {
  return reviewFiltersQuery(f) !== "";
}

/** Start and exclusive end of the "first seen" window, in UTC. */
export function reviewDateRange(f: Pick<ReviewFilters, "from" | "to">): { from: Date | null; until: Date | null } {
  return {
    from: f.from ? new Date(`${f.from}T00:00:00Z`) : null,
    until: f.to ? new Date(new Date(`${f.to}T00:00:00Z`).getTime() + 24 * 60 * 60 * 1000) : null,
  };
}

const META = new Map(DEFAULT_RULES.map((r) => [r.meta.id, r.meta]));
export function ruleMeta(ruleId: string): RuleMeta | undefined {
  return META.get(ruleId);
}
export const RULE_OPTIONS = DEFAULT_RULES.map((r) => ({ id: r.meta.id, title: r.meta.title }));
