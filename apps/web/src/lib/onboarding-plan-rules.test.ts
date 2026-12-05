import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeDueDate, conditionMet, dependencyStatusChanges, generatePlan, planProgress, planRegeneration,
  recomputeDueDates, resolveOwner, suggestTemplate, validateTemplateTasks,
  type OwnerContext, type PlanTemplate, type TemplateTask,
} from "./onboarding-plan-rules";

const MGR = "4f7b1d0e-8f55-4b8e-9d3c-0d1a6a3a2b11";
const REC = "5a7b1d0e-8f55-4b8e-9d3c-0d1a6a3a2b22";
const owners: OwnerContext = { managerUserId: MGR, recruiterUserId: REC, coordinatorUserIds: [] };
const hire = { hireType: "full_time" as const, department: "Engineering", location: "Austin", workArrangement: "remote" as const, startDate: "2030-01-07" };

const tpl = (id: string, o: Partial<PlanTemplate> = {}): PlanTemplate => ({
  id, name: id, active: true, isDefault: false, matchHireType: null, matchDepartment: null, matchLocation: null, matchWorkArrangement: null, ...o,
});
const task = (id: string, o: Partial<TemplateTask> = {}): TemplateTask => ({
  id, position: 1, title: id, description: null, kind: "todo", phase: "day_one", required: true, portalVisible: false,
  ownerType: "manager", ownerUserId: null, ownerRoleId: null, ownerEmail: null, dueOffsetDays: 0, dependsOn: [], condition: null, ...o,
});

test("calendar due dates count from the start date, before and after", () => {
  assert.equal(computeDueDate("2030-01-07", 0), "2030-01-07");
  assert.equal(computeDueDate("2030-01-07", -3), "2030-01-04");
  assert.equal(computeDueDate("2030-01-07", 30), "2030-02-06");
  assert.equal(computeDueDate("2028-02-28", 1), "2028-02-29");
});

test("business-day due dates step over weekends", () => {
  assert.equal(computeDueDate("2030-01-07", 5, "business"), "2030-01-14"); // Mon + 5 = next Mon
  assert.equal(computeDueDate("2030-01-07", -1, "business"), "2030-01-04"); // Mon - 1 = Fri
  assert.equal(computeDueDate("2030-01-07", 0, "business"), "2030-01-07");
  assert.equal(computeDueDate("2030-01-05", 1, "business"), "2030-01-07"); // Sat start + 1 = Mon
});

test("bad inputs give no due date", () => {
  assert.equal(computeDueDate(null, 1), null);
  assert.equal(computeDueDate("2030-02-30", 1), null);
  assert.equal(computeDueDate("soon", 1), null);
  assert.equal(computeDueDate("2030-01-07", 1.5), null);
  assert.equal(computeDueDate("2030-01-07", 400), null);
});

test("template suggestion: most selectors wins, ties and mismatches suggest nothing special", () => {
  const generic = tpl("generic", { isDefault: true });
  const eng = tpl("eng", { matchDepartment: "engineering" });
  const engRemote = tpl("eng-remote", { matchDepartment: "Engineering", matchWorkArrangement: "remote" });
  const sales = tpl("sales", { matchDepartment: "Sales" });
  let s = suggestTemplate([generic, eng, engRemote, sales], hire);
  assert.ok(s.kind === "suggestion" && s.template.id === "eng-remote" && s.reason === "best_match");
  s = suggestTemplate([generic, sales], hire);
  assert.ok(s.kind === "suggestion" && s.template.id === "generic" && s.reason === "default");
  s = suggestTemplate([eng, tpl("eng2", { matchLocation: "Austin" })], hire);
  assert.ok(s.kind === "none" && s.reason === "tie" && s.tied.length === 2);
  s = suggestTemplate([sales], hire);
  assert.ok(s.kind === "none" && s.reason === "no_match");
  assert.ok(suggestTemplate([tpl("x", { active: false })], hire).kind === "none");
});

test("a hire missing a selected field does not match that selector", () => {
  const s = suggestTemplate([tpl("loc", { matchLocation: "Austin" })], { ...hire, location: null });
  assert.equal(s.kind, "none");
});

test("conditions need every listed field to match", () => {
  assert.equal(conditionMet(null, hire), true);
  assert.equal(conditionMet({ workArrangements: ["remote", "hybrid"] }, hire), true);
  assert.equal(conditionMet({ workArrangements: ["onsite"] }, hire), false);
  assert.equal(conditionMet({ hireTypes: ["full_time"], departments: ["engineering"] }, hire), true);
  assert.equal(conditionMet({ locations: ["Austin"] }, { ...hire, location: null }), false);
  assert.equal(conditionMet({ locations: [] }, hire), true);
});

