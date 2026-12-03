import assert from "node:assert/strict";
import test from "node:test";
import {
  changeFrom, companyFunnel, hireSpeedByMonth, MIN_SAMPLES, oldestRoles, pastTargetStart, planByDepartment,
  previousWindowStart, roleAges, sourceQuality, splitWindows, stageSpeed, stepConversion, weeklyCounts, whyCandidatesLeave,
  funnelTable, type ExecJob,
} from "./executive";
import { daysToHire, funnel, median, rejectionReasons, sources, summarizeJob, timeInStage, type ReportApp, type ReportEvent, type ReportStage } from "./reports";

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const NOW = D("2026-12-01");

const stages: ReportStage[] = [
  { id: "a1", jobId: "A", name: "Applied", position: 0 }, { id: "a2", jobId: "A", name: "Screen", position: 1 }, { id: "a3", jobId: "A", name: "Interview", position: 2 },
  { id: "b1", jobId: "B", name: "Applied", position: 0 }, { id: "b2", jobId: "B", name: "Screen", position: 1 },
];
let n = 0;
function app(jobId: string, status: ReportApp["status"], appliedAt: string, source: string | null = "Referral", reason: string | null = null): ReportApp {
  return { id: `app${++n}`, jobId, status, source, appliedAt: D(appliedAt), stageId: jobId === "A" ? "a1" : "b1", rejectionReason: reason };
}
const moved = (a: ReportApp, from: string, to: string, at: string): ReportEvent => ({ applicationId: a.id, type: "stage_changed", data: { from, to }, createdAt: D(at) });
const hired = (a: ReportApp, at: string): ReportEvent => ({ applicationId: a.id, type: "hired", data: {}, createdAt: D(at) });

// Job A: 4 applicants (2 reach Screen, 1 hired). Job B: 2 applicants (1 reaches Screen).
const a1 = app("A", "hired", "2026-09-01"), a2 = app("A", "active", "2026-09-05"), a3 = app("A", "rejected", "2026-09-10", "Agency", "Not enough experience"), a4 = app("A", "withdrawn", "2026-10-01");
const b1 = app("B", "active", "2026-10-05"), b2 = app("B", "rejected", "2026-10-06", "Agency");
const apps = [a1, a2, a3, a4, b1, b2];
const events = [
  moved(a1, "a1", "a2", "2026-09-03"), moved(a1, "a2", "a3", "2026-09-10"), hired(a1, "2026-09-20"),
  moved(a2, "a1", "a2", "2026-09-08"), moved(a3, "a1", "a2", "2026-09-12"),
  moved(b1, "b1", "b2", "2026-10-08"),
];
const input = { apps, events, stages };

test("company funnel adds up the per-job Reports funnel by stage name", () => {
  const rows = companyFunnel(input);
  const jobA = funnel(stages.filter((s) => s.jobId === "A"), apps.filter((a) => a.jobId === "A"), events);
  const jobB = funnel(stages.filter((s) => s.jobId === "B"), apps.filter((a) => a.jobId === "B"), events);
  const sum = (label: string) => [...jobA, ...jobB].filter((r) => r.label === label).reduce((t, r) => t + r.count, 0);
  assert.deepEqual(rows.map((r) => r.label), ["Applied", "Screen", "Interview", "Hired"]);
  for (const r of rows) assert.equal(r.count, sum(r.label), r.label);
  assert.equal(rows[0].count, apps.length);
  assert.equal(rows.at(-1)!.count, apps.filter((a) => a.status === "hired").length);
  assert.deepEqual(companyFunnel({ apps: [], events: [], stages }), []);
});

test("step conversion is relative to the previous stage and never divides by zero", () => {
  assert.deepEqual(stepConversion([{ label: "A", count: 10, percent: 100 }, { label: "B", count: 5, percent: 50 }, { label: "C", count: 0, percent: 0 }, { label: "D", count: 0, percent: 0 }]), [null, 50, 0, null]);
  assert.equal(funnelTable(companyFunnel(input)).rows.length, 4);
});

test("sections agree with the Reports calculations on the same rows", () => {
  assert.deepEqual(sourceQuality(apps, events).map((r) => [r.source, r.applicants, r.hired]), sources(apps, events).map((r) => [r.source, r.applicants, r.hired]));
  assert.deepEqual(whyCandidatesLeave(apps).filter((r) => r.reason !== "Withdrew their application"), rejectionReasons(apps));
  assert.equal(whyCandidatesLeave(apps).find((r) => r.reason === "Withdrew their application")?.count, 1);
  assert.deepEqual(stageSpeed(input).map((r) => r.stage), timeInStage(stages, apps, events).map((r) => r.stage));
  assert.equal(summarizeJob(apps, events).hired, 1);
});

