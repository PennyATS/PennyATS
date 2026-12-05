/**
 * Onboarding plan rules (#270, Phase 4). Pure, so they are unit tested; a later slice adds the
 * database work. Works out what a hire's plan would contain from a template: which tasks apply,
 * who owns them, when they are due, and which are blocked on others.
 * See docs/onboarding/architecture.md ("onboarding_plan_templates" to "Task owner model").
 *
 * Nothing here sends mail, creates accounts, or marks anyone as started. It only describes a
 * plan so a person can review it first. Tasks hold titles, owners, dates, and kinds, with no way
 * to carry an SSN, bank detail, or government ID number.
 */
import type { HireType, WorkArrangement } from "./hire-rules";

export const TASK_KINDS = ["todo", "upload", "form", "acknowledge", "read_and_sign", "meeting", "send_email", "external"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_PHASES = ["preboarding", "day_one", "week_one", "day_30", "day_60", "day_90"] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];

export const OWNER_TYPES = ["new_hire", "manager", "recruiter", "coordinator", "user", "role", "external_email"] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];

export const TASK_STATUSES = ["pending", "in_progress", "blocked", "completed", "skipped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const PLAN_STATUSES = ["draft", "active", "completed", "cancelled"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Calendar days by default (open question 9 in the design doc). Business days skip Saturday and Sunday only; there is no holiday calendar. */
export type DueMode = "calendar" | "business";

/** Offsets beyond a year either way are almost certainly typos. */
export const MAX_OFFSET_DAYS = 365;

/** A task counts as finished work when it is completed or deliberately skipped. */
export function isTaskDone(status: TaskStatus): boolean {
  return status === "completed" || status === "skipped";
}

// ---------------------------------------------------------------------------------------------
// Dates

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a calendar date such as `2030-01-07` as a UTC date, or null when it is not a real date. */
export function parseIsoDate(value: string): Date | null {
  const m = ISO_DATE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isWeekend(date: Date): boolean {
  const day = date.getUTCDay();
  return day === 0 || day === 6;
}

/**
 * The due date for a task: the hire's start date plus an offset. Null when the hire has no start
 * date (yet), the date is not real, or the offset is not a whole number within a year. In business
 * mode an offset of 0 is the start date itself, even on a weekend; other offsets step over weekends.
 */
export function computeDueDate(startDate: string | null, offsetDays: number, mode: DueMode = "calendar"): string | null {
  if (startDate === null) return null;
  const start = parseIsoDate(startDate);
  if (!start) return null;
  if (!Number.isInteger(offsetDays) || Math.abs(offsetDays) > MAX_OFFSET_DAYS) return null;
  const out = new Date(start.getTime());
  if (mode === "calendar") {
    out.setUTCDate(out.getUTCDate() + offsetDays);
    return formatIsoDate(out);
  }
  const step = offsetDays < 0 ? -1 : 1;
  let remaining = Math.abs(offsetDays);
  while (remaining > 0) {
    out.setUTCDate(out.getUTCDate() + step);
    if (!isWeekend(out)) remaining -= 1;
  }
  return formatIsoDate(out);
}

// ---------------------------------------------------------------------------------------------
// Choosing a template

export type SelectorKey = "hireType" | "department" | "location" | "workArrangement";

export type PlanTemplate = {
  id: string;
  name: string;
  active: boolean;
  isDefault: boolean;
  matchHireType: string | null;
  matchDepartment: string | null;
  matchLocation: string | null;
  matchWorkArrangement: string | null;
};

/** What a plan is matched on. These come from the hire record. */
export type HireFacts = {
  hireType: HireType | null;
  department: string | null;
  location: string | null;
  workArrangement: WorkArrangement | null;
};

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function selectorValues(template: PlanTemplate, hire: HireFacts): { key: SelectorKey; wanted: string; actual: string }[] {
  return [
    { key: "hireType" as const, wanted: norm(template.matchHireType), actual: norm(hire.hireType) },
    { key: "department" as const, wanted: norm(template.matchDepartment), actual: norm(hire.department) },
    { key: "location" as const, wanted: norm(template.matchLocation), actual: norm(hire.location) },
    { key: "workArrangement" as const, wanted: norm(template.matchWorkArrangement), actual: norm(hire.workArrangement) },
  ].filter((s) => s.wanted !== "");
}

export type TemplateMatch = { template: PlanTemplate; matched: SelectorKey[]; mismatched: SelectorKey[] };

/** Which of a template's selectors match this hire. A hire with no value for a selector does not match it. */
export function evaluateTemplate(template: PlanTemplate, hire: HireFacts): TemplateMatch {
  const matched: SelectorKey[] = [];
  const mismatched: SelectorKey[] = [];
  for (const s of selectorValues(template, hire)) {
    (s.actual !== "" && s.actual === s.wanted ? matched : mismatched).push(s.key);
  }
  return { template, matched, mismatched };
}

export type TemplateSuggestion =
  | { kind: "suggestion"; template: PlanTemplate; reason: "best_match" | "default"; matched: SelectorKey[] }
  | { kind: "none"; reason: "no_templates" | "no_match" | "tie"; tied: PlanTemplate[] };

/**
 * Suggests a template. Among active templates whose every selector matches, the one matching the
 * most selectors wins; a tie suggests nothing, so a person chooses. With no selector match the
 * default template is suggested. A template with no selectors is only ever chosen as the default
 * or by hand. This is a suggestion: nothing is chosen silently.
 */
export function suggestTemplate(templates: readonly PlanTemplate[], hire: HireFacts): TemplateSuggestion {
  const active = templates.filter((t) => t.active);
  if (active.length === 0) return { kind: "none", reason: "no_templates", tied: [] };
  const eligible = active.map((t) => evaluateTemplate(t, hire)).filter((m) => m.mismatched.length === 0 && m.matched.length > 0);
  if (eligible.length > 0) {
    const best = Math.max(...eligible.map((m) => m.matched.length));
    const top = eligible.filter((m) => m.matched.length === best);
    if (top.length === 1) return { kind: "suggestion", template: top[0].template, reason: "best_match", matched: top[0].matched };
    return { kind: "none", reason: "tie", tied: top.map((m) => m.template) };
  }
  const fallback = active.find((t) => t.isDefault);
  if (fallback) return { kind: "suggestion", template: fallback, reason: "default", matched: [] };
  return { kind: "none", reason: "no_match", tied: [] };
}

// ---------------------------------------------------------------------------------------------
// Template tasks

/** Limits a task to some hires. Every list given must contain the hire's value; an empty or missing list is no limit. */
export type TaskCondition = {
  hireTypes?: readonly HireType[];
  workArrangements?: readonly WorkArrangement[];
  departments?: readonly string[];
  locations?: readonly string[];
};

export type TemplateTask = {
  id: string;
  position: number;
  title: string;
  description: string | null;
  kind: TaskKind;
  phase: TaskPhase;
  required: boolean;
  portalVisible: boolean;
  ownerType: OwnerType;
  ownerUserId: string | null;
  ownerRoleId: string | null;
  ownerEmail: string | null;
  /** Days from the start date. Negative is before. */
  dueOffsetDays: number;
  /** Ids of template tasks that must be done first. */
  dependsOn: readonly string[];
  condition: TaskCondition | null;
};

function listAllows(list: readonly string[] | undefined, value: string | null): boolean {
  if (!list || list.length === 0) return true;
  const actual = norm(value);
  return actual !== "" && list.some((item) => norm(item) === actual);
}

/** Whether a conditional task applies to this hire. A hire with no value for a limited field does not qualify. */
export function conditionMet(condition: TaskCondition | null | undefined, hire: HireFacts): boolean {
  if (!condition) return true;
  return (
    listAllows(condition.hireTypes, hire.hireType) &&
    listAllows(condition.workArrangements, hire.workArrangement) &&
    listAllows(condition.departments, hire.department) &&
    listAllows(condition.locations, hire.location)
  );
}

export type TemplateTaskIssueCode =
  | "duplicate_id"
  | "title_required"
  | "title_too_long"
  | "invalid_kind"
  | "invalid_phase"
  | "invalid_owner_type"
  | "owner_fields_mismatch"
  | "invalid_owner_email"
  | "invalid_offset"
  | "unknown_dependency"
  | "self_dependency"
  | "dependency_cycle";

export type TemplateTaskIssue = { taskId: string; code: TemplateTaskIssueCode; message: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function includes(list: readonly string[], value: string): boolean {
  return list.includes(value);
}

/** Checks a template's tasks before they are saved or used to build a plan. Returns every problem found. */
export function validateTemplateTasks(tasks: readonly TemplateTask[]): TemplateTaskIssue[] {
  const issues: TemplateTaskIssue[] = [];
  const add = (taskId: string, code: TemplateTaskIssueCode, message: string) => issues.push({ taskId, code, message });
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) add(task.id, "duplicate_id", "Two tasks share the same id.");
    ids.add(task.id);
  }

  for (const task of tasks) {
    const title = task.title.trim();
    if (title === "") add(task.id, "title_required", "A task needs a title.");
    else if (title.length > 200) add(task.id, "title_too_long", "A task title can be at most 200 characters.");
    if (!includes(TASK_KINDS, task.kind)) add(task.id, "invalid_kind", `Unknown task kind: ${task.kind}.`);
    if (!includes(TASK_PHASES, task.phase)) add(task.id, "invalid_phase", `Unknown task phase: ${task.phase}.`);
    if (!Number.isInteger(task.dueOffsetDays) || Math.abs(task.dueOffsetDays) > MAX_OFFSET_DAYS) {
      add(task.id, "invalid_offset", `The due offset must be a whole number of days within ${MAX_OFFSET_DAYS} either way.`);
    }

    if (!includes(OWNER_TYPES, task.ownerType)) {
      add(task.id, "invalid_owner_type", `Unknown owner type: ${task.ownerType}.`);
    } else {
      const wantsUser = task.ownerType === "user";
      const wantsRole = task.ownerType === "role";
      const wantsEmail = task.ownerType === "external_email";
      const ok =
        (wantsUser ? !!task.ownerUserId : !task.ownerUserId) &&
        (wantsRole ? !!task.ownerRoleId : !task.ownerRoleId) &&
        (wantsEmail ? !!task.ownerEmail : !task.ownerEmail);
      if (!ok) add(task.id, "owner_fields_mismatch", "The owner fields must match the owner type: a named user, a role, or an email, and nothing else.");
      if (wantsEmail && task.ownerEmail && (task.ownerEmail.length > 254 || !EMAIL.test(task.ownerEmail.trim()))) {
        add(task.id, "invalid_owner_email", "The external owner needs a valid email address.");
      }
    }

    for (const dep of task.dependsOn) {
      if (dep === task.id) add(task.id, "self_dependency", "A task cannot depend on itself.");
      else if (!ids.has(dep)) add(task.id, "unknown_dependency", `This task depends on a task that is not in the template: ${dep}.`);
    }
  }

  // Cycle check on the dependencies that do exist.
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, 1 | 2>(); // 1 = on the current path, 2 = finished
  const reported = new Set<string>();
  const visit = (id: string): void => {
    state.set(id, 1);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (dep === id || !byId.has(dep)) continue;
      const s = state.get(dep);
      if (s === 1) {
        if (!reported.has(dep)) {
          reported.add(dep);
          add(dep, "dependency_cycle", "These tasks wait on each other, so none of them could start.");
        }
      } else if (s === undefined) visit(dep);
    }
    state.set(id, 2);
  };
  for (const task of tasks) if (!state.has(task.id)) visit(task.id);
  return issues;
}

