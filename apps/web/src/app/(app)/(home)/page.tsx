import Link from "next/link";
import { and, count, eq, inArray } from "drizzle-orm";
import { applications, stages } from "@pennyats/db";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { homeLayoutFor, homeRedirect } from "@/lib/home-layout";
import { db } from "@/lib/db";
import { visibleJobIds } from "@/lib/hiring";
import { can } from "@/lib/permissions";
import { checklistSummary, showChecklistOnHome } from "@/lib/setup-checklist";
import { loadChecklist } from "@/lib/setup-checklist-data";
import { pipelineSnapshot } from "@/lib/candidate-review";
import { myWork, teamActivity } from "@/lib/dashboard-data";
import { pipelineRows, reviewRows, widgetTotal, type WidgetRow } from "@/lib/home-layout";
import { getHomeLayout } from "@/lib/onboarding";
import { LocalTime } from "@/components/local-time";
import { HomeDashboard, type HomeWidgetContent } from "@/components/home-dashboard";
import type { HomeWidgetId } from "@/lib/home-layout";

const stageColors = [100, 86, 74, 62, 52, 44].map(
  (pct) => `color-mix(in srgb, var(--accent) ${pct}%, var(--surface))`,
);

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-md bg-[var(--bg)] px-4 py-6 text-center text-sm text-[var(--muted)]">{children}</p>;
}

function RowLabel({ row, className = "" }: { row: WidgetRow; className?: string }) {
  return row.href ? (
    <Link href={row.href} className={`hover:text-[var(--accent)] hover:underline ${className}`}>{row.label}</Link>
  ) : (
    <span className={className}>{row.label}</span>
  );
}

/** Horizontal bars with linked labels. Same rows as RowsTable, so the totals match. */
function Bars({ rows, unit, colors }: { rows: WidgetRow[]; unit: string; colors?: string[] }) {
  const largest = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((row, index) => (
        <li
          key={row.key}
          className="chart-motion flex items-center gap-3 rounded-md px-1.5 py-1 hover:bg-[var(--chart-hover)] sm:gap-4"
        >
          <RowLabel row={row} className="w-28 shrink-0 truncate text-[13px] text-[var(--text)] sm:w-[150px]" />
          <div
            className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-[4px]"
            style={{ background: "var(--chart-track)" }}
            role="img"
            aria-label={`${row.label}: ${row.value} ${unit}`}
          >
            <div
              className="h-full rounded-[4px]"
              style={{
                width: `${(row.value / largest) * 100}%`,
                minWidth: row.value > 0 ? 4 : 0,
                backgroundColor: colors?.[index % colors.length] ?? "var(--accent)",
              }}
            />
          </div>
          <span className="w-10 shrink-0 text-right text-[13px] font-medium tabular-nums">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}

function RowsTable({ rows, label, valueLabel, total, totalLabel }: { rows: WidgetRow[]; label: string; valueLabel: string; total: number; totalLabel: string }) {
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)]">
          <th scope="col" className="pb-2 pr-3 font-semibold">{label}</th>
          <th scope="col" className="w-28 pb-2 text-right font-semibold">{valueLabel}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-b border-[var(--border)]">
            <td className="min-w-0 py-2 pr-3"><RowLabel row={row} className="block truncate font-medium" /></td>
            <td className="py-2 text-right tabular-nums">{row.value}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" className="pt-2 text-left font-semibold">{totalLabel}</th>
          <td className="pt-2 text-right font-semibold tabular-nums">{total}</td>
        </tr>
      </tfoot>
    </table>
  );
}

