import { and, asc, count, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { activity, applications, interviews, interviewInterviewers, jobs, scorecards } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { withScorecardFacts } from "./db-context";
import { db } from "./db";
import { reportJobIds } from "./hiring";
import { EXEC_PERIODS, execPeriodStart, type ExecPeriod } from "./dashboard-data";
import { FEEDBACK_DUE_DAYS } from "./interviews";
import { loadReportInput } from "./report-data";
import {
  changeFrom,
  companyFunnel,
  hireSpeedByMonth,
  oldestRoles,
  pastTargetStart,
  planByDepartment,
  previousWindowStart,
  roleAges,
  sourceQuality,
  splitWindows,
  stageSpeed,
  summarize,
  weeklyCounts,
  whyCandidatesLeave,
  agesTable,
  funnelTable,
  planTable,
  reasonsTable,
  sourcesTable,
  speedTable,
  type ExecJob,
  type ExecTableId,
} from "./executive";
import { monthlyTrend, type ReportTable } from "./reports";

const DAY_MS = 24 * 60 * 60 * 1000;
/** An active candidate who has not moved for this long counts as stalled. */
export const STALLED_DAYS = 14;
const NONE = "00000000-0000-0000-0000-000000000000";

export type ExecFilters = { period: ExecPeriod; department: string | null; location: string | null; compare: boolean };

export type Kpi = { label: string; value: number | null; unit?: string; note?: string; change?: { delta: number; percent: number | null } | null };

/**
 * Everything the executive dashboard shows, as aggregates only (#245). Scoped by `reportJobIds(user)`, so
 * confidential jobs and jobs the viewer cannot see are never counted. Applicant-based sections use the
 * Reports loader and calculations; hires are dated by when the hire happened.
 */
export async function executiveOverview(user: SessionUser, filters: ExecFilters, now = new Date()) {
  const scope = await reportJobIds(user);
  const jobRows = await db()
    .select({
      id: jobs.id, title: jobs.title, department: jobs.department, location: jobs.location, status: jobs.status,
      headcount: jobs.headcount, targetStartDate: jobs.targetStartDate, createdAt: jobs.createdAt,
    })
    .from(jobs)
    .where(scope ? inArray(jobs.id, scope.length ? scope : [NONE]) : undefined)
    .orderBy(asc(jobs.title));
  const departments = [...new Set(jobRows.map((j) => j.department?.trim()).filter((d): d is string => !!d))].sort((a, b) => a.localeCompare(b));
  const locations = [...new Set(jobRows.map((j) => j.location?.trim()).filter((l): l is string => !!l))].sort((a, b) => a.localeCompare(b));
  const chosen: ExecJob[] = jobRows.filter(
    (j) => (!filters.department || j.department?.trim() === filters.department) && (!filters.location || j.location?.trim() === filters.location),
  );
  const ids = chosen.length ? chosen.map((j) => j.id) : [NONE];
  const filtered = !!filters.department || !!filters.location;

  const start = execPeriodStart(filters.period, now);
  const previousStart = filters.compare ? previousWindowStart(start, now) : null;
  const inputPromise = loadReportInput(null, "all", scope === null && !filtered ? null : ids, { start: previousStart ?? start });

  const stalledBefore = new Date(now.getTime() - STALLED_DAYS * DAY_MS).toISOString();
  const overdueBefore = new Date(now.getTime() - FEEDBACK_DUE_DAYS * DAY_MS).toISOString();
  const weeksAgo = new Date(now.getTime() - 8 * 7 * DAY_MS).toISOString();
  const nowIso = now.toISOString();
  const onJobs = inArray(applications.jobId, ids);

  const [input, hireRows, previousHires, hiredCounts, interviewDates, overdue, stalled, active] = await Promise.all([
    inputPromise,
    db()
      .select({ at: activity.createdAt, jobId: applications.jobId })
      .from(activity)
      .innerJoin(applications, eq(applications.id, activity.applicationId))
      .where(and(eq(activity.type, "hired"), eq(applications.status, "hired"), onJobs, start ? gte(activity.createdAt, sql`${start.toISOString()}::timestamptz`) : undefined)),
    previousStart && start
      ? db()
          .select({ n: count() })
          .from(activity)
          .innerJoin(applications, eq(applications.id, activity.applicationId))
          .where(and(eq(activity.type, "hired"), eq(applications.status, "hired"), onJobs,
            gte(activity.createdAt, sql`${previousStart.toISOString()}::timestamptz`), lt(activity.createdAt, sql`${start.toISOString()}::timestamptz`)))
      : Promise.resolve(null),
    db().select({ jobId: applications.jobId, n: count() }).from(applications).where(and(eq(applications.status, "hired"), onJobs)).groupBy(applications.jobId),
    db()
      .select({ at: interviews.scheduledAt })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .where(and(isNull(interviews.cancelledAt), gte(interviews.scheduledAt, sql`${weeksAgo}::timestamptz`), onJobs)),
    // Held more than FEEDBACK_DUE_DAYS ago with an interviewer who has not submitted. Counting other people's scorecards needs the facts context.
    withScorecardFacts(() =>
      db()
        .select({ n: count() })
        .from(interviews)
        .innerJoin(applications, eq(applications.id, interviews.applicationId))
        .where(and(isNull(interviews.cancelledAt), lt(interviews.scheduledAt, sql`${overdueBefore}::timestamptz`), onJobs,
          sql`exists (select 1 from ${interviewInterviewers} ii where ii.interview_id = ${interviews.id}
            and not exists (select 1 from ${scorecards} s where s.interview_id = ${interviews.id} and s.author_id = ii.user_id))`)),
    ),
    // Active applications that have not changed stage since STALLED_DAYS ago (or ever, if they applied that long ago).
    db()
      .select({ n: count() })
      .from(applications)
      .where(and(eq(applications.status, "active"), onJobs,
        sql`greatest(${applications.appliedAt}, coalesce((select max(a.created_at) from ${activity} a where a.application_id = ${applications.id} and a.type = 'stage_changed'), ${applications.appliedAt})) < ${stalledBefore}::timestamptz`)),
    db().select({ n: count() }).from(applications).where(and(eq(applications.status, "active"), onJobs)),
  ]);

  const { current, previous } = splitWindows(input, start, previousStart);
  const view = { apps: current.apps, events: current.events, stages: input.stages };
  const summary = summarize(current);
  const previousSummary = previous ? summarize(previous) : null;
  const departmentOf = new Map(chosen.map((j) => [j.id, j.department?.trim() || null]));
  const hires = hireRows.map((h) => ({ at: h.at, department: departmentOf.get(h.jobId) ?? null }));
  const hiredByJob = new Map(hiredCounts.map((r) => [r.jobId, Number(r.n)]));
  const openRoles = chosen.filter((j) => j.status === "open").length;
  const plan = planByDepartment(chosen, hiredByJob);
  const inPast = (d: Date | null) => !!d && d.getTime() < now.getTime();
  const completedInterviews = interviewDates.filter((i) => inPast(i.at) && (!start || i.at! >= start)).length;
  const upcomingInterviews = interviewDates.filter((i) => i.at && i.at.getTime() >= now.getTime()).length;

  const kpis: Kpi[] = [
    { label: "Hires", value: hires.length, change: changeFrom(hires.length, previousHires ? Number(previousHires[0]?.n ?? 0) : null), note: "Dated by the day each person was marked hired." },
    { label: "Applicants", value: summary.applicants, change: changeFrom(summary.applicants, previousSummary?.applicants ?? null), note: "People who applied during the period." },
    { label: "Median time to hire", value: summary.medianDaysToHireShown === null ? null : Math.round(summary.medianDaysToHireShown * 10) / 10, unit: "days", change: changeFrom(summary.medianDaysToHireShown, previousSummary?.medianDaysToHireShown ?? null), note: "Days from applying to hire, for applicants in the period. Shown with at least 3 hires." },
    { label: "Open roles", value: openRoles },
    { label: "Active candidates", value: active[0].n },
    { label: "Interviews held", value: completedInterviews, note: "Interviews scheduled in the period that have already happened." },
    { label: "Upcoming interviews", value: upcomingInterviews },
    { label: "Positions still open", value: plan.reduce((t, r) => t + r.stillOpen, 0), note: "Headcount on open roles minus hires so far. A role with no headcount counts as one position." },
  ];

  return {
    filters,
    departments,
    locations,
    kpis,
    hires,
    funnel: companyFunnel(view),
    stageSpeed: stageSpeed(view),
    trend: monthlyTrend(current.apps, current.events),
    hireSpeed: hireSpeedByMonth(current.apps, current.events),
    sources: sourceQuality(current.apps, current.events),
    leave: whyCandidatesLeave(current.apps, input.rejectionReasonList),
    applicants: summary.applicants,
    plan,
    ages: roleAges(chosen, now),
    oldest: oldestRoles(chosen, now),
    late: pastTargetStart(chosen, hiredByJob, now),
    process: {
      weekly: weeklyCounts(interviewDates.flatMap((i) => (i.at ? [i.at] : [])), now),
      overdueFeedback: overdue[0].n,
      stalled: stalled[0].n,
    },
    periodLabel: EXEC_PERIODS[filters.period],
  };
}

export type ExecOverview = Awaited<ReturnType<typeof executiveOverview>>;

/** One table for the page and its CSV download, so the two always show the same numbers. */
export function executiveTable(overview: ExecOverview, id: ExecTableId): ReportTable {
  switch (id) {
    case "funnel": return funnelTable(overview.funnel);
    case "speed": return speedTable(overview.stageSpeed);
    case "sources": return sourcesTable(overview.sources);
    case "reasons": return reasonsTable(overview.leave);
    case "plan": return planTable(overview.plan);
    case "ages": return agesTable(overview.ages);
  }
}

/** Reads the dashboard's URL filters. Unknown values fall back to the defaults. */
export function readExecFilters(sp: { period?: string; department?: string; location?: string; compare?: string }): ExecFilters {
  return {
    period: sp.period && sp.period in EXEC_PERIODS ? (sp.period as ExecPeriod) : "year",
    department: sp.department?.trim().slice(0, 200) || null,
    location: sp.location?.trim().slice(0, 200) || null,
    compare: sp.compare === "1",
  };
}