// ---------------------------------------------------------------------------------------------
// Owners

export type OwnerContext = {
  /** `hires.manager_user_id` */
  managerUserId: string | null;
  /** `jobs.recruiter_id` */
  recruiterUserId: string | null;
  /** Users on the job team with the coordinator role. */
  coordinatorUserIds: readonly string[];
};

export type ResolvedOwner =
  | { kind: "user"; userId: string }
  | { kind: "new_hire" }
  | { kind: "role"; roleId: string }
  | { kind: "external"; email: string }
  | { kind: "unresolved"; reason: "no_manager" | "no_recruiter" | "no_coordinator" | "several_coordinators" | "missing_owner" };

/** Resolves who owns a task today (design doc, "Task owner model"). A role owner stays a role until someone claims the task. */
export function resolveOwner(
  task: Pick<TemplateTask, "ownerType" | "ownerUserId" | "ownerRoleId" | "ownerEmail">,
  context: OwnerContext,
): ResolvedOwner {
  switch (task.ownerType) {
    case "new_hire":
      return { kind: "new_hire" };
    case "manager":
      return context.managerUserId ? { kind: "user", userId: context.managerUserId } : { kind: "unresolved", reason: "no_manager" };
    case "recruiter":
      return context.recruiterUserId ? { kind: "user", userId: context.recruiterUserId } : { kind: "unresolved", reason: "no_recruiter" };
    case "coordinator":
      if (context.coordinatorUserIds.length === 1) return { kind: "user", userId: context.coordinatorUserIds[0] };
      return { kind: "unresolved", reason: context.coordinatorUserIds.length === 0 ? "no_coordinator" : "several_coordinators" };
    case "user":
      return task.ownerUserId ? { kind: "user", userId: task.ownerUserId } : { kind: "unresolved", reason: "missing_owner" };
    case "role":
      return task.ownerRoleId ? { kind: "role", roleId: task.ownerRoleId } : { kind: "unresolved", reason: "missing_owner" };
    case "external_email":
      return task.ownerEmail?.trim() ? { kind: "external", email: task.ownerEmail.trim().toLowerCase() } : { kind: "unresolved", reason: "missing_owner" };
  }
}