test("validation reports every problem", () => {
  const codes = (t: TemplateTask[]) => validateTemplateTasks(t).map((i) => i.code);
  assert.deepEqual(codes([task("a")]), []);
  assert.ok(codes([task("a", { title: "  " })]).includes("title_required"));
  assert.ok(codes([task("a", { title: "x".repeat(201) })]).includes("title_too_long"));
  assert.ok(codes([task("a", { dueOffsetDays: 999 })]).includes("invalid_offset"));
  assert.ok(codes([task("a", { ownerType: "user" })]).includes("owner_fields_mismatch"));
  assert.ok(codes([task("a", { ownerType: "manager", ownerUserId: MGR })]).includes("owner_fields_mismatch"));
  assert.deepEqual(codes([task("a", { ownerType: "external_email", ownerEmail: "it@example.com" })]), []);
  assert.ok(codes([task("a", { ownerType: "external_email", ownerEmail: "nope" })]).includes("invalid_owner_email"));
  assert.ok(codes([task("a"), task("a")]).includes("duplicate_id"));
  assert.ok(codes([task("a", { dependsOn: ["a"] })]).includes("self_dependency"));
  assert.ok(codes([task("a", { dependsOn: ["zzz"] })]).includes("unknown_dependency"));
  assert.ok(codes([task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] })]).includes("dependency_cycle"));
  assert.ok(codes([task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["c"] }), task("c", { dependsOn: ["a"] })]).includes("dependency_cycle"));
  assert.deepEqual(codes([task("a"), task("b", { dependsOn: ["a"] }), task("c", { dependsOn: ["a", "b"] })]), []);
});

test("owners resolve per the owner model", () => {
  const base = { ownerUserId: null, ownerRoleId: null, ownerEmail: null };
  assert.deepEqual(resolveOwner({ ...base, ownerType: "new_hire" }, owners), { kind: "new_hire" });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "manager" }, owners), { kind: "user", userId: MGR });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "recruiter" }, owners), { kind: "user", userId: REC });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "manager" }, { ...owners, managerUserId: null }), { kind: "unresolved", reason: "no_manager" });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "coordinator" }, owners), { kind: "unresolved", reason: "no_coordinator" });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "coordinator" }, { ...owners, coordinatorUserIds: ["u1"] }), { kind: "user", userId: "u1" });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "coordinator" }, { ...owners, coordinatorUserIds: ["u1", "u2"] }), { kind: "unresolved", reason: "several_coordinators" });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "role", ownerRoleId: "r1" }, owners), { kind: "role", roleId: "r1" });
  assert.deepEqual(resolveOwner({ ...base, ownerType: "external_email", ownerEmail: " IT@Example.com " }, owners), { kind: "external", email: "it@example.com" });
});

test("generatePlan filters conditional tasks, drops their dependencies, sets due dates and blocked status", () => {
  const tasks = [
    task("laptop", { position: 1, ownerType: "recruiter", dueOffsetDays: -5, phase: "preboarding" }),
    task("remote-kit", { position: 2, dueOffsetDays: -3, condition: { workArrangements: ["remote"] } }),
    task("badge", { position: 3, dueOffsetDays: 0, condition: { workArrangements: ["onsite"] } }),
    task("setup", { position: 4, dueOffsetDays: 1, dependsOn: ["laptop", "badge"] }),
    task("intro", { position: 5, ownerType: "new_hire", dueOffsetDays: 1, dependsOn: ["remote-kit"] }),
  ];
  const r = generatePlan(tasks, hire, owners);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.plan.tasks.map((t) => t.templateTaskId), ["laptop", "remote-kit", "setup", "intro"]);
  assert.deepEqual(r.plan.tasks.map((t) => t.position), [1, 2, 3, 4]);
  assert.deepEqual(r.plan.excluded.map((e) => e.templateTaskId), ["badge"]);
  const byId = Object.fromEntries(r.plan.tasks.map((t) => [t.templateTaskId, t]));
  assert.equal(byId.laptop.dueDate, "2030-01-02");
  assert.deepEqual(byId.setup.dependsOn, ["laptop"]);
  assert.equal(byId.setup.status, "blocked");
  assert.equal(byId.laptop.status, "pending");
  assert.ok(r.plan.warnings.some((w) => w.code === "dropped_dependency" && w.templateTaskId === "setup"));
});

