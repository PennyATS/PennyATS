import Link from "next/link";
import { LocalTime } from "@/components/local-time";
import { workflowRunLogHref, type WorkflowRunView } from "@/lib/workflow-run-log";

export function WorkflowRunCard({ run, expanded = false }: { run: WorkflowRunView; expanded?: boolean }) {
  return (
    <article className="card" aria-label={`${run.ruleName}, ${run.statusLabel}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-semibold">{run.ruleName}</h2>
          <p className="muted text-sm">
            Rev {run.generation}
            {" · "}
            {run.triggerLabel}
            {" · "}
            {run.jobTitle}
            {run.confidential ? " (confidential)" : ""}
          </p>
          <p className="text-sm">
            <LocalTime iso={run.createdAt} />
          </p>
        </div>
        <p className="text-sm font-medium">{run.statusLabel}</p>
      </div>
      <details className="mt-3" open={expanded}>
        <summary className="cursor-pointer text-sm font-medium">Actions</summary>
        <ol className="mt-3 space-y-3">
          {run.steps.map((step) => (
            <li key={step.position} className="text-sm">
              <p>
                {step.position + 1}. {step.actionLabel}
              </p>
              <p className="muted">
                {step.outcomeLabel}
                {" · "}
                {step.attempts} {step.attempts === 1 ? "attempt" : "attempts"}
              </p>
              {step.nextRetryAt && (
                <p>
                  Next retry <LocalTime iso={step.nextRetryAt} />
                </p>
              )}
              {step.reason && <p>{step.reason}</p>}
            </li>
          ))}
        </ol>
      </details>
      {!expanded && (
        <p className="mt-3">
          <Link href={`/settings/automations/runs/${run.id}`} className="text-sm font-medium underline">
            Open run
          </Link>
        </p>
      )}
    </article>
  );
}

export function WorkflowRunPager({
  page,
  hasMore,
  ruleId,
}: {
  page: number;
  hasMore: boolean;
  ruleId: string | null;
}) {
  if (page <= 1 && !hasMore) return null;
  return (
    <nav aria-label="Run pages" className="flex flex-wrap gap-3">
      {page > 1 && (
        <Link href={workflowRunLogHref({ ruleId, page: page - 1 })} className="btn btn-secondary">
          Newer runs
        </Link>
      )}
      {hasMore && (
        <Link href={workflowRunLogHref({ ruleId, page: page + 1 })} className="btn btn-secondary">
          Older runs
        </Link>
      )}
    </nav>
  );
}