// ---------------------------------------------------------------------------------------------
// Generating a plan

export type PlannedTask = {
  templateTaskId: string;
  position: number;
  title: string;
  description: string | null;
  kind: TaskKind;
  phase: TaskPhase;
  required: boolean;
  portalVisible: boolean;
  ownerType: OwnerType;
  owner: ResolvedOwner;
  dueOffsetDays: number;
  dueDate: string | null;
  /** Template task ids still to be done first. Dependencies on excluded tasks are dropped. */
  dependsOn: string[];
  status: "pending" | "blocked";
};

export type ExcludedTask = { templateTaskId: string; title: string; reason: "condition_not_met" };

export type PlanWarning = {
  code: "no_start_date" | "unresolved_owner" | "dropped_dependency";
  templateTaskId: string | null;
  message: string;
};

export type PlanDraft = { tasks: PlannedTask[]; excluded: ExcludedTask[]; warnings: PlanWarning[] };

export type GeneratePlanResult = { ok: true; plan: PlanDraft } | { ok: false; issues: TemplateTaskIssue[] };

/**
 * Builds the tasks for one hire from a template's tasks. Conditional tasks that do not apply are
 * listed as excluded, so the preview can show them. A task that waited on an excluded task no
 * longer waits on it. Refuses to build from tasks that fail validation.
 */