test("generatePlan warns about no start date and unresolved owners, and refuses invalid templates", () => {
  const r = generatePlan([task("a"), task("b", { ownerType: "coordinator" })], { ...hire, startDate: null }, owners);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.ok(r.plan.tasks.every((t) => t.dueDate === null));
  const codes = r.plan.warnings.map((w) => w.code);
  assert.ok(codes.includes("no_start_date") && codes.includes("unresolved_owner"));
  const bad = generatePlan([task("a", { dependsOn: ["a"] })], hire, owners);
  assert.equal(bad.ok, false);
});

test("generatePlan orders by position and is deterministic", () => {
  const r = generatePlan([task("z", { position: 2 }), task("a", { position: 2 }), task("m", { position: 1 })], hire, owners);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.plan.tasks.map((t) => t.templateTaskId), ["m", "a", "z"]);
});

test("dependency status changes unblock and block, and never touch started or finished tasks", () => {
  const changes = dependencyStatusChanges([
    { key: "a", status: "completed", dependsOn: [] },
    { key: "b", status: "blocked", dependsOn: ["a"] },
    { key: "c", status: "pending", dependsOn: ["d"] },
    { key: "d", status: "in_progress", dependsOn: [] },
    { key: "e", status: "in_progress", dependsOn: ["d"] },
    { key: "f", status: "blocked", dependsOn: ["gone"] },
    { key: "g", status: "blocked", dependsOn: ["h"] },
    { key: "h", status: "skipped", dependsOn: [] },
  ]);
  assert.deepEqual(changes, [{ key: "b", status: "pending" }, { key: "c", status: "blocked" }, { key: "f", status: "pending" }, { key: "g", status: "pending" }]);
});

test("regeneration keeps touched, manual, and completed tasks, removes stale untouched ones", () => {
  const fresh = generatePlan([task("a"), task("b"), task("n")], hire, owners);
  assert.ok(fresh.ok);
  if (!fresh.ok) return;
  const r = planRegeneration(
    [
      { id: "t-a", templateTaskId: "a", status: "completed" },
      { id: "t-old", templateTaskId: "old", status: "pending" },
      { id: "t-old-done", templateTaskId: "old2", status: "completed" },
      { id: "t-manual", templateTaskId: null, status: "pending" },
      { id: "t-b", templateTaskId: "b", status: "pending" },
    ],
    fresh.plan.tasks,
  );
  assert.deepEqual(r.remove, ["t-old"]);
  assert.deepEqual(r.keep, ["t-a", "t-old-done", "t-manual", "t-b"]);
  assert.deepEqual(r.add.map((t) => t.templateTaskId), ["n"]);
});

test("changing the start date recomputes only tasks nobody set by hand, and only real changes", () => {
  const out = recomputeDueDates(
    [
      { id: "1", dueOffsetDays: 0, dueDate: "2030-01-07", dueOverridden: false },
      { id: "2", dueOffsetDays: 2, dueDate: "2030-01-09", dueOverridden: false },
      { id: "3", dueOffsetDays: 2, dueDate: "2030-03-01", dueOverridden: true },
    ],
    "2030-01-14",
  );
  assert.deepEqual(out, [{ id: "1", dueDate: "2030-01-14" }, { id: "2", dueDate: "2030-01-16" }]);
  assert.deepEqual(recomputeDueDates([{ id: "1", dueOffsetDays: 0, dueDate: "2030-01-07", dueOverridden: false }], null), [{ id: "1", dueDate: null }]);
  assert.deepEqual(recomputeDueDates([{ id: "1", dueOffsetDays: 0, dueDate: "2030-01-07", dueOverridden: false }], "2030-01-07"), []);
});

test("progress counts required tasks for completion", () => {
  assert.deepEqual(planProgress([]), { total: 0, done: 0, required: 0, requiredDone: 0, percent: 0, complete: false });
  const p = planProgress([
    { status: "completed", required: true },
    { status: "skipped", required: true },
    { status: "pending", required: false },
    { status: "in_progress", required: false },
  ]);
  assert.equal(p.percent, 50);
  assert.equal(p.complete, true);
  assert.equal(planProgress([{ status: "pending", required: true }]).complete, false);
  assert.equal(planProgress([{ status: "completed", required: false }, { status: "pending", required: false }]).complete, false);
});
