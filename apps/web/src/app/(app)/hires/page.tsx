import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { HIRE_STATUSES, HIRE_STATUS_LABELS, isHireStatus, missingHireFields } from "@/lib/hire-rules";
import { canBackfillHires, countBackfillCandidates, listHires } from "@/lib/hires";
import { backfillHiresAction } from "./actions";

/**
 * Hires (#268): everyone whose application was hired, on the jobs the viewer can see. Reading
 * needs `onboarding.view`; the same job visibility as the pipeline applies, so a confidential
 * job's hires never show to people who can't see the job.
 */
export default async function HiresPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser("onboarding.view");
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const status = isHireStatus(one(params.status)) ? (one(params.status) as (typeof HIRE_STATUSES)[number]) : undefined;
  const incomplete = one(params.incomplete) === "1";
  const rows = await listHires(user, { status, incomplete: incomplete || undefined, limit: 100 });
  const backfillable = canBackfillHires(user) ? await countBackfillCandidates(user) : 0;

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Hires</h1>
      <p className="muted mt-1 max-w-3xl text-sm">
        Everyone whose application was hired, on the way to their first day. A hire is created when you mark an application
        hired; details you skip are flagged here so you can fill them in later. Nothing on this page emails anyone.
      </p>

      <form className="card mt-4 flex flex-wrap items-end gap-3 !p-4 text-sm" role="search" aria-label="Filter hires">
        <label className="flex flex-col gap-1">
          <span className="muted text-xs">Status</span>
          <select name="status" defaultValue={status ?? ""} className="input">
            <option value="">Any status</option>
            {HIRE_STATUSES.map((s) => (
              <option key={s} value={s}>{HIRE_STATUS_LABELS[s]}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="incomplete" value="1" defaultChecked={incomplete} />
          <span>Only hires with missing details</span>
        </label>
        <button className="btn btn-secondary" type="submit">Filter</button>
      </form>

      {rows.length === 0 ? (
        <p className="muted mt-6 text-sm">No hires to show{status || incomplete ? " for this filter" : " yet"}.</p>
      ) : (
        <div className="card mt-4 overflow-x-auto !p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th scope="col" className="px-4 py-2 font-medium">Person</th>
                <th scope="col" className="px-4 py-2 font-medium">Job</th>
                <th scope="col" className="px-4 py-2 font-medium">Status</th>
                <th scope="col" className="px-4 py-2 font-medium">Start date</th>
                <th scope="col" className="px-4 py-2 font-medium">Manager</th>
                <th scope="col" className="px-4 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ hire, candidateName, jobTitle, managerName }) => {
                const missing = missingHireFields(hire);
                return (
                  <tr key={hire.id} className="border-t border-[var(--border)]">
                    <td className="px-4 py-2"><Link className="font-medium text-[var(--accent)] hover:underline" href={`/hires/${hire.id}`}>{candidateName}</Link></td>
                    <td className="px-4 py-2">{jobTitle}</td>
                    <td className="px-4 py-2">{HIRE_STATUS_LABELS[hire.status]}</td>
                    <td className="px-4 py-2">{hire.startDate ?? <span className="muted">Not set</span>}</td>
                    <td className="px-4 py-2">{managerName ?? <span className="muted">Not set</span>}</td>
                    <td className="px-4 py-2">{missing.length === 0 ? "Complete" : `${missing.length} missing`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {backfillable > 0 && (
        <section className="card mt-8 max-w-2xl">
          <h2 className="text-lg font-semibold">Earlier hires</h2>
          <p className="muted mt-1 text-sm">
            {backfillable} {backfillable === 1 ? "application was" : "applications were"} hired before hire records existed. Creating
            records for them is your decision, so it never happens on its own. They start as pending, send no webhook events,
            and nobody is emailed or notified. The action is recorded in the audit log.
          </p>
          <ActionForm action={backfillHiresAction} className="mt-3">
            <SubmitButton variant="secondary">Create missing hire records</SubmitButton>
          </ActionForm>
        </section>
      )}
    </>
  );
}
