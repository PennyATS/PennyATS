import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { CandidateTabs } from "@/components/candidate-tabs";
import { ActionForm, SubmitButton } from "@/components/form";
import { LocalTime } from "@/components/local-time";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getEmailVerificationSettings } from "@/lib/email-verification";
import { loadCandidateIntegrity, type FindingView } from "@/lib/integrity";
import { readReviewFilters, reviewFiltersQuery, ruleMeta, SEVERITY_LABEL, STATUS_LABEL } from "@/lib/integrity/review-filters";
import { can } from "@/lib/permissions";
import { isUuid } from "@/lib/validation";
import { recheckAction, reviewFindingAction, sendConfirmationAction } from "./actions";

const TRIGGER_LABEL: Record<string, string> = { apply: "Application", add: "Added by a person", import: "CSV import", manual: "Rechecked by hand" };
const RUN_LABEL = { completed: "Completed", partial: "Could not fully run", failed: "Could not run" } as const;
const ACTION_LABEL = { reviewed: "Marked reviewed", dismissed: "Dismissed", resolved: "Resolved", reopened: "Reopened" } as const;

/**
 * A candidate's Integrity tab (#217): observations from the native checks, the evidence behind
 * each, and a person's review. Observations are prompts to look, never conclusions; nothing here
 * changes an application, stage, or rejection, and the page never says "fraud" or "fake".
 */
