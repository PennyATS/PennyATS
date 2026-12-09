import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { ActionForm, SubmitButton } from "@/components/form";
import { findMergeSuggestions, previewMerge } from "@/lib/candidate-merge";
import { MERGE_FIELDS, MERGE_FIELD_LABELS } from "@/lib/candidate-merge-rules";
import { isUuid } from "@/lib/validation";
import { mergeCandidatesAction } from "./actions";

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Review and merge two profiles that are the same person (#311). Nothing happens until a person
 * confirms on this page; the integrity engine only links here, it never merges.
 */
export default async function MergePage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser("candidates.edit");
  const sp = await searchParams;
  const keepId = one(sp.keep) ?? "";
  const mergeId = one(sp.merge) ?? "";
  const q = one(sp.q) ?? "";

  if (!isUuid(keepId)) {
    return <div className="max-w-2xl"><h1 className="text-2xl font-semibold tracking-tight">Merge profiles</h1>
      <p className="muted mt-2 text-sm">Open a candidate and choose <strong>Merge duplicate</strong> to start.</p></div>;
  }

  if (!isUuid(mergeId)) {
    const suggestions = await findMergeSuggestions(user, keepId, q);
    return <div className="max-w-2xl">
      <p className="text-sm"><Link href={`/candidates/${keepId}`} className="link">Back to the profile</Link></p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Merge a duplicate into this profile</h1>
      <p className="muted mt-1 text-sm">Pick the other profile. You will see both side by side and decide what to keep before anything changes.</p>
      <form className="mt-4 flex gap-2" role="search">
        <input type="hidden" name="keep" value={keepId} />
        <label className="sr-only" htmlFor="merge-q">Search by name or email</label>
        <input id="merge-q" name="q" defaultValue={q} placeholder="Search by name or email" className="input" />
        <button className="btn btn-secondary" type="submit">Search</button>
      </form>
      <h2 className="mt-6 text-sm font-semibold">{q ? "Search results" : "Possible duplicates"}</h2>
      {suggestions.length === 0 ? <p className="muted mt-2 text-sm">{q ? "No matches." : "No profiles with the same name, phone, or LinkedIn. Use the search."}</p> : (
        <ul className="mt-2 space-y-2 text-sm">
          {suggestions.map((s) => <li key={s.id} className="card flex items-center justify-between gap-3">
            <span>{s.fullName}{s.email ? <span className="muted"> · {s.email}</span> : null}<span className="muted"> · {s.why}</span></span>
            <Link className="link" href={`/candidates/merge?keep=${keepId}&merge=${s.id}`}>Review merge</Link>
          </li>)}
        </ul>
      )}
    </div>;
  }

  const preview = await previewMerge(user, { keepId, mergeId });
  if (!preview.ok) {
    return <div className="max-w-2xl"><h1 className="text-2xl font-semibold tracking-tight">Merge profiles</h1>
      <p role="alert" className="error mt-3 text-sm">{preview.error}</p>
      <p className="mt-3 text-sm"><Link href="/candidates" className="link">Back to candidates</Link></p></div>;
  }
  const { keep, merge, plan, differing } = preview;
  const blocked = plan.blockers.length > 0;
  const jobTitle = (jobId: string) => [...keep.applications, ...merge.applications].find((a) => a.jobId === jobId)?.jobTitle ?? "Job";

  return <div className="max-w-4xl">
    <p className="text-sm"><Link href={`/candidates/${keepId}`} className="link">Back to the profile</Link></p>
    <h1 className="mt-2 text-2xl font-semibold tracking-tight">Merge two profiles</h1>
    <p className="muted mt-1 text-sm">
      The profile on the left stays. The one on the right is merged into it and removed. Every application, note, email, interview, scorecard, tag and resume from both is kept.{" "}
      <Link className="link" href={`/candidates/merge?keep=${mergeId}&merge=${keepId}`}>Keep the right-hand profile instead</Link>
    </p>
    {blocked && <p role="alert" className="error mt-3 text-sm">{plan.blockers.join(" ")}</p>}

    <ActionForm action={mergeCandidatesAction.bind(null, keepId, mergeId)} className="mt-5 space-y-6">
      <section aria-labelledby="fields-title">
        <h2 id="fields-title" className="text-lg font-semibold">Contact details</h2>
        <table className="mt-2 w-full text-sm">
          <thead><tr className="text-left"><th className="py-1 pr-3">Field</th><th className="pr-3">Keep (left)</th><th>Merge (right)</th></tr></thead>
          <tbody>
            {MERGE_FIELDS.map((f) => {
              const a = keep.contact[f]; const b = merge.contact[f];
              const differs = differing.includes(f);
              return <tr key={f} className="border-t border-[var(--border)] align-top">
                <th scope="row" className="py-2 pr-3 text-left font-medium">{MERGE_FIELD_LABELS[f]}{differs && <span className="muted"> (differs)</span>}</th>
                <td className="pr-3"><label className="flex items-start gap-2"><input type="radio" name={`f_${f}`} value="keep" defaultChecked={!!a || !b} /> <span>{a ?? <span className="muted">empty</span>}</span></label></td>
                <td><label className="flex items-start gap-2"><input type="radio" name={`f_${f}`} value="merge" defaultChecked={!a && !!b} /> <span>{b ?? <span className="muted">empty</span>}</span></label></td>
              </tr>;
            })}
          </tbody>
        </table>
        <p className="muted mt-2 text-xs">Tags from both are combined. The left profile&apos;s resume stays; the right one&apos;s is kept as well{keep.hasResume && merge.hasResume ? " (shown as a previous resume)" : ""}.</p>
      </section>

      <section aria-labelledby="apps-title">
        <h2 id="apps-title" className="text-lg font-semibold">Applications</h2>
        <div className="mt-2 grid gap-4 sm:grid-cols-2 text-sm">
          {[["Left (stays)", keep], ["Right (merged in)", merge]].map(([label, side]) => {
            const s = side as typeof keep;
            return <div key={label as string} className="card"><h3 className="font-medium">{label as string}</h3>
              <ul className="mt-1 space-y-1">{s.applications.length ? s.applications.map((a) => <li key={a.id}>{a.jobTitle} <span className="muted">· {a.stageName ?? "No stage"} · {a.status}</span></li>) : <li className="muted">None</li>}</ul>
              <p className="muted mt-2 text-xs">{s.counts.notes} notes · {s.counts.emails} emails · {s.counts.interviews} interviews · {s.counts.scorecards} scorecards</p></div>;
          })}
        </div>
        {plan.conflicts.length > 0 && <div className="mt-4 space-y-3">
          <h3 className="text-sm font-semibold">Both applied to the same job</h3>
          <p className="muted text-xs">Only one application per job can stay. The other one&apos;s interviews, scorecards, notes, emails and history are moved onto it.</p>
          {plan.conflicts.map((c) => <fieldset key={c.jobId} className="card space-y-1 text-sm">
            <legend className="px-1 font-medium">{jobTitle(c.jobId)}</legend>
            <label className="flex items-center gap-2"><input type="radio" name={`w_${c.jobId}`} value="keep" defaultChecked={c.winnerId === c.keepApplicationId} /> Keep the left profile&apos;s application</label>
            <label className="flex items-center gap-2"><input type="radio" name={`w_${c.jobId}`} value="merge" defaultChecked={c.winnerId === c.mergeApplicationId} /> Keep the right profile&apos;s application</label>
            <p className="muted text-xs">Suggested: {c.winnerId === c.keepApplicationId ? "left" : "right"}. {c.reason}</p>
          </fieldset>)}
        </div>}
      </section>

      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirm" className="mt-1" /> I checked that these are the same person. I understand the merged profile is removed (its old link keeps working and points to the kept profile).</label>
      <SubmitButton>Merge profiles</SubmitButton>
    </ActionForm>
  </div>;
}
