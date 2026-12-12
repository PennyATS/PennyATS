import { asc, eq } from "drizzle-orm";
import {
  emailTemplates,
  interviewTemplates,
  jobs,
  stages,
  stageSchedulingSettings,
  users,
  webhooks,
  workflowRules,
} from "@pennyats/db";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { workflowDefinition, type WorkflowDefinition } from "@/lib/workflow-definition";
import type { RuleCatalog } from "@/lib/workflow-rules";
import Link from "next/link";
import { AutomationsManager, type SavedWorkflowRule } from "./automations-client";

export const dynamic = "force-dynamic";

export default async function AutomationsSettingsPage() {
  await requireUser("settings.manage");

  const [
    ruleRows,
    jobRows,
    stageRows,
    templateRows,
    webhookRows,
    userRows,
    interviewTemplateRows,
    stageEmailRows,
  ] = await Promise.all([
    db()
      .select({
        id: workflowRules.id,
        name: workflowRules.name,
        jobId: workflowRules.jobId,
        enabled: workflowRules.enabled,
        generation: workflowRules.generation,
        approvedBy: workflowRules.approvedBy,
        approverName: users.name,
        definition: workflowRules.definition,
      })
      .from(workflowRules)
      .leftJoin(users, eq(users.id, workflowRules.approvedBy))
      .orderBy(asc(workflowRules.name), asc(workflowRules.id)),
    db()
      .select({ id: jobs.id, title: jobs.title, confidential: jobs.confidential, department: jobs.department })
      .from(jobs)
      .orderBy(asc(jobs.title), asc(jobs.id)),
    db()
      .select({ id: stages.id, jobId: stages.jobId, name: stages.name, position: stages.position })
      .from(stages)
      .orderBy(asc(stages.position), asc(stages.name)),
    db()
      .select({ id: emailTemplates.id, name: emailTemplates.name })
      .from(emailTemplates)
      .orderBy(asc(emailTemplates.name)),
    db()
      .select({ id: webhooks.id, url: webhooks.url, active: webhooks.active })
      .from(webhooks)
      .orderBy(asc(webhooks.url)),
    db()
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.active, true))
      .orderBy(asc(users.name)),
    db()
      .select({ id: interviewTemplates.id, stageId: interviewTemplates.stageId, name: interviewTemplates.name })
      .from(interviewTemplates)
      .orderBy(asc(interviewTemplates.position), asc(interviewTemplates.name)),
    db()
      .select({ stageId: stageSchedulingSettings.stageId, templateName: emailTemplates.name })
      .from(stageSchedulingSettings)
      .innerJoin(emailTemplates, eq(emailTemplates.id, stageSchedulingSettings.emailTemplateId)),
  ]);

  const stageEmailTemplates: Record<string, string> = {};
  for (const row of stageEmailRows) {
    stageEmailTemplates[row.stageId] = row.templateName;
  }

  const catalog: RuleCatalog = {
    jobs: jobRows,
    stages: stageRows.map(({ id, jobId, name }) => ({ id, jobId, name })),
    emailTemplates: templateRows,
    webhooks: webhookRows,
    users: userRows,
    interviewTemplates: interviewTemplateRows,
    stageEmailTemplates,
  };

  const rules: SavedWorkflowRule[] = [];
  for (const r of ruleRows) {
    const parsed = workflowDefinition.safeParse(r.definition);
    if (!parsed.success) continue;
    rules.push({
      id: r.id,
      name: r.name,
      jobId: r.jobId,
      enabled: r.enabled,
      generation: r.generation,
      approverName: r.approverName ?? null,
      definition: parsed.data as WorkflowDefinition,
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900">Automations</h1>
          <p className="mt-1 text-sm text-zinc-600">
            Create rules that run tags, emails, notifications, webhooks, or interviewer assignments when hiring events happen.
            Automations never reject candidates or move stages automatically.
          </p>
        </div>
        <Link href="/settings/automations/runs" className="btn btn-secondary">
          Run log
        </Link>
      </div>
      <AutomationsManager initialRules={rules} catalog={catalog} />
    </div>
  );
}
