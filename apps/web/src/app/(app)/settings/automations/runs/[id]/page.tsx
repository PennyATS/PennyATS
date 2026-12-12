import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/validation";
import { getWorkflowRun, workflowRunLogHref } from "@/lib/workflow-run-log";
import { WorkflowRunCard } from "../../run-log-view";

export const dynamic = "force-dynamic";

export default async function AutomationRunPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("settings.manage");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const run = await getWorkflowRun(db(), id);
  if (!run) notFound();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Automation run</h1>
          <p className="muted mt-1 max-w-2xl text-sm">
            Rev {run.generation} of this rule. A later retry stays on this run, including when another action already finished.
          </p>
        </div>
        <Link href={workflowRunLogHref({ ruleId: run.ruleId })} className="btn btn-secondary">
          All runs of this rule
        </Link>
      </div>
      <WorkflowRunCard run={run} expanded />
    </div>
  );
}
