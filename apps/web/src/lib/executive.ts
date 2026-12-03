/**
 * Executive dashboard calculations (#245). Pure functions over rows already loaded from the database.
 * Everything that comes from applications reuses the Reports calculations (`lib/reports.ts`) on the same
 * loader, so the dashboard and Reports cannot disagree. Everything here is an aggregate: no names, emails, or
 * candidate records ever leave this module.
 */
import { monthKey, shortDateLabel } from "./charts";
import {
  daysToHire,
  funnel,
  median,
  rejectionReasons,
  sources,
  summarizeJob,
  timeInStage,
  type FunnelRow,
  type JobSummary,
  type ReportApp,
  type ReportEvent,
  type ReportInput,
  type ReportTable,
} from "./reports";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A median or average over fewer people than this is not shown, so a number cannot point at one person. */
export const MIN_SAMPLES = 3;

export type ExecJob = {
  id: string;
  title: string;
  department: string | null;
  location: string | null;
  status: string;
  headcount: number | null;
  targetStartDate: string | null;
  createdAt: Date;
};

/* ---------- Windows: this period and the one before it ---------- */

export type Window = { apps: ReportApp[]; events: ReportEvent[] };

/** Splits one load into applicants from [start, now] and from [previousStart, start), with their events. */
export function splitWindows(
  input: Pick<ReportInput, "apps" | "events">,
  start: Date | null,
  previousStart: Date | null,
): { current: Window; previous: Window | null } {
  const inWindow = (a: ReportApp, from: Date | null, to: Date | null) =>
    (from === null || a.appliedAt >= from) && (to === null || a.appliedAt < to);
  const make = (from: Date | null, to: Date | null): Window => {
    const apps = input.apps.filter((a) => inWindow(a, from, to));
    const ids = new Set(apps.map((a) => a.id));
    return { apps, events: input.events.filter((e) => ids.has(e.applicationId)) };
  };
  return { current: make(start, null), previous: start && previousStart ? make(previousStart, start) : null };
}

/** The previous window's start: the same length as the current one, immediately before it. */
export function previousWindowStart(start: Date | null, now: Date): Date | null {
  return start ? new Date(start.getTime() - (now.getTime() - start.getTime())) : null;
}

export type Change = { delta: number; percent: number | null };

/** Change from the previous period. `percent` is null when the previous value was zero. */
export function changeFrom(current: number | null, previous: number | null): Change | null {
  if (current === null || previous === null) return null;
  const delta = Math.round((current - previous) * 10) / 10;
  return { delta, percent: previous === 0 ? null : Math.round(((current - previous) / previous) * 100) };
}

export function summarize(w: Window): JobSummary & { medianDaysToHireShown: number | null } {
  const s = summarizeJob(w.apps, w.events);
  return { ...s, medianDaysToHireShown: daysToHire(w.apps, w.events).length >= MIN_SAMPLES ? s.medianDaysToHire : null };
}

/* ---------- Company-wide funnel ---------- */

/**
 * The Reports funnel, run per job and added up by stage name, because every job has its own stage list.
 * Percentages are of everyone who applied. Stage order follows each stage's position in its job.
 */
export function companyFunnel(input: Pick<ReportInput, "apps" | "events" | "stages">): FunnelRow[] {
  const totals = new Map<string, { count: number; orderSum: number; seen: number }>();
  const jobIds = [...new Set(input.apps.map((a) => a.jobId))];
  for (const jobId of jobIds) {
    const apps = input.apps.filter((a) => a.jobId === jobId);
    const ids = new Set(apps.map((a) => a.id));
    const rows = funnel(
      input.stages.filter((s) => s.jobId === jobId),
      apps,
      input.events.filter((e) => ids.has(e.applicationId)),
    );
    rows.forEach((row, index) => {
      if (row.label === "Hired") return;
      const entry = totals.get(row.label) ?? { count: 0, orderSum: 0, seen: 0 };
      entry.count += row.count;
      entry.orderSum += index;
      entry.seen += 1;
      totals.set(row.label, entry);
    });
  }
  const total = input.apps.length;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const stages = [...totals.entries()]
    .sort((a, b) => a[1].orderSum / a[1].seen - b[1].orderSum / b[1].seen || a[0].localeCompare(b[0]))
    .map(([label, v]) => ({ label, count: v.count, percent: pct(v.count) }));
  const hired = input.apps.filter((a) => a.status === "hired").length;
  return total ? [...stages, { label: "Hired", count: hired, percent: pct(hired) }] : [];
}