export function generatePlan(
  templateTasks: readonly TemplateTask[],
  hire: HireFacts & { startDate: string | null },
  owners: OwnerContext,
  mode: DueMode = "calendar",
): GeneratePlanResult {
  const issues = validateTemplateTasks(templateTasks);
  if (issues.length > 0) return { ok: false, issues };

  const ordered = [...templateTasks].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const included = ordered.filter((t) => conditionMet(t.condition, hire));
  const includedIds = new Set(included.map((t) => t.id));
  const excluded: ExcludedTask[] = ordered
    .filter((t) => !includedIds.has(t.id))
    .map((t) => ({ templateTaskId: t.id, title: t.title.trim(), reason: "condition_not_met" as const }));

  const warnings: PlanWarning[] = [];
  if (hire.startDate === null || parseIsoDate(hire.startDate) === null) {
    warnings.push({ code: "no_start_date", templateTaskId: null, message: "The hire has no valid start date, so no task has a due date yet." });
  }

  const tasks: PlannedTask[] = included.map((t, index) => {
    const owner = resolveOwner(t, owners);
    if (owner.kind === "unresolved") {
      warnings.push({ code: "unresolved_owner", templateTaskId: t.id, message: `"${t.title.trim()}" has no owner yet (${owner.reason}).` });
    }
    const dependsOn = t.dependsOn.filter((dep) => includedIds.has(dep));
    for (const dep of t.dependsOn) {
      if (!includedIds.has(dep)) {
        warnings.push({ code: "dropped_dependency", templateTaskId: t.id, message: `"${t.title.trim()}" no longer waits on a task that does not apply to this hire.` });
      }
    }
    return {
      templateTaskId: t.id,
      position: index + 1,
      title: t.title.trim(),
      description: t.description,
      kind: t.kind,
      phase: t.phase,
      required: t.required,
      portalVisible: t.portalVisible,
      ownerType: t.ownerType,
      owner,
      dueOffsetDays: t.dueOffsetDays,
      dueDate: computeDueDate(hire.startDate, t.dueOffsetDays, mode),
      dependsOn,
      status: dependsOn.length > 0 ? ("blocked" as const) : ("pending" as const),
    };
  });

  return { ok: true, plan: { tasks, excluded, warnings } };
}

