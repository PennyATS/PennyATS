"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { WorkflowAction, WorkflowDefinition } from "@/lib/workflow-definition";
import {
  summarizeWorkflowRule,
  WORKFLOW_ACTION_TYPES,
  WORKFLOW_TRIGGERS,
  type RuleCatalog,
} from "@/lib/workflow-rules-shared";
import {
  createWorkflowRuleAction,
  deleteWorkflowRuleAction,
  setWorkflowRuleEnabledAction,
  updateWorkflowRuleAction,
} from "./actions";

export type SavedWorkflowRule = {
  id: string;
  name: string;
  jobId: string | null;
  enabled: boolean;
  generation: number;
  approverName: string | null;
  definition: WorkflowDefinition;
};

type DraftAction =
  | { type: "tag"; tag: string }
  | { type: "email"; templateId: string; recipient: "candidate" | "hiring_manager" | "recruiter"; allowRejected: boolean }
  | { type: "notification"; recipient: "hiring_manager" | "recruiter" }
  | { type: "webhook"; webhookId: string }
  | { type: "assign_interviewer"; userId: string; interviewTemplateId: string };

function defaultAction(type: WorkflowAction["type"], catalog: RuleCatalog): DraftAction {
  if (type === "tag") return { type: "tag", tag: "" };
  if (type === "email") {
    return {
      type: "email",
      templateId: catalog.emailTemplates[0]?.id ?? "",
      recipient: "hiring_manager",
      allowRejected: false,
    };
  }
  if (type === "notification") return { type: "notification", recipient: "hiring_manager" };
  if (type === "webhook") return { type: "webhook", webhookId: catalog.webhooks[0]?.id ?? "" };
  return { type: "assign_interviewer", userId: catalog.users[0]?.id ?? "", interviewTemplateId: "" };
}

function toDraftActions(actions: WorkflowAction[]): DraftAction[] {
  return actions.map((a) =>
    a.type === "assign_interviewer"
      ? { type: "assign_interviewer", userId: a.userId, interviewTemplateId: a.interviewTemplateId ?? "" }
      : a.type === "email"
        ? { type: "email", templateId: a.templateId, recipient: a.recipient, allowRejected: Boolean(a.allowRejected) }
        : { ...a },
  );
}

function toDefinitionActions(actions: DraftAction[]): WorkflowAction[] {
  return actions.map((a) => {
    if (a.type === "assign_interviewer") {
      return a.interviewTemplateId
        ? { type: "assign_interviewer", userId: a.userId, interviewTemplateId: a.interviewTemplateId }
        : { type: "assign_interviewer", userId: a.userId };
    }
    return a;
  });
}

