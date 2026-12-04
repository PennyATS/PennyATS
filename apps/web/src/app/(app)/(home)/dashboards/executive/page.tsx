import type { ReactNode } from "react";
import { requireUser } from "@/lib/auth";
import { EXEC_PERIODS, execPeriodStart } from "@/lib/dashboard-data";
import { monthKey, monthLabel, monthRange, foldOther } from "@/lib/charts";
import { executiveOverview, executiveTable, readExecFilters, STALLED_DAYS, type ExecOverview, type Kpi } from "@/lib/executive-data";
import { stepConversion, type ExecTableId } from "@/lib/executive";
import { can } from "@/lib/permissions";
import { FEEDBACK_DUE_DAYS } from "@/lib/interviews";
import type { ReportTable } from "@/lib/reports";
import { BarChart, ChartToggle, ColumnChart, DonutChart, LineChart } from "@/components/charts";

export const metadata = { title: "Executive dashboard" };

function Change({ change }: { change: Kpi["change"] }) {
  if (!change) return null;
  if (change.delta === 0) return <p className="muted mt-1 text-center text-xs">No change from the previous period</p>;
  const up = change.delta > 0;
  const size = change.percent === null ? `${Math.abs(change.delta)}` : `${Math.abs(change.percent)}%`;
  return (
    <p className="muted mt-1 text-center text-xs tabular-nums">
      <span aria-hidden="true">{up ? "▲" : "▼"} </span>
      {up ? "Up" : "Down"} {size} from the previous period
    </p>
  );
}

function KpiTile({ kpi }: { kpi: Kpi }) {
  return (
    <div className="dashboard-card flex min-h-[132px] min-w-0 flex-col">
      <h2 className="muted text-[13px] font-medium" title={kpi.note}>{kpi.label}</h2>
      {kpi.value === null ? (
        <div className="m-auto flex flex-col items-center rounded-md border border-[var(--border)] bg-[var(--bg)] px-4 py-2 text-xs text-[var(--muted)]">
          <span aria-hidden="true">ⓘ</span>Not enough data
        </div>
      ) : (
        <div className="mt-auto text-center text-[40px] leading-none font-semibold tracking-[-0.04em] tabular-nums">
          {kpi.value}
          {kpi.unit && <span className="muted ml-1 text-sm font-normal tracking-normal">{kpi.unit}</span>}
        </div>
      )}
      <Change change={kpi.change} />
    </div>
  );
}

type Align = "left" | "right";