// ---------------------------------------------------------------------------------------------
// Working a plan

export type DependencyNode = { key: string; status: TaskStatus; dependsOn: readonly string[] };

/**
 * Which pending or blocked tasks should change status because of their dependencies: blocked
 * until every task they wait on is completed or skipped, then pending. Started, completed, and
 * skipped tasks are never touched. A dependency that is not in the list counts as done.
 */
export function dependencyStatusChanges(nodes: readonly DependencyNode[]): { key: string; status: "pending" | "blocked" }[] {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const changes: { key: string; status: "pending" | "blocked" }[] = [];
  for (const node of nodes) {
    if (node.status !== "pending" && node.status !== "blocked") continue;
    const ready = node.dependsOn.every((dep) => {
      const other = byKey.get(dep);
      return !other || isTaskDone(other.status);
    });
    const next = ready ? "pending" : "blocked";
    if (next !== node.status) changes.push({ key: node.key, status: next });
  }
  return changes;
}

export type ExistingTask = { id: string; templateTaskId: string | null; status: TaskStatus };

export type RegenerationPlan = { add: PlannedTask[]; remove: string[]; keep: string[] };

/**
 * What regenerating a plan would do. Tasks that were started, completed, or skipped are always
 * kept, as are tasks added by hand (no template task). Untouched tasks whose template task is
 * gone or no longer applies are removed. Template tasks the plan has not seen yet are added.
 * Regenerating never deletes completed work.
 */
export function planRegeneration(existing: readonly ExistingTask[], fresh: readonly PlannedTask[]): RegenerationPlan {
  const freshIds = new Set(fresh.map((t) => t.templateTaskId));
  const seen = new Set<string>();
  const keep: string[] = [];
  const remove: string[] = [];
  for (const task of existing) {
    if (task.templateTaskId) seen.add(task.templateTaskId);
    const untouched = task.status === "pending" || task.status === "blocked";
    if (task.templateTaskId && untouched && !freshIds.has(task.templateTaskId)) remove.push(task.id);
    else keep.push(task.id);
  }
  return { add: fresh.filter((t) => !seen.has(t.templateTaskId)), remove, keep };
}

export type DueDateTask = { id: string; dueOffsetDays: number; dueDate: string | null; dueOverridden: boolean };

/**
 * New due dates after the start date changes. Tasks whose date a person set by hand are left
 * alone. Returns only the tasks whose date actually changes; with no start date, dates clear.
 */
export function recomputeDueDates(tasks: readonly DueDateTask[], startDate: string | null, mode: DueMode = "calendar"): { id: string; dueDate: string | null }[] {
  const changes: { id: string; dueDate: string | null }[] = [];
  for (const task of tasks) {
    if (task.dueOverridden) continue;
    const dueDate = computeDueDate(startDate, task.dueOffsetDays, mode);
    if (dueDate !== task.dueDate) changes.push({ id: task.id, dueDate });
  }
  return changes;
}

export type PlanProgress = { total: number; done: number; required: number; requiredDone: number; percent: number; complete: boolean };

/** Progress for a plan. It is complete when every required task is done, and with no required tasks, when every task is. */
export function planProgress(tasks: readonly { status: TaskStatus; required: boolean }[]): PlanProgress {
  const total = tasks.length;
  const done = tasks.filter((t) => isTaskDone(t.status)).length;
  const required = tasks.filter((t) => t.required).length;
  const requiredDone = tasks.filter((t) => t.required && isTaskDone(t.status)).length;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  const complete = total > 0 && (required > 0 ? requiredDone === required : done === total);
  return { total, done, required, requiredDone, percent, complete };
}