/** Step-to-step conversion between consecutive funnel rows (0 to 100), for the table beside the chart. */
export function stepConversion(rows: FunnelRow[]): (number | null)[] {
  return rows.map((row, i) => (i === 0 || rows[i - 1].count === 0 ? null : Math.round((row.count / rows[i - 1].count) * 100)));
}

/* ---------- Speed ---------- */

export type StageSpeed = { stage: string; samples: number; medianDays: number | null };

/** Median days in each stage (same stay logic as Reports), hidden below MIN_SAMPLES. */
export function stageSpeed(input: Pick<ReportInput, "apps" | "events" | "stages">): StageSpeed[] {
  return timeInStage(input.stages, input.apps, input.events).map((row) => ({
    stage: row.stage,
    samples: row.samples,
    medianDays: row.samples >= MIN_SAMPLES ? Math.round(row.medianDays * 10) / 10 : null,
  }));
}

export type HireSpeedMonth = { month: string; hires: number; medianDays: number };

/** Median days from applying to hire, by the month of the hire. Months with fewer than MIN_SAMPLES hires are left out. */
export function hireSpeedByMonth(apps: ReportApp[], events: ReportEvent[]): HireSpeedMonth[] {
  const hiredAt = new Map<string, Date>();
  for (const e of events) if (e.type === "hired") hiredAt.set(e.applicationId, e.createdAt);
  const byMonth = new Map<string, number[]>();
  for (const app of apps) {
    const at = app.status === "hired" ? hiredAt.get(app.id) : undefined;
    if (!at) continue;
    const key = monthKey(at);
    byMonth.set(key, [...(byMonth.get(key) ?? []), (at.getTime() - app.appliedAt.getTime()) / DAY_MS]);
  }
  return [...byMonth.entries()]
    .filter(([, list]) => list.length >= MIN_SAMPLES)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, list]) => ({ month, hires: list.length, medianDays: Math.round((median(list) ?? 0) * 10) / 10 }));
}

/* ---------- Sources and reasons ---------- */

export type SourceQuality = { source: string; applicants: number; hired: number; hireRate: number };

export function sourceQuality(apps: ReportApp[], events: ReportEvent[]): SourceQuality[] {
  return sources(apps, events).map((row) => ({
    source: row.source,
    applicants: row.applicants,
    hired: row.hired,
    hireRate: row.applicants ? Math.round((row.hired / row.applicants) * 1000) / 10 : 0,
  }));
}

/** Why candidates leave: rejection reasons from Reports, plus how many withdrew themselves. */
export function whyCandidatesLeave(apps: ReportApp[], reasonList?: readonly string[]): { reason: string; count: number }[] {
  const rows = rejectionReasons(apps, reasonList);
  const withdrawn = apps.filter((a) => a.status === "withdrawn").length;
  return withdrawn ? [...rows, { reason: "Withdrew their application", count: withdrawn }].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)) : rows;
}

/* ---------- Hiring plan vs actual ---------- */

const positions = (job: ExecJob) => Math.max(1, job.headcount ?? 1);

export type PlanRow = { department: string; openRoles: number; positions: number; filled: number; stillOpen: number };

/** Open roles by department: positions asked for, hires made against them, and positions still open. A job with no headcount counts as one position. */
export function planByDepartment(jobs: ExecJob[], hiredByJob: ReadonlyMap<string, number>): PlanRow[] {
  const rows = new Map<string, PlanRow>();
  for (const job of jobs) {
    if (job.status !== "open") continue;
    const department = job.department?.trim() || "No department";
    const row = rows.get(department) ?? { department, openRoles: 0, positions: 0, filled: 0, stillOpen: 0 };
    const total = positions(job);
    const filled = Math.min(total, hiredByJob.get(job.id) ?? 0);
    row.openRoles += 1;
    row.positions += total;
    row.filled += filled;
    row.stillOpen += total - filled;
    rows.set(department, row);
  }
  return [...rows.values()].sort((a, b) => b.stillOpen - a.stillOpen || a.department.localeCompare(b.department));
}

export const AGE_BUCKETS = ["Under 30 days", "30 to 59 days", "60 to 89 days", "90 days or more"] as const;

