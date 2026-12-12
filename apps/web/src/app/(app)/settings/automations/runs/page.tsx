import Link from "next/link";
import { asc } from "drizzle-orm";
import { workflowRules } from "@pennyats/db";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/validation";
import { listWorkflowRuns } from "@/lib/workflow-run-log";
import { WorkflowRunCard, WorkflowRunPager } from "../run-log-view";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ rule?: string; page?: string }>;

function pageNumber(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 1000) : 1;
}

export default async function AutomationRunsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("settings.manage");
  const params = await searchParams;
  const requestedRule = params.rule && isUuid(params.rule) ? params.rule : null;
  const page = pageNumber(params.page);
  const rules = await db()
    .select({ id: workflowRules.id, name: workflowRules.name })
    .from(workflowRules)
    .orderBy(asc(workflowRules.name), asc(workflowRules.id));
  const visibleRule = requestedRule && rules.some((rule) => rule.id === requestedRule) ? requestedRule : null;
  const hiddenRule = Boolean(requestedRule && !visibleRule);
  const { runs, hasMore } = hiddenRule
    ? { runs: [], hasMore: false }
    : await listWorkflowRuns(db(), { ruleId: visibleRule, page });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Automation runs</h1>
          <p className="muted mt-1 max-w-2xl text-sm">
            Each hiring event runs a matching rule once. Retries update that same run.
            Candidate details, email content, webhook addresses, and transport errors are not shown.
            Runs drop off after 90 days, and when the rule, job, or application is deleted.
          </p>
        </div>
        <Link href="/settings/automations" className="btn btn-secondary">
          Back to rules
        </Link>
      </div>

      <form method="get" action="/settings/automations/runs" className="card flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <label className="label" htmlFor="run-rule">
            Rule
          </label>
          <select id="run-rule" name="rule" defaultValue={visibleRule ?? ""} className="input">
            <option value="">All rules</option>
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn">
          Filter
        </button>
        {visibleRule && (
          <Link href="/settings/automations/runs" className="btn btn-secondary">
            Clear
          </Link>
        )}
      </form>

      {runs.length === 0 ? (
        <p className="muted text-sm">
          {hiddenRule || visibleRule || page > 1
            ? "No runs match this page."
            : "No automation runs yet. Runs appear here after an enabled rule matches a hiring event."}
        </p>
      ) : (
        <div className="space-y-3">
          {runs.map((run) => (
            <WorkflowRunCard key={run.id} run={run} />
          ))}
        </div>
      )}

      <WorkflowRunPager page={page} hasMore={hasMore} ruleId={visibleRule} />
    </div>
  );
}