test("medians over fewer than MIN_SAMPLES people are hidden", () => {
  assert.ok(stageSpeed(input).every((r) => r.medianDays === null || r.samples >= MIN_SAMPLES));
  assert.deepEqual(hireSpeedByMonth(apps, events), []);
});

test("hire speed by month matches the Reports median when every month has enough hires", () => {
  const rows: ReportApp[] = [], ev: ReportEvent[] = [];
  for (const [applied, hire] of [["2026-01-01", "2026-01-11"], ["2026-01-02", "2026-01-22"], ["2026-01-03", "2026-01-13"], ["2026-02-01", "2026-02-06"], ["2026-02-02", "2026-02-07"], ["2026-02-03", "2026-02-08"]]) {
    const a = app("A", "hired", applied); rows.push(a); ev.push(hired(a, hire));
  }
  const result = hireSpeedByMonth(rows, ev);
  assert.deepEqual(result.map((r) => [r.month, r.hires, r.medianDays]), [["2026-01", 3, 10], ["2026-02", 3, 5]]);
  assert.equal(median(daysToHire(rows, ev)), 7.5);
});

test("windows split applicants into this period and the one before, with matching events", () => {
  const start = D("2026-10-01");
  const prev = previousWindowStart(start, NOW);
  assert.equal(prev?.getTime(), start.getTime() - (NOW.getTime() - start.getTime()));
  const { current, previous } = splitWindows(input, start, prev);
  assert.equal(current.apps.length + (previous?.apps.length ?? 0) <= apps.length, true);
  assert.ok(current.apps.every((a) => a.appliedAt >= start));
  assert.ok(previous!.apps.every((a) => a.appliedAt < start && a.appliedAt >= prev!));
  assert.ok(current.events.every((e) => current.apps.some((a) => a.id === e.applicationId)));
  assert.equal(splitWindows(input, null, null).previous, null);
  assert.equal(splitWindows(input, null, null).current.apps.length, apps.length);
});

test("change from the previous period", () => {
  assert.deepEqual(changeFrom(12, 10), { delta: 2, percent: 20 });
  assert.deepEqual(changeFrom(3, 0), { delta: 3, percent: null });
  assert.equal(changeFrom(null, 4), null);
  assert.equal(changeFrom(4, null), null);
});

const job = (id: string, over: Partial<ExecJob> = {}): ExecJob => ({
  id, title: `Job ${id}`, department: "Engineering", location: null, status: "open", headcount: 2, targetStartDate: null, createdAt: D("2026-10-01"), ...over,
});

test("plan by department counts positions, hires against them, and what is still open", () => {
  const jobs = [job("1", { headcount: 3 }), job("2", { headcount: null }), job("3", { department: null, headcount: 1 }), job("4", { status: "closed" })];
  const rows = planByDepartment(jobs, new Map([["1", 1], ["2", 5], ["4", 9]]));
  assert.deepEqual(rows.find((r) => r.department === "Engineering"), { department: "Engineering", openRoles: 2, positions: 4, filled: 2, stillOpen: 2 });
  assert.deepEqual(rows.find((r) => r.department === "No department"), { department: "No department", openRoles: 1, positions: 1, filled: 0, stillOpen: 1 });
  assert.equal(rows.some((r) => r.openRoles === 0), false);
});

test("role ages, oldest roles, and roles past their target start", () => {
  const jobs = [job("1", { createdAt: D("2026-11-20") }), job("2", { createdAt: D("2026-10-15") }), job("3", { createdAt: D("2026-09-01"), targetStartDate: "2026-11-01" }), job("4", { createdAt: D("2026-01-01"), status: "closed" })];
  assert.deepEqual(roleAges(jobs, NOW).map((r) => r.value), [1, 1, 0, 1]);
  assert.deepEqual(oldestRoles(jobs, NOW, 2).map((r) => r.title), ["Job 3", "Job 2"]);
  const late = pastTargetStart(jobs, new Map([["3", 1]]), NOW);
  assert.deepEqual(late.map((r) => [r.title, r.stillOpen, r.days]), [["Job 3", 1, 30]]);
  assert.deepEqual(pastTargetStart(jobs, new Map([["3", 2]]), NOW), []);
});

test("weekly counts cover exactly the last eight weeks, Monday to Sunday", () => {
  const result = weeklyCounts([D("2026-12-01"), D("2026-11-30"), D("2026-11-24"), D("2026-09-01")], NOW, 8);
  assert.equal(result.length, 8);
  assert.equal(result.reduce((t, r) => t + r.value, 0), 3);
  assert.deepEqual(result.slice(-2).map((r) => r.value), [1, 2]);
});