/** How long open roles have been open, in four buckets. */
export function roleAges(jobs: ExecJob[], now: Date): { label: (typeof AGE_BUCKETS)[number]; value: number }[] {
  const counts = [0, 0, 0, 0];
  for (const job of jobs) {
    if (job.status !== "open") continue;
    const age = Math.max(0, (now.getTime() - job.createdAt.getTime()) / DAY_MS);
    counts[Math.min(3, Math.floor(age / 30))] += 1;
  }
  return AGE_BUCKETS.map((label, i) => ({ label, value: counts[i] }));
}

export type RoleRow = { title: string; department: string; stillOpen: number; days: number };

/** Open roles past their target start date that still have open positions, most overdue first. */
export function pastTargetStart(jobs: ExecJob[], hiredByJob: ReadonlyMap<string, number>, now: Date): RoleRow[] {
  const today = now.toISOString().slice(0, 10);
  return jobs
    .filter((j) => j.status === "open" && j.targetStartDate && j.targetStartDate < today)
    .map((j) => ({
      title: j.title,
      department: j.department?.trim() || "No department",
      stillOpen: positions(j) - Math.min(positions(j), hiredByJob.get(j.id) ?? 0),
      days: Math.floor((now.getTime() - Date.parse(`${j.targetStartDate}T00:00:00Z`)) / DAY_MS),
    }))
    .filter((r) => r.stillOpen > 0)
    .sort((a, b) => b.days - a.days || a.title.localeCompare(b.title));
}

/** The longest-open roles, for the table beside the age chart. */
export function oldestRoles(jobs: ExecJob[], now: Date, limit = 5): { title: string; department: string; days: number }[] {
  return jobs
    .filter((j) => j.status === "open")
    .map((j) => ({ title: j.title, department: j.department?.trim() || "No department", days: Math.floor(Math.max(0, now.getTime() - j.createdAt.getTime()) / DAY_MS) }))
    .sort((a, b) => b.days - a.days || a.title.localeCompare(b.title))
    .slice(0, limit);
}

/* ---------- Process health ---------- */

/** Interviews per week for the last `weeks` weeks (weeks start on Monday, UTC), oldest first. */
export function weeklyCounts(dates: Date[], now: Date, weeks = 8): { label: string; value: number }[] {
  const monday = (d: Date) => {
    const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
    return t;
  };
  const thisWeek = monday(now);
  const starts = Array.from({ length: weeks }, (_, i) => new Date(thisWeek.getTime() - (weeks - 1 - i) * 7 * DAY_MS));
  const counts = new Map(starts.map((s) => [s.getTime(), 0]));
  for (const date of dates) {
    const key = monday(date).getTime();
    if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return starts.map((s) => ({ label: shortDateLabel(s), value: counts.get(s.getTime()) ?? 0 }));
}

/* ---------- CSV tables (the page renders these too, so the two agree) ---------- */

export type ExecTableId = "funnel" | "speed" | "sources" | "reasons" | "plan" | "ages";
export const EXEC_TABLES: readonly ExecTableId[] = ["funnel", "speed", "sources", "reasons", "plan", "ages"];

export function funnelTable(rows: FunnelRow[]): ReportTable {
  const steps = stepConversion(rows);
  return {
    head: ["Stage", "Candidates", "Percent of applicants", "Conversion from previous stage (%)"],
    rows: rows.map((r, i) => [r.label, r.count, r.percent, steps[i]]),
  };
}

export const speedTable = (rows: StageSpeed[]): ReportTable => ({
  head: ["Stage", "Completed stays", "Median days"],
  rows: rows.map((r) => [r.stage, r.samples, r.medianDays]),
});

export const sourcesTable = (rows: SourceQuality[]): ReportTable => ({
  head: ["Source", "Applicants", "Hired", "Hire rate (%)"],
  rows: rows.map((r) => [r.source, r.applicants, r.hired, r.hireRate]),
});

export const reasonsTable = (rows: { reason: string; count: number }[]): ReportTable => ({
  head: ["Reason", "Candidates"],
  rows: rows.map((r) => [r.reason, r.count]),
});

export const planTable = (rows: PlanRow[]): ReportTable => ({
  head: ["Department", "Open roles", "Positions", "Filled", "Still open"],
  rows: rows.map((r) => [r.department, r.openRoles, r.positions, r.filled, r.stillOpen]),
});

export const agesTable = (rows: { label: string; value: number }[]): ReportTable => ({
  head: ["Open for", "Roles"],
  rows: rows.map((r) => [r.label, r.value]),
});
