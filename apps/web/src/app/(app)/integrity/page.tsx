import Link from "next/link";
import { asc, inArray } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { LocalTime } from "@/components/local-time";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { visibleJobIds } from "@/lib/hiring";
import { listFindingsForReview, REVIEW_PAGE_SIZE } from "@/lib/integrity";
import {
  hasReviewFilters,
  readReviewFilters,
  REVIEW_STATUSES,
  reviewFiltersQuery,
  RULE_OPTIONS,
  SEVERITY_LABEL,
  STATUS_LABEL,
} from "@/lib/integrity/review-filters";

/**
 * Integrity review (#217): open observations across every candidate the viewer can see, so a
 * reviewer can work through them. A plain GET form, so each filtered view has a link, and links
 * into a candidate carry it back. Ordered "needs review" first; there is no score.
 */
export default async function IntegrityReviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser("integrity.view");
  const filters = readReviewFilters(await searchParams);
  const ids = await visibleJobIds(user);
  const [rows, jobList] = await Promise.all([
    listFindingsForReview(user, filters),
    ids !== null && ids.length === 0
      ? []
      : db()
          .select({ id: jobs.id, title: jobs.title, status: jobs.status })
          .from(jobs)
          .where(ids ? inArray(jobs.id, ids) : undefined)
          .orderBy(asc(jobs.title)),
  ]);
  const list = rows ?? [];
  const query = reviewFiltersQuery(filters);
  const candidateHref = (id: string) => `/candidates/${id}/integrity?review=1${query ? `&${query}` : ""}`;
  const filtered = hasReviewFilters(filters);

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Integrity review</h1>
      <p className="muted mt-1 max-w-3xl text-sm">
        Observations from the integrity checks, for a person to look at. They are not conclusions about anyone, and reviewing
        them never changes an application.{" "}
        {list.length === REVIEW_PAGE_SIZE ? `Showing the first ${REVIEW_PAGE_SIZE}.` : `${list.length} ${list.length === 1 ? "observation" : "observations"}.`}
      </p>

      <form className="card mt-4 flex flex-wrap items-end gap-3 !p-4 text-sm" role="search" aria-label="Filter observations">
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">Status</span>
          <select name="status" defaultValue={filters.status} className="input">
            {REVIEW_STATUSES.map((s) => (
              <option key={s} value={s}>{STATUS_LABEL[s]}</option>
            ))}
            <option value="all">Any status</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">Level</span>
          <select name="severity" defaultValue={filters.severity ?? ""} className="input">
            <option value="">Any level</option>
            <option value="needs_review">{SEVERITY_LABEL.needs_review}</option>
            <option value="info">{SEVERITY_LABEL.info}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">Check</span>
          <select name="rule" defaultValue={filters.rule ?? ""} className="input max-w-xs">
            <option value="">Any check</option>
            {RULE_OPTIONS.map((r) => (
              <option key={r.id} value={r.id}>{r.title}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">Job</span>
          <select name="job" defaultValue={filters.job ?? ""} className="input max-w-xs">
            <option value="">Any job</option>
            {jobList.map((j) => (
              <option key={j.id} value={j.id}>{j.title}{j.status !== "open" ? ` (${j.status})` : ""}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">First seen from</span>
          <input type="date" name="from" defaultValue={filters.from} className="input" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">First seen to</span>
          <input type="date" name="to" defaultValue={filters.to} className="input" />
        </label>
        <button type="submit" className="btn">Filter</button>
        {filtered && <Link href="/integrity" className="btn btn-secondary">Clear</Link>}
      </form>

      <div className="data-table-scroll mt-4 rounded-lg">
        <table className="data-table w-full min-w-[860px]">
          <thead>
            <tr>
              <th className="px-2.5">Candidate</th>
              <th className="px-2.5">Observation</th>
              <th className="px-2.5">Level</th>
              <th className="px-2.5">Status</th>
              <th className="px-2.5">First seen</th>
              <th className="px-2.5">Last seen</th>
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan={6} className="data-empty">
                  {filtered ? "No observations match these filters." : "No open observations. Nothing to review right now."}
                </td>
              </tr>
            ) : (
              list.map((r) => (
                <tr key={r.findingId}>
                  <td>
                    <Link href={candidateHref(r.candidateId)} className="data-job-title">{r.candidateName}</Link>
                  </td>
                  <td>{r.title}</td>
                  <td><span className={`level level-${r.severity}`}>{SEVERITY_LABEL[r.severity]}</span></td>
                  <td>{STATUS_LABEL[r.status]}</td>
                  <td><LocalTime iso={r.firstSeenAt.toISOString()} withTime={false} /></td>
                  <td><LocalTime iso={r.lastSeenAt.toISOString()} withTime={false} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