export function AutomationsManager({
  initialRules,
  catalog,
}: {
  initialRules: SavedWorkflowRule[];
  catalog: RuleCatalog;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmEnableId, setConfirmEnableId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [jobId, setJobId] = useState<string>("");
  const [trigger, setTrigger] = useState<WorkflowDefinition["trigger"]>("stage.entered");
  const [stageId, setStageId] = useState<string>("");
  const [source, setSource] = useState<string>("");
  const [tagCond, setTagCond] = useState<string>("");
  const [department, setDepartment] = useState<string>("");
  const [actions, setActions] = useState<DraftAction[]>([defaultAction("tag", catalog)]);

  const availableStages = useMemo(
    () => (jobId ? catalog.stages.filter((s) => s.jobId === jobId) : catalog.stages),
    [catalog.stages, jobId],
  );
  const availableInterviewTemplates = useMemo(() => {
    if (!jobId) return catalog.interviewTemplates;
    const stageIds = new Set(availableStages.map((s) => s.id));
    return catalog.interviewTemplates.filter((it) => stageIds.has(it.stageId));
  }, [catalog.interviewTemplates, availableStages, jobId]);

  const draftDefinition: WorkflowDefinition = useMemo(() => {
    const conditions: WorkflowDefinition["conditions"] = {};
    if (stageId) conditions.stage = stageId;
    if (source.trim()) conditions.source = source.trim();
    if (tagCond.trim()) conditions.tag = tagCond.trim();
    if (department.trim()) conditions.department = department.trim();
    return {
      trigger,
      conditions,
      actions: toDefinitionActions(actions),
    };
  }, [trigger, stageId, source, tagCond, department, actions]);

  const liveSummary = useMemo(
    () => summarizeWorkflowRule({ jobId: jobId || null, definition: draftDefinition }, catalog),
    [jobId, draftDefinition, catalog],
  );

  function resetForm() {
    setEditingId(null);
    setName("");
    setJobId("");
    setTrigger("stage.entered");
    setStageId("");
    setSource("");
    setTagCond("");
    setDepartment("");
    setActions([defaultAction("tag", catalog)]);
    setError(null);
  }

  function startEdit(rule: SavedWorkflowRule) {
    setEditingId(rule.id);
    setName(rule.name);
    setJobId(rule.jobId ?? "");
    setTrigger(rule.definition.trigger);
    setStageId(rule.definition.conditions.stage ?? "");
    setSource(rule.definition.conditions.source ?? "");
    setTagCond(rule.definition.conditions.tag ?? "");
    setDepartment(rule.definition.conditions.department ?? "");
    setActions(toDraftActions(rule.definition.actions));
    setError(null);
    setNotice(null);
  }

  function updateAction(index: number, next: DraftAction) {
    setActions((prev) => prev.map((a, i) => (i === index ? next : a)));
  }

  function moveAction(index: number, delta: -1 | 1) {
    setActions((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }

  function removeAction(index: number) {
    setActions((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const payload = {
        name,
        jobId: jobId || null,
        definition: draftDefinition,
      };
      const res = editingId
        ? await updateWorkflowRuleAction({ id: editingId, ...payload })
        : await createWorkflowRuleAction(payload);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNotice(
        editingId
          ? "Saved new rule revision. Any previously queued steps were cancelled."
          : "Saved as a disabled draft. Review the summary and enable it when ready.",
      );
      resetForm();
      router.refresh();
    });
  }

  function handleToggle(id: string, enabled: boolean) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await setWorkflowRuleEnabledAction({ id, enabled });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setConfirmEnableId(null);
      setNotice(enabled ? "Rule enabled." : "Rule paused. Pending steps were cancelled immediately.");
      router.refresh();
    });
  }

  function handleArchive(id: string) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await deleteWorkflowRuleAction(id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      if (editingId === id) resetForm();
      setNotice("Rule archived and logged in the audit log.");
      router.refresh();
    });
  }

  const confirmRule = confirmEnableId ? initialRules.find((r) => r.id === confirmEnableId) ?? null : null;
  const confirmSummary = confirmRule
    ? summarizeWorkflowRule({ jobId: confirmRule.jobId, definition: confirmRule.definition }, catalog)
    : null;

  return (
    <div className="space-y-8">
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Existing rules list */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-zinc-900">Rules ({initialRules.length})</h2>
        {initialRules.length === 0 ? (
          <p className="rounded-md border border-dashed border-zinc-300 bg-zinc-50 px-4 py-6 text-sm text-zinc-600">
            No automation rules yet. Create a disabled draft below, review its summary, and enable it when ready.
          </p>
        ) : (
          <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
            {initialRules.map((rule) => {
              const summary = summarizeWorkflowRule({ jobId: rule.jobId, definition: rule.definition }, catalog);
              return (
                <div key={rule.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-zinc-900">{rule.name}</span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                          rule.enabled
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-zinc-100 text-zinc-700"
                        }`}
                      >
                        {rule.enabled ? "Active" : "Paused"}
                      </span>
                      <span className="text-xs text-zinc-500">Rev {rule.generation}</span>
                      {rule.approverName && (
                        <span className="text-xs text-zinc-500">Approved by {rule.approverName}</span>
                      )}
                    </div>
                    <p className="text-sm text-zinc-700">
                      <span className="font-medium">{summary.triggerText}</span> — {summary.scopeText}
                    </p>
                    <ol className="list-inside text-xs text-zinc-600">
                      {summary.actionSteps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Link
                      href={`/settings/automations/runs?rule=${rule.id}`}
                      className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      History
                    </Link>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => startEdit(rule)}
                      className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      Edit
                    </button>
                    {rule.enabled ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => handleToggle(rule.id, false)}
                        className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                      >
                        Pause
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setConfirmEnableId(rule.id)}
                        className="rounded-md border border-emerald-600 bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                      >
                        Enable
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => handleArchive(rule.id)}
                      className="rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                    >
                      Archive
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Confirm-enable panel */}
      {confirmRule && confirmSummary && (
        <section
          aria-label="Confirm rule activation"
          className="rounded-lg border border-emerald-300 bg-emerald-50/60 p-4 space-y-3"
        >
          <h3 className="text-sm font-semibold text-zinc-900">Confirm enable: {confirmRule.name}</h3>
          <p className="text-sm text-zinc-700">
            <strong>Trigger:</strong> {confirmSummary.triggerText}. {confirmSummary.scopeText}
          </p>
          {confirmSummary.conditionsText.length > 0 && (
            <p className="text-xs text-zinc-600">
              <strong>Conditions (all must match):</strong> {confirmSummary.conditionsText.join(" AND ")}
            </p>
          )}
          <ul className="space-y-1 text-xs text-zinc-700">
            {confirmSummary.actionSteps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <p className="text-xs text-zinc-600">{confirmSummary.orderNote}</p>
          {confirmSummary.warnings.map((w) => (
            <p key={w} className="text-xs font-medium text-amber-800">
              Warning: {w}
            </p>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={pending}
              onClick={() => handleToggle(confirmRule.id, true)}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
            >
              Confirm and enable
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setConfirmEnableId(null)}
              className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
          </div>
        </section>
      )}

      {/* Rule builder form */}
      <form onSubmit={handleSave} className="space-y-6 rounded-lg border border-zinc-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-zinc-900">
            {editingId ? "Edit rule (creates new revision)" : "New automation rule (saved as disabled draft)"}
          </h2>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs font-medium text-zinc-600 hover:text-zinc-900"
            >
              Cancel edit
            </button>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="wf-name" className="block text-sm font-medium text-zinc-800">
              Rule name
            </label>
            <input
              id="wf-name"
              type="text"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Tag Onsite candidates and notify hiring manager"
              className="mt-1 block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="wf-scope" className="block text-sm font-medium text-zinc-800">
              Job scope
            </label>
            <select
              id="wf-scope"
              value={jobId}
              onChange={(e) => {
                setJobId(e.target.value);
                setStageId("");
              }}
              className="mt-1 block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
            >
              <option value="">All non-confidential jobs</option>
              {catalog.jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title}{j.confidential ? " (confidential)" : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Trigger */}
        <div>
          <label htmlFor="wf-trigger" className="block text-sm font-medium text-zinc-800">
            When this happens (trigger)
          </label>
          <select
            id="wf-trigger"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value as WorkflowDefinition["trigger"])}
            className="mt-1 block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
          >
            {WORKFLOW_TRIGGERS.map((t) => (
              <option key={t.value} value={t.value} disabled={!t.available}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        {/* Optional AND conditions */}
        <fieldset className="space-y-3 rounded-md border border-zinc-200 p-4">
          <legend className="px-1 text-sm font-medium text-zinc-800">Optional conditions (all must match)</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="wf-cond-stage" className="block text-xs font-medium text-zinc-700">
                Stage
              </label>
              <select
                id="wf-cond-stage"
                value={stageId}
                onChange={(e) => setStageId(e.target.value)}
                className="mt-1 block w-full rounded-md border border-zinc-300 px-2.5 py-1.5 text-sm"
              >
                <option value="">Any stage</option>
                {availableStages.map((s) => {
                  const jobTitle = catalog.jobs.find((j) => j.id === s.jobId)?.title;
                  return (
                    <option key={s.id} value={s.id}>
                      {jobId ? s.name : `${jobTitle ?? "Job"} — ${s.name}`}
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label htmlFor="wf-cond-dept" className="block text-xs font-medium text-zinc-700">
                Department
              </label>
              <input
                id="wf-cond-dept"
                type="text"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="Any department"
                className="mt-1 block w-full rounded-md border border-zinc-300 px-2.5 py-1.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="wf-cond-source" className="block text-xs font-medium text-zinc-700">
                Source
              </label>
              <input
                id="wf-cond-source"
                type="text"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="e.g. Referral"
                className="mt-1 block w-full rounded-md border border-zinc-300 px-2.5 py-1.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="wf-cond-tag" className="block text-xs font-medium text-zinc-700">
                Candidate has tag
              </label>
              <input
                id="wf-cond-tag"
                type="text"
                value={tagCond}
                onChange={(e) => setTagCond(e.target.value)}
                placeholder="e.g. Remote"
                className="mt-1 block w-full rounded-md border border-zinc-300 px-2.5 py-1.5 text-sm"
              />
            </div>
          </div>
        </fieldset>

        {/* Ordered actions */}
        <fieldset className="space-y-3 rounded-md border border-zinc-200 p-4">
          <legend className="px-1 text-sm font-medium text-zinc-800">Do these actions in order</legend>
          <div className="space-y-3">
            {actions.map((action, idx) => (
              <div key={idx} className="space-y-3 rounded-md border border-zinc-200 bg-zinc-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-zinc-500">#{idx + 1}</span>
                    <select
                      aria-label={`Action ${idx + 1} type`}
                      value={action.type}
                      onChange={(e) => updateAction(idx, defaultAction(e.target.value as WorkflowAction["type"], catalog))}
                      className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-sm"
                    >
                      {WORKFLOW_ACTION_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveAction(idx, -1)}
                      className="rounded border border-zinc-300 bg-white px-2 py-0.5 text-xs text-zinc-700 disabled:opacity-40"
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      disabled={idx === actions.length - 1}
                      onClick={() => moveAction(idx, 1)}
                      className="rounded border border-zinc-300 bg-white px-2 py-0.5 text-xs text-zinc-700 disabled:opacity-40"
                    >
                      Down
                    </button>
                    {actions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeAction(idx)}
                        className="rounded border border-red-200 bg-white px-2 py-0.5 text-xs text-red-700"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {action.type === "tag" && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-700">Tag to add</label>
                    <input
                      type="text"
                      required
                      value={action.tag}
                      onChange={(e) => updateAction(idx, { type: "tag", tag: e.target.value })}
                      placeholder="e.g. onsite-ready"
                      className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                    />
                  </div>
                )}

                {action.type === "email" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-zinc-700">Email template</label>
                      <select
                        value={action.templateId}
                        onChange={(e) => updateAction(idx, { ...action, templateId: e.target.value })}
                        className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                      >
                        {catalog.emailTemplates.length === 0 && <option value="">No email templates available</option>}
                        {catalog.emailTemplates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700">Recipient</label>
                      <select
                        value={action.recipient}
                        onChange={(e) =>
                          updateAction(idx, {
                            ...action,
                            recipient: e.target.value as "candidate" | "hiring_manager" | "recruiter",
                            allowRejected: e.target.value === "candidate" ? action.allowRejected : false,
                          })
                        }
                        className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                      >
                        <option value="hiring_manager">Hiring manager</option>
                        <option value="recruiter">Recruiter</option>
                        <option value="candidate">Candidate</option>
                      </select>
                    </div>
                    {action.recipient === "candidate" && (
                      <label className="sm:col-span-2 flex items-center gap-2 text-xs text-zinc-700">
                        <input
                          type="checkbox"
                          checked={action.allowRejected}
                          onChange={(e) => updateAction(idx, { ...action, allowRejected: e.target.checked })}
                        />
                        Allow sending this email to rejected candidates (off by default)
                      </label>
                    )}
                  </div>
                )}

                {action.type === "notification" && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-700">Recipient</label>
                    <select
                      value={action.recipient}
                      onChange={(e) =>
                        updateAction(idx, {
                          type: "notification",
                          recipient: e.target.value as "hiring_manager" | "recruiter",
                        })
                      }
                      className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                    >
                      <option value="hiring_manager">Hiring manager</option>
                      <option value="recruiter">Recruiter</option>
                    </select>
                  </div>
                )}

                {action.type === "webhook" && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-700">Webhook endpoint</label>
                    <select
                      value={action.webhookId}
                      onChange={(e) => updateAction(idx, { type: "webhook", webhookId: e.target.value })}
                      className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                    >
                      {catalog.webhooks.length === 0 && <option value="">No webhooks configured</option>}
                      {catalog.webhooks.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.url}{w.active ? "" : " (inactive)"}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {action.type === "assign_interviewer" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-zinc-700">Interviewer</label>
                      <select
                        value={action.userId}
                        onChange={(e) => updateAction(idx, { ...action, userId: e.target.value })}
                        className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                      >
                        {catalog.users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.email})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700">Interview template (optional)</label>
                      <select
                        value={action.interviewTemplateId}
                        onChange={(e) => updateAction(idx, { ...action, interviewTemplateId: e.target.value })}
                        className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
                      >
                        <option value="">Any unscheduled interview on the application</option>
                        {availableInterviewTemplates.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          {actions.length < 10 && (
            <button
              type="button"
              onClick={() => setActions((prev) => [...prev, defaultAction("tag", catalog)])}
              className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              + Add action
            </button>
          )}
        </fieldset>

        {/* Read-only summary */}
        <section aria-label="Rule summary" className="space-y-2 rounded-md border border-zinc-200 bg-zinc-50 p-4">
          <h3 className="text-sm font-semibold text-zinc-900">Rule summary</h3>
          <p className="text-sm text-zinc-800">
            <strong>Trigger:</strong> {liveSummary.triggerText}
          </p>
          <p className="text-sm text-zinc-700">
            <strong>Scope:</strong> {liveSummary.scopeText}
          </p>
          {liveSummary.conditionsText.length > 0 && (
            <p className="text-xs text-zinc-600">
              <strong>Conditions:</strong> {liveSummary.conditionsText.join(" AND ")}
            </p>
          )}
          <div className="space-y-1">
            <p className="text-xs font-medium text-zinc-700">Actions:</p>
            <ul className="space-y-0.5 text-xs text-zinc-700">
              {liveSummary.actionSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-zinc-500">{liveSummary.orderNote}</p>
          {liveSummary.warnings.map((w) => (
            <p key={w} className="rounded bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800">
              {w}
            </p>
          ))}
        </section>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {editingId ? "Save new revision" : "Save draft"}
          </button>
        </div>
      </form>
    </div>
  );
}