export default async function CandidateIntegrityPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const user = await requireUser("integrity.view");
  if (!isUuid(id)) notFound();
  const view = await loadCandidateIntegrity(user, id);
  if (!view.ok) notFound();
  const [[candidate], email] = await Promise.all([
    db().select({ name: candidates.fullName, email: candidates.email }).from(candidates).where(eq(candidates.id, id)),
    getEmailVerificationSettings(),
  ]);
  if (!candidate) notFound();

  const sp = await searchParams;
  const fromReview = sp.review === "1";
  const reviewQuery = fromReview ? reviewFiltersQuery(readReviewFilters(sp)) : "";
  const tabQuery = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : []))).toString();
  const review = can(user, "integrity.review");
  // Merging (#311) is a separate permission check from reviewing: it needs to edit and see every candidate.
  const merge = can(user, "candidates.edit") && can(user, "candidates.view_all");

  const open = view.findings.filter((f) => f.status === "open");
  const decided = view.findings.filter((f) => f.status !== "open" && f.status !== "not_observed");
  const gone = view.findings.filter((f) => f.status === "not_observed");
  const lastRun = view.runs[0];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{candidate.name}</h1>
        {fromReview && (
          <Link href={`/integrity${reviewQuery ? `?${reviewQuery}` : ""}`} className="btn btn-secondary">
            Back to integrity review
          </Link>
        )}
      </div>
      <CandidateTabs candidateId={id} current="integrity" query={tabQuery} showIntegrity openCount={open.length} />

      <section className="card mt-6 text-sm" aria-labelledby="checks-title">
        <div className="card-header flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="checks-title" className="card-title">Integrity checks</h2>
            <p className="card-note max-w-2xl">
              These checks compare this record with others in your workspace. Each observation is something a person may want to
              look at, not a conclusion about the candidate. Nothing here changes an application.
            </p>
          </div>
          {review && (
            <ActionForm action={recheckAction.bind(null, id)} className="space-y-2">
              <SubmitButton variant="secondary">Recheck now</SubmitButton>
            </ActionForm>
          )}
        </div>
        {view.neverChecked ? (
          <p className="muted">No check has run for this candidate yet.</p>
        ) : view.lastRunIncomplete ? (
          <p role="note" className="inset" style={{ background: "var(--warn-bg)", borderColor: "var(--warn-border)", color: "var(--warn-text)" }}>
            The last check could not fully run, so this list may be incomplete. It is not a clean result.
          </p>
        ) : (
          <p className="muted">
            Last checked <LocalTime iso={lastRun.startedAt.toISOString()} />.{" "}
            {open.length === 0 ? "Nothing open to look at." : `${open.length} open ${open.length === 1 ? "observation" : "observations"}.`}
          </p>
        )}
      </section>

      {email.enabled && (
        <section className="card mt-4 text-sm" aria-labelledby="email-confirm-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="email-confirm-title" className="card-title">Email confirmation</h2>
              <p className="card-note">
                {view.emailVerification.status === "verified" ? (
                  <>Confirmed by the candidate <LocalTime iso={view.emailVerification.at.toISOString()} />.</>
                ) : view.emailVerification.status === "pending" ? (
                  <>Link sent <LocalTime iso={view.emailVerification.sentAt.toISOString()} />. Not confirmed yet.</>
                ) : (
                  <>Not confirmed. This is a neutral status: most candidates are never asked.</>
                )}
              </p>
            </div>
            {review && candidate.email && view.emailVerification.status !== "verified" && (
              <ActionForm action={sendConfirmationAction.bind(null, id)} className="space-y-2">
                <SubmitButton variant="secondary">Send confirmation link</SubmitButton>
              </ActionForm>
            )}
          </div>
        </section>
      )}

      <FindingGroup title="Open" findings={open} candidateId={id} review={review} merge={merge} empty="No open observations." />
      {decided.length > 0 && <FindingGroup title="Reviewed" findings={decided} candidateId={id} review={review} merge={merge} />}
      {gone.length > 0 && (
        <details className="mt-6">
          <summary className="link cursor-pointer text-sm">No longer observed ({gone.length})</summary>
          <p className="muted mt-1 text-xs">A later check did not see these again, for example because a record changed. They are kept for history.</p>
          <FindingGroup title="No longer observed" hideTitle findings={gone} candidateId={id} review={review} merge={merge} />
        </details>
      )}

      {view.runs.length > 0 && (
        <section className="card mt-8 text-sm" aria-labelledby="runs-title">
          <h2 id="runs-title" className="card-title">Check history</h2>
          <div className="data-table-scroll mt-3 rounded-lg">
            <table className="data-table w-full">
              <thead>
                <tr>
                  <th className="px-2.5">When</th>
                  <th className="px-2.5">Started by</th>
                  <th className="px-2.5">Result</th>
                  <th className="px-2.5">Observations</th>
                </tr>
              </thead>
              <tbody>
                {view.runs.map((r, i) => (
                  <tr key={i}>
                    <td><LocalTime iso={r.startedAt.toISOString()} /></td>
                    <td>{TRIGGER_LABEL[r.trigger] ?? r.trigger}</td>
                    <td>{RUN_LABEL[r.status]}</td>
                    <td>{r.findingsObserved}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function FindingGroup({
  title,
  hideTitle,
  findings,
  candidateId,
  review,
  merge,
  empty,
}: {
  title: string;
  hideTitle?: boolean;
  findings: FindingView[];
  candidateId: string;
  review: boolean;
  merge: boolean;
  empty?: string;
}) {
  return (
    <section className="mt-6" aria-label={title}>
      {!hideTitle && <h2 className="text-lg font-semibold">{title}</h2>}
      {findings.length === 0 ? (
        <p className="muted mt-2 text-sm">{empty}</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {findings.map((f) => (
            <li key={f.id}>
              <FindingCard finding={f} candidateId={candidateId} review={review} merge={merge} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FindingCard({ finding: f, candidateId, review, merge }: { finding: FindingView; candidateId: string; review: boolean; merge: boolean }) {
  const meta = ruleMeta(f.ruleId);
  const visible = f.related.filter((r): r is Extract<typeof r, { visible: true }> => r.visible);
  const visibleIds = [...new Map(visible.map((r) => [r.candidateId, r])).values()];
  const hidden = f.related.filter((r) => !r.visible).length;
  const noteId = `note-${f.id}`;
  return (
    <article className="card space-y-3 text-sm" aria-labelledby={`finding-${f.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={`finding-${f.id}`} className="font-medium">{f.title}</h3>
        <div className="flex gap-1.5">
          <span className={`level level-${f.severity}`}>{SEVERITY_LABEL[f.severity]}</span>
          {f.status !== "open" && <span className="level">{STATUS_LABEL[f.status]}</span>}
        </div>
      </div>
      <p>{f.explanation}</p>
      {(visibleIds.length > 0 || hidden > 0) && (
        <div>
          <p className="muted text-xs">Other records involved</p>
          <ul className="mt-1 flex flex-wrap gap-2">
            {visibleIds.map((r) => (
              <li key={r.candidateId}>
                <Link href={`/candidates/${r.candidateId}/integrity`} className="link">{r.name}</Link>
                {merge && f.ruleId === "candidate.possible_duplicate" && (
                  <> · <Link href={`/candidates/merge?keep=${candidateId}&merge=${r.candidateId}`} className="link">Review merge</Link></>
                )}
              </li>
            ))}
            {hidden > 0 && (
              <li className="muted">
                {hidden} {hidden === 1 ? "record" : "records"} you do not have access to
              </li>
            )}
          </ul>
        </div>
      )}
      {meta && (
        <details>
          <summary className="link cursor-pointer text-xs">What this can and cannot show</summary>
          <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[max-content_1fr]">
            <dt className="muted">Shows</dt>
            <dd>{meta.canEstablish}</dd>
            <dt className="muted">Does not show</dt>
            <dd>{meta.cannotEstablish}</dd>
          </dl>
        </details>
      )}
      <p className="muted text-xs">
        First seen <LocalTime iso={f.firstSeenAt.toISOString()} withTime={false} /> · last seen{" "}
        <LocalTime iso={f.lastSeenAt.toISOString()} withTime={false} />
      </p>
      {f.reviews.length > 0 && (
        <ol className="inset space-y-1 text-xs" aria-label="Review history">
          {f.reviews.map((r, i) => (
            <li key={i}>
              <span className="font-medium">{ACTION_LABEL[r.action]}</span>
              {r.reviewer ? ` by ${r.reviewer}` : ""} · <LocalTime iso={r.createdAt.toISOString()} />
              {r.note && <span className="block whitespace-pre-wrap">{r.note}</span>}
            </li>
          ))}
        </ol>
      )}
      {review && (
        <ActionForm action={reviewFindingAction.bind(null, candidateId)} className="space-y-2">
          <input type="hidden" name="findingId" value={f.id} />
          <label htmlFor={noteId} className="muted block text-xs">
            {f.status === "open" ? "Note (required to dismiss)" : "Note (optional)"}
          </label>
          <textarea id={noteId} name="note" rows={2} maxLength={2000} className="input w-full" />
          <div className="flex flex-wrap gap-2">
            {f.status === "open" ? (
              <>
                <button type="submit" name="action" value="reviewed" className="btn btn-secondary">Mark reviewed</button>
                <button type="submit" name="action" value="resolved" className="btn btn-secondary">Resolve</button>
                <button type="submit" name="action" value="dismissed" className="btn btn-secondary">Dismiss as not an issue</button>
              </>
            ) : (
              <button type="submit" name="action" value="reopened" className="btn btn-secondary">Reopen</button>
            )}
          </div>
        </ActionForm>
      )}
    </article>
  );
}
