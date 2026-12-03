import { DEFAULT_STAGES } from "@pennyats/db";
import { REJECTION_REASON_GROUPS } from "./candidate-review";

/*
 * Workspace lists an admin can edit on Settings > Organization (#100): rejection reasons,
 * departments, locations, and the stages a new job starts with. Stored in `settings` under the
 * keys below; until someone saves one, the built-in default applies. Pure, so the form parser,
 * the readers, and their limits are unit tested.
 */

export const ORG_LIST_KEYS = {
  rejectionReasons: "org_rejection_reasons",
  departments: "org_departments",
  locations: "org_locations",
  defaultStages: "org_default_stages",
} as const;

export type ReasonGroup = { label: string; reasons: string[] };

export const LIMITS = {
  reasonLength: 100,
  reasons: 60,
  itemLength: 100,
  items: 200,
  stageLength: 60,
  stages: 20,
} as const;

export const DEFAULT_REASON_GROUPS: ReasonGroup[] = REJECTION_REASON_GROUPS.map((g) => ({ label: g.label, reasons: [...g.reasons] }));

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Unique (ignoring case), trimmed, bounded. */
function uniqueList(items: unknown[], maxLength: number, maxItems: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const v = clean(raw);
    if (!v || v.length > maxLength || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function readStringList(value: unknown): string[] {
  return Array.isArray(value) ? uniqueList(value, LIMITS.itemLength, LIMITS.items) : [];
}

export function readDefaultStages(value: unknown): string[] {
  const list = Array.isArray(value) ? uniqueList(value, LIMITS.stageLength, LIMITS.stages) : [];
  return list.length ? list : [...DEFAULT_STAGES];
}

export function readReasonGroups(value: unknown): ReasonGroup[] {
  if (!Array.isArray(value)) return DEFAULT_REASON_GROUPS;
  const seen = new Set<string>();
  const out: ReasonGroup[] = [];
  let count = 0;
  for (const g of value) {
    if (!g || typeof g !== "object") continue;
    const label = typeof (g as ReasonGroup).label === "string" ? clean((g as ReasonGroup).label).slice(0, 60) : "";
    const reasons: string[] = [];
    for (const r of Array.isArray((g as ReasonGroup).reasons) ? (g as ReasonGroup).reasons : []) {
      if (typeof r !== "string") continue;
      const v = clean(r);
      if (!v || v.length > LIMITS.reasonLength || seen.has(v.toLowerCase()) || count >= LIMITS.reasons) continue;
      seen.add(v.toLowerCase());
      reasons.push(v);
      count++;
    }
    if (reasons.length) out.push({ label: label || "Reasons", reasons });
  }
  return out.length ? out : DEFAULT_REASON_GROUPS;
}

export const flatReasons = (groups: readonly ReasonGroup[]): string[] => groups.flatMap((g) => g.reasons);

/* ---------- The text forms: one item per line ---------- */

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function lines(text: string): string[] {
  return text.split(/\r?\n/).map(clean).filter(Boolean);
}

export function parseListText(text: string, opts: { what: string; maxLength: number; maxItems: number; min?: number }): Parsed<string[]> {
  const all = lines(text);
  const tooLong = all.find((l) => l.length > opts.maxLength);
  if (tooLong) return { ok: false, error: `Keep each ${opts.what} under ${opts.maxLength} characters: "${tooLong.slice(0, 40)}…"` };
  const value = uniqueList(all, opts.maxLength, Number.POSITIVE_INFINITY);
  if (value.length > opts.maxItems) return { ok: false, error: `Use at most ${opts.maxItems} ${opts.what}s.` };
  if (value.length < (opts.min ?? 0)) return { ok: false, error: `Add at least ${opts.min} ${opts.what}.` };
  return { ok: true, value };
}

/** Lines starting with "#" start a group; the rest are reasons in it. */
export function parseReasonText(text: string): Parsed<ReasonGroup[]> {
  const groups: ReasonGroup[] = [];
  const seen = new Set<string>();
  for (const line of lines(text)) {
    if (line.startsWith("#")) {
      groups.push({ label: clean(line.replace(/^#+/, "")).slice(0, 60) || "Reasons", reasons: [] });
      continue;
    }
    if (line.length > LIMITS.reasonLength) return { ok: false, error: `Keep each reason under ${LIMITS.reasonLength} characters: "${line.slice(0, 40)}…"` };
    if (line.includes(" — ")) return { ok: false, error: `A reason can't contain " — ", which separates the reason from its note: "${line.slice(0, 40)}"` };
    if (seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase());
    if (!groups.length) groups.push({ label: "Reasons", reasons: [] });
    groups[groups.length - 1].reasons.push(line);
  }
  const kept = groups.filter((g) => g.reasons.length);
  const total = flatReasons(kept).length;
  if (!total) return { ok: false, error: "Keep at least one rejection reason." };
  if (total > LIMITS.reasons) return { ok: false, error: `Use at most ${LIMITS.reasons} reasons.` };
  return { ok: true, value: kept };
}

export function reasonGroupsText(groups: readonly ReasonGroup[]): string {
  return groups.map((g) => [`# ${g.label}`, ...g.reasons].join("\n")).join("\n\n");
}