function DataTable({ table, align }: { table: ReportTable; align?: Align[] }) {
  const side = (i: number): Align => align?.[i] ?? (i === 0 ? "left" : "right");
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>{table.head.map((h, i) => <th key={h} className={side(i) === "right" ? "text-right" : "[overflow-wrap:anywhere]"}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i} className={side(i) === "right" ? "text-right tabular-nums" : "[overflow-wrap:anywhere]"}>{cell === null ? "-" : cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Section({ id, title, note, csv, children }: { id: string; title: string; note?: string; csv?: string; children: ReactNode }) {
  return (
    <section className="report-section relative min-w-0 !p-5" aria-labelledby={`${id}-title`}>
      {/* The chart/table toggle sits in the top-right corner, so the header leaves room for it. */}
      <div className="min-w-0 pr-24">
        <h3 id={`${id}-title`} className="text-[15px] font-semibold">{title}</h3>
        {note && <p className="muted mt-0.5 text-xs">{note}</p>}
      </div>
      <div className="mt-4 min-w-0">{children}</div>
      {csv && (
        <div className="mt-3 flex justify-end">
          <a href={csv} className="btn btn-secondary !px-2.5 !py-1 text-xs" download>Download CSV</a>
        </div>
      )}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="muted text-sm">{children}</p>;
const Group = ({ title }: { title: string }) => <h2 className="dashboard-card !py-3.5 text-[15px] font-semibold">{title}</h2>;

export default async function ExecutiveDashboard({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; department?: string; location?: string; compare?: string }>;
}) {
  const user = await requireUser("dashboards.executive");
  const filters = readExecFilters(await searchParams);
  const data: ExecOverview = await executiveOverview(user, filters);
  const canExport = can(user, "reports.export");
  const query = new URLSearchParams({ period: filters.period });
  if (filters.department) query.set("department", filters.department);
  if (filters.location) query.set("location", filters.location);
  const csv = (id: ExecTableId) => (canExport ? `/api/dashboards/executive/${id}?${query}` : undefined);
  const table = (id: ExecTableId) => executiveTable(data, id);

  // Hires by department and by month, dated by when each person was hired.
  const byDept = new Map<string, number>();
  for (const h of data.hires) byDept.set(h.department ?? "No department", (byDept.get(h.department ?? "No department") ?? 0) + 1);
  const deptRows = [...byDept.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  const total = data.hires.length;
  const start = execPeriodStart(filters.period) ?? (total ? new Date(Math.min(...data.hires.map((h) => h.at.getTime()))) : new Date());
  const months = monthRange(start, new Date());
  const shown = foldOther(deptRows, 7).map((r) => r.label);
  const keyOf = (d: string) => (shown.includes(d) ? d : "Other");
  const series = shown.map((name) => ({
    name,
    values: months.map((m) => data.hires.filter((h) => monthKey(h.at) === m && keyOf(h.department ?? "No department") === name).length),
  }));

  const steps = stepConversion(data.funnel);
  let worstStep = -1;
  steps.forEach((s, i) => { if (s !== null && (worstStep === -1 || s < steps[worstStep]!)) worstStep = i; });
  const speedRows = data.stageSpeed.filter((r) => r.medianDays !== null).map((r) => ({ label: r.stage, value: r.medianDays as number }));
  const sourceRows = data.sources.slice(0, 8).map((r) => ({ label: r.source, value: r.applicants }));
  const leaveRows = foldOther(data.leave.map((r) => ({ label: r.reason, value: r.count })), 7);
  const weekly = data.process.weekly;
  const noApplicants = data.applicants === 0;

  return (
    <div className="min-w-0 space-y-5">
      <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.04em]">Executive dashboard</h1>

      <form className="dashboard-card flex min-w-0 flex-wrap items-end gap-3 !py-4" aria-label="Filters">
        <div className="min-w-0 max-w-full">
          <label htmlFor="period" className="label">Period</label>
          <select id="period" name="period" defaultValue={filters.period} className="input max-w-full">
            {Object.entries(EXEC_PERIODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="min-w-0 max-w-full">
          <label htmlFor="department" className="label">Department</label>
          <select id="department" name="department" defaultValue={filters.department ?? ""} className="input max-w-full">
            <option value="">All departments</option>
            {data.departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <div className="min-w-0 max-w-full">
          <label htmlFor="location" className="label">Location</label>
          <select id="location" name="location" defaultValue={filters.location ?? ""} className="input max-w-full">
            <option value="">All locations</option>
            {data.locations.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" name="compare" value="1" defaultChecked={filters.compare} disabled={filters.period === "all"} />
          Compare with the previous period
        </label>
        <button type="submit" className="btn btn-secondary">Apply</button>
      </form>

      <p className="muted text-xs">
        {data.periodLabel}. Applicant sections count people who applied in this period; hires are dated by when they were hired.
        Offers aren&apos;t tracked, so there is no offer acceptance rate. Everything here is a count or a median, never an individual candidate.
      </p>

      <section aria-label="Key numbers" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.kpis.map((k) => <KpiTile key={k.label} kpi={k} />)}
      </section>

      <Group title="Hiring plan" />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Section id="plan" title="Open positions by department" note="Positions on open roles, hires made against them, and what is still open." csv={csv("plan")}>
          {data.plan.length === 0 ? <Empty>No open roles.</Empty> : <DataTable table={table("plan")} />}
        </Section>
        <Section id="ages" title="How long roles have been open" csv={csv("ages")}>
          <ChartToggle id="exec-ages" graph={<BarChart rows={data.ages} />} table={<DataTable table={table("ages")} />} />
        </Section>
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Section id="late" title="Roles past their target start date" note="Open roles that still have open positions.">
          {data.late.length === 0 ? <Empty>No open role is past its target start date.</Empty> : (
            <DataTable table={{ head: ["Role", "Department", "Open positions", "Days past"], rows: data.late.slice(0, 8).map((r) => [r.title, r.department, r.stillOpen, r.days]) }} align={["left", "left", "right", "right"]} />
          )}
        </Section>
        <Section id="oldest" title="Longest-open roles">
          {data.oldest.length === 0 ? <Empty>No open roles.</Empty> : (
            <DataTable table={{ head: ["Role", "Department", "Days open"], rows: data.oldest.map((r) => [r.title, r.department, r.days]) }} align={["left", "left", "right"]} />
          )}
        </Section>
      </div>

      <Group title="Pipeline" />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Section id="funnel" title="Where candidates are in the process" note="How many applicants reached each stage, across the selected roles." csv={csv("funnel")}>
          {noApplicants ? <Empty>No applicants in this period.</Empty> : (
            <>
              <ChartToggle
                id="exec-funnel"
                graph={<BarChart rows={data.funnel.map((r) => ({ label: r.label, value: r.count }))} />}
                table={<DataTable table={table("funnel")} />}
              />
              {worstStep > 0 && (
                <p className="muted mt-3 text-xs [overflow-wrap:anywhere]">
                  Biggest drop-off: {data.funnel[worstStep - 1].label} to {data.funnel[worstStep].label} ({steps[worstStep]}% continue).
                </p>
              )}
            </>
          )}
        </Section>
        <Section id="speed" title="Where candidates wait" note="Median days spent in each stage, from completed stays. Hidden below 3 stays." csv={csv("speed")}>
          {speedRows.length === 0 ? <Empty>Not enough completed stays to show a median.</Empty> : (
            <ChartToggle id="exec-speed" graph={<BarChart rows={speedRows} unit=" days" />} table={<DataTable table={table("speed")} />} />
          )}
        </Section>
      </div>

      <Section id="trend" title="Applicants and hires by month" note="Applicants by the month they applied, and hires by the month they were hired.">
        {data.trend.length < 2 ? <Empty>Not enough history to show a trend yet.</Empty> : (
          <ChartToggle
            id="exec-trend"
            graph={<LineChart labels={data.trend.map((r) => monthLabel(r.month))} series={[{ name: "Applicants", values: data.trend.map((r) => r.applications) }, { name: "Hires", values: data.trend.map((r) => r.hires) }]} />}
            table={<DataTable table={{ head: ["Month", "Applicants", "Hires"], rows: data.trend.map((r) => [monthLabel(r.month), r.applications, r.hires]) }} />}
          />
        )}
      </Section>

      <Section id="hire-speed" title="Time to hire by month" note="Median days from applying to hire, by the month of the hire. Months with fewer than 3 hires are left out.">
        {data.hireSpeed.length < 2 ? <Empty>Not enough hires to show a trend yet.</Empty> : (
          <ChartToggle
            id="exec-hire-speed"
            graph={<LineChart labels={data.hireSpeed.map((r) => monthLabel(r.month))} series={[{ name: "Median days to hire", values: data.hireSpeed.map((r) => r.medianDays) }]} unit=" days" />}
            table={<DataTable table={{ head: ["Month", "Hires", "Median days"], rows: data.hireSpeed.map((r) => [monthLabel(r.month), r.hires, r.medianDays]) }} />}
          />
        )}
      </Section>

      <Group title="Hires" />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <Section id="dept" title="Hires by department">
          {deptRows.length === 0 ? <Empty>No hires in this period.</Empty> : (
            <DataTable
              table={{ head: ["Department", "Percent", "Count"], rows: deptRows.map((r) => [r.label, `${((r.value / total) * 100).toFixed(1)}%`, r.value]) }}
            />
          )}
        </Section>
        <Section id="monthly" title="Monthly hires by department">
          <ChartToggle
            id="exec-monthly"
            graph={<ColumnChart labels={months.map(monthLabel)} series={series} />}
            table={
              <DataTable
                table={{ head: ["Month", ...series.map((s) => s.name)], rows: months.map((m, i) => [monthLabel(m), ...series.map((s) => s.values[i])]) }}
              />
            }
          />
        </Section>
      </div>

      <Group title="Sources and drop-off" />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Section id="sources" title="Where applicants come from" note="Top sources by applicants. The table includes hires and hire rate." csv={csv("sources")}>
          {sourceRows.length === 0 ? <Empty>No applicants in this period.</Empty> : (
            <ChartToggle id="exec-sources" graph={<BarChart rows={sourceRows} />} table={<DataTable table={table("sources")} />} />
          )}
        </Section>
        <Section id="leave" title="Why candidates leave" note="Rejection reasons, plus candidates who withdrew." csv={csv("reasons")}>
          {leaveRows.length === 0 ? <Empty>No rejections or withdrawals in this period.</Empty> : (
            <ChartToggle id="exec-leave" graph={<DonutChart rows={leaveRows} centerLabel="candidates" />} table={<DataTable table={table("reasons")} />} />
          )}
        </Section>
      </div>

      <Group title="Process health" />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Section id="weekly" title="Interviews per week" note="The last 8 weeks, weeks starting Monday.">
          <ChartToggle
            id="exec-weekly"
            graph={<ColumnChart labels={weekly.map((w) => w.label)} series={[{ name: "Interviews", values: weekly.map((w) => w.value) }]} />}
            table={<DataTable table={{ head: ["Week of", "Interviews"], rows: weekly.map((w) => [w.label, w.value]) }} />}
          />
        </Section>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-1">
          <KpiTile kpi={{ label: "Interviews waiting on feedback", value: data.process.overdueFeedback, note: `Held more than ${FEEDBACK_DUE_DAYS} days ago with at least one scorecard missing.` }} />
          <KpiTile kpi={{ label: "Stalled candidates", value: data.process.stalled, note: `Active candidates who have not changed stage in ${STALLED_DAYS} days.` }} />
        </div>
      </div>
    </div>
  );
}