export default async function Home() {
  const user = await requireUser();
  // Executives see summaries, not individual candidates: their Home is the executive dashboard (#105).
  const elsewhere = homeRedirect(user.permissions);
  if (elsewhere) redirect(elsewhere);
  const manage = can(user, "jobs.create");
  const ids = await visibleJobIds(user);
  const [work, team, stageCounts, savedLayout] = await Promise.all([
    myWork(user),
    teamActivity(user),
    ids !== null && ids.length === 0
      ? []
      : db()
          .select({ name: stages.name, total: count() })
          .from(applications)
          .leftJoin(stages, eq(applications.stageId, stages.id))
          .where(and(eq(applications.status, "active"), ids ? inArray(applications.jobId, ids) : undefined))
          .groupBy(stages.name),
    getHomeLayout(user.id),
  ]);
  // Fixed order (Applied → Offer) so the snapshot reads like a funnel; see pipelineSnapshot.
  const pipeline = pipelineRows(stageCounts.length ? pipelineSnapshot(stageCounts) : []);
  const pipelineTotal = widgetTotal(pipeline);
  const review = reviewRows(team.reviewByJob);
  const reviewTotal = team.reviewByJob.reduce((a, r) => a + r.n, 0);
  const first = user.name.split(" ")[0];
  const admin = can(user, "settings.manage");
  const checklist = admin ? await loadChecklist(user.id) : null;
  const setup = checklist && showChecklistOnHome(admin, checklist.steps, checklist.state)
    ? checklistSummary(checklist.steps)
    : null;

  const reviewFooter = team.reviewByJob.length > review.length
    ? <p className="muted mt-3 text-xs">Showing {review.length} of {team.reviewByJob.length} jobs. {reviewTotal} applications in all.</p>
    : null;

  const widgets: Record<HomeWidgetId, HomeWidgetContent> = {
    interviews: {
      action: <span className="muted text-xs">Upcoming</span>,
      body: work.upcoming.length === 0 ? (
        <Empty>No interviews scheduled for you.</Empty>
      ) : (
        <ul className="card-rows text-sm">
          {work.upcoming.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Link href={`/candidates/${i.candidateId}`} className="font-medium hover:underline">{i.candidate}</Link>
                <div className="muted truncate text-xs">{i.name} · {i.job}</div>
              </div>
              <span className="shrink-0 text-xs tabular-nums"><LocalTime iso={i.scheduledAt!.toISOString()} /></span>
            </li>
          ))}
        </ul>
      ),
    },
    tasks: {
      tour: "home-tasks",
      action: <span className="muted text-xs">Feedback you owe</span>,
      body: work.owed.length === 0 ? (
        <Empty>No tasks. You&apos;re all caught up.</Empty>
      ) : (
        <ul className="card-rows text-sm">
          {work.owed.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Link href={`/candidates/${i.candidateId}`} className="font-medium hover:underline">{i.candidate}</Link>
                <div className="muted truncate text-xs">{i.name} · {i.job}</div>
              </div>
              <span className="flex shrink-0 items-center gap-2">
                {i.overdue && <span className="data-status data-status-closed">Overdue</span>}
                <Link href={`/applications/${i.applicationId}/scorecard?interview=${i.id}`} className="btn btn-secondary !min-h-8 px-3 text-xs">Submit feedback</Link>
              </span>
            </li>
          ))}
        </ul>
      ),
    },
    pipeline: {
      subtitle: "Where active applications stand today",
      action: <span className="rounded-[7px] border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]">{pipelineTotal} active</span>,
      empty: pipeline.length === 0,
      chart: pipeline.length === 0 ? <Empty>No active applications yet.</Empty> : <Bars rows={pipeline} unit="active applications" colors={stageColors} />,
      table: pipeline.length === 0 ? <Empty>No active applications yet.</Empty> : (
        <RowsTable rows={pipeline} label="Stage" valueLabel="Active applications" total={pipelineTotal} totalLabel="Total active" />
      ),
    },
    activities: {
      body: (
        <ul className="card-rows text-sm">
          {[
            { label: "Application review", n: reviewTotal, href: "/candidates?status=active&stage=Applied" },
            { label: "Interviews to schedule", n: team.toSchedule, href: "/dashboards/jobs" },
            { label: "Overdue feedback", n: team.overdue, href: "/dashboards/jobs" },
            { label: "Active candidates", n: team.active, href: "/candidates?status=active" },
          ].map((row) => (
            <li key={row.label}>
              <Link href={row.href} className="flex items-center justify-between gap-3 hover:text-[var(--accent)]">
                <span>{row.label}</span>
                <span className={`tabular-nums ${row.n > 0 ? "font-semibold text-[var(--accent)]" : "muted"}`}>{row.n}</span>
              </Link>
            </li>
          ))}
        </ul>
      ),
    },
    review: {
      empty: review.length === 0,
      table: review.length === 0 ? <Empty>No applications waiting for review.</Empty> : (
        <div>
          <RowsTable rows={review} label="Job" valueLabel="Applications" total={reviewTotal} totalLabel="Total to review" />
          {reviewFooter}
        </div>
      ),
      chart: review.length === 0 ? <Empty>No applications waiting for review.</Empty> : (
        <div>
          <Bars rows={review} unit="applications to review" />
          <p className="mt-4 flex justify-between border-t border-[var(--border)] pt-2 text-sm font-semibold">
            <span>Total to review</span>
            <span className="tabular-nums">{reviewTotal}</span>
          </p>
          {reviewFooter}
        </div>
      ),
    },
    jobs: {
      action: <Link href="/jobs" className="text-xs font-semibold text-[var(--accent)] hover:underline">View all jobs</Link>,
      body: team.openJobs.length === 0 ? (
        <Empty>No open jobs.</Empty>
      ) : (
        <ul className="card-rows text-sm">
          {team.openJobs.map((j) => (
            <li key={j.id}>
              <Link href={`/jobs/${j.id}`} className="flex items-center justify-between gap-3 hover:text-[var(--accent)]">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{j.title}</span>
                  <span className="muted block truncate text-xs">{[j.department, j.location].filter(Boolean).join(" | ") || "No location"}</span>
                </span>
                <span className="shrink-0 tabular-nums">{j.active}</span>
              </Link>
            </li>
          ))}
        </ul>
      ),
    },
  };

  return (
    <HomeDashboard
      saved={savedLayout}
      roleDefault={homeLayoutFor(user.permissions)}
      widgets={widgets}
      heading={
        <div>
          <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.04em]">Home</h1>
          <p className="muted mt-1 text-sm">Welcome back, {first}. Here&apos;s what needs you today.</p>
        </div>
      }
      newJob={manage ? <Link href="/jobs/new" className="btn min-h-9 px-4 text-[13px]">+ New job</Link> : null}
      setup={setup && (
        <section className="dashboard-card flex flex-wrap items-center justify-between gap-3" aria-label="Finish setting up">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight">Finish setting up</h2>
            <p className="muted mt-0.5 text-sm">
              {setup.done} of {setup.total} steps done: company, job, careers, email, team, candidates, and interview plan.
            </p>
          </div>
          <Link href="/settings/setup" className="btn min-h-9 px-4 text-[13px]">Open setup checklist</Link>
        </section>
      )}
    />
  );
}
