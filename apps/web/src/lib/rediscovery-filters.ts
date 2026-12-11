/**
 * Pure URL filter parsing and bulk-cap helpers for talent pool rediscovery (#251, #257).
 * Safe to import from client components (no database or Node-only imports).
 */
import { DEFAULT_WINDOW_MONTHS } from "./rediscovery";
import { isUuid } from "./validation";

export const MAX_BULK_REDISCOVERY = 25;
export const WINDOW_OPTIONS = [6, 12, 24, 36, 60] as const;

export type RediscoveryFilters = {
  /** Only people who applied to this job before. */
  priorJobId?: string;
  /** Stage name the person reached on a prior job, matched case-insensitively. */
  stage?: string;
  silverMedalistsOnly?: boolean;
  source?: string;
  tag?: string;
  /** Substring match on candidate location. */
  location?: string;
  /** Look-back window in months, 1 to 120. */
  windowMonths?: number;
};

export type RediscoverySearchParams = {
  rd_job?: string | string[];
  rd_stage?: string | string[];
  rd_silver?: string | string[];
  rd_tag?: string | string[];
  rd_location?: string | string[];
  rd_window?: string | string[];
};

function first(v: string | string[] | undefined): string | undefined {
  const raw = (Array.isArray(v) ? v[0] : v)?.trim();
  return raw ? raw.slice(0, 120) : undefined;
}

export function parseRediscoveryFilters(params: RediscoverySearchParams | URLSearchParams): RediscoveryFilters {
  const get = (k: keyof RediscoverySearchParams) =>
    params instanceof URLSearchParams ? (params.get(k)?.trim().slice(0, 120) || undefined) : first(params[k]);
  const priorJobId = get("rd_job");
  const stage = get("rd_stage");
  const silverRaw = get("rd_silver");
  const tag = get("rd_tag")?.replace(/^#/, "").toLowerCase();
  const location = get("rd_location");
  const windowRaw = get("rd_window");
  const parsedWindow = windowRaw ? Number(windowRaw) : NaN;
  const windowMonths =
    Number.isFinite(parsedWindow) && parsedWindow >= 1 && parsedWindow <= 120
      ? Math.floor(parsedWindow)
      : undefined;

  return {
    priorJobId: priorJobId && isUuid(priorJobId) ? priorJobId : undefined,
    stage: stage || undefined,
    silverMedalistsOnly: silverRaw === "1" || silverRaw === "true" ? true : undefined,
    tag: tag || undefined,
    location: location || undefined,
    windowMonths: windowMonths && windowMonths !== DEFAULT_WINDOW_MONTHS ? windowMonths : undefined,
  };
}

export function hasRediscoveryFilters(filters: RediscoveryFilters): boolean {
  return Boolean(
    filters.priorJobId ||
      filters.stage ||
      filters.silverMedalistsOnly ||
      filters.tag ||
      filters.location ||
      (filters.windowMonths && filters.windowMonths !== DEFAULT_WINDOW_MONTHS),
  );
}

export function rediscoveryQueryString(filters: RediscoveryFilters): string {
  const params = new URLSearchParams();
  if (filters.priorJobId) params.set("rd_job", filters.priorJobId);
  if (filters.stage) params.set("rd_stage", filters.stage);
  if (filters.silverMedalistsOnly) params.set("rd_silver", "1");
  if (filters.tag) params.set("rd_tag", filters.tag);
  if (filters.location) params.set("rd_location", filters.location);
  if (filters.windowMonths && filters.windowMonths !== DEFAULT_WINDOW_MONTHS) {
    params.set("rd_window", String(filters.windowMonths));
  }
  return params.toString();
}

export function normalizeBulkCandidateIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!isUuid(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_BULK_REDISCOVERY) break;
  }
  return out;
}
