import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canTransition,
  changedHireFields,
  hireDefaultsFromJob,
  hireEventPayload,
  hireVisibleJobs,
  HIRE_STATUSES,
  HIRE_TRANSITIONS,
  isIsoDate,
  missingHireFields,
  parseHireDetails,
  parseStatusReason,
  type HireEventRow,
} from "./hire-rules";

import { TEAM_ROLE_PRESETS, jobPermissionsFrom } from "./permissions";

const MANAGER = "4f7b1d0e-8f55-4b8e-9d3c-0d1a6a3a2b11";

test("missing fields flag every skipped detail", () => {
  const none = { startDate: null, managerId: null, hireType: null, department: null, location: null };
  assert.deepEqual(missingHireFields(none), ["start_date", "manager_id", "hire_type", "department", "location"]);
  assert.deepEqual(missingHireFields({ ...none, startDate: "2030-01-06", department: "Engineering" }), ["manager_id", "hire_type", "location"]);
  assert.deepEqual(missingHireFields({ startDate: "2030-01-06", managerId: MANAGER, hireType: "full_time", department: "Ops", location: "Remote" }), []);
});

test("job details prefill the hire", () => {
  const d = hireDefaultsFromJob({ department: "Engineering", location: "Austin", employmentType: "contract", workplaceType: "hybrid", hiringManagerId: MANAGER, targetStartDate: "2030-02-03" });
  assert.deepEqual(d, { startDate: "2030-02-03", managerId: MANAGER, hireType: "contractor", department: "Engineering", location: "Austin", workArrangement: "hybrid" });
  const bare = hireDefaultsFromJob({ department: null, location: null, employmentType: null, workplaceType: null, hiringManagerId: null, targetStartDate: null });
  assert.equal(missingHireFields(bare).length, 5);
});

test("details are validated and only present keys are returned", () => {
  assert.deepEqual(parseHireDetails({ startDate: "2030-01-06" }), { ok: true, value: { startDate: "2030-01-06" } });
  assert.deepEqual(parseHireDetails({ department: "  Finance ", location: "" }), { ok: true, value: { department: "Finance", location: null } });
  assert.deepEqual(parseHireDetails({ startDate: "" }), { ok: true, value: { startDate: null } });
  for (const bad of [{ startDate: "2030-02-30" }, { startDate: "next week" }, { managerId: "bob" }, { hireType: "volunteer" }, { workArrangement: "moon" }, { department: "x".repeat(201) }]) {
    assert.equal(parseHireDetails(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(isIsoDate("2028-02-29"), true);
  assert.equal(isIsoDate("2029-02-29"), false);
});

test("sensitive fields have nowhere to go", () => {
  const parsed = parseHireDetails({ ssn: "000-00-0000", bankAccount: "123", governmentId: "X1", startDate: "2030-01-06" });
  assert.deepEqual(parsed, { ok: true, value: { startDate: "2030-01-06" } });
});

test("status transitions", () => {
  assert.equal(canTransition("pending", "preboarding"), true);
  assert.equal(canTransition("preboarding", "active"), true);
  assert.equal(canTransition("active", "completed"), true);
  assert.equal(canTransition("active", "pending"), false);
  assert.equal(canTransition("completed", "cancelled"), false);
  assert.equal(canTransition("cancelled", "pending"), true);
  assert.equal(canTransition("pending", "pending"), false);
  for (const s of HIRE_STATUSES) assert.ok(HIRE_TRANSITIONS[s].every((t) => (HIRE_STATUSES as readonly string[]).includes(t) && t !== s));
});

test("cancelling needs a reason", () => {
  assert.equal(parseStatusReason("cancelled", "").ok, false);
  assert.equal(parseStatusReason("cancelled", undefined).ok, false);
  assert.deepEqual(parseStatusReason("cancelled", " Role withdrawn "), { ok: true, value: "Role withdrawn" });
  assert.deepEqual(parseStatusReason("no_show", ""), { ok: true, value: null });
  assert.equal(parseStatusReason("no_show", "x".repeat(501)).ok, false);
});

test("changed fields ignore untouched and unchanged values", () => {
  const before = { startDate: "2030-01-06", managerId: null, hireType: "full_time" as const, department: "Ops", location: null, workArrangement: null };
  assert.deepEqual(changedHireFields(before, { startDate: "2030-01-13", department: "Ops", location: "Remote" }), ["startDate", "location"]);
  assert.deepEqual(changedHireFields(before, {}), []);
});

test("webhook payloads carry ids and flags only", () => {
  const row: HireEventRow = { id: "h", applicationId: "a", candidateId: "c", jobId: "j", status: "pending", startDate: null, managerId: null, hireType: null, department: "Secret Dept", location: "Secret City", workArrangement: null };
  const payload = hireEventPayload(row, { changed: ["department"] });
  assert.deepEqual(Object.keys(payload).sort(), ["application_id", "candidate_id", "changed", "hire_id", "job_id", "manager_id", "missing_fields", "start_date", "status"]);
  assert.ok(!JSON.stringify(payload).includes("Secret"));
});

test("hires are visible only on jobs the actor can see and holds onboarding.view for", () => {
  // Visible jobs come from visibleJobIds: confidential jobs are already left out for people not on the team.
  const visible = ["open-1", "team-job"];
  assert.deepEqual(hireVisibleJobs({ role: "recruiter" }, visible), visible);
  assert.equal(hireVisibleJobs({ role: "admin" }, null), null);
  // Executives and interviewers hold no onboarding.view anywhere.
  assert.deepEqual(hireVisibleJobs({ role: "executive" }, null), []);
  assert.deepEqual(hireVisibleJobs({ role: "interviewer" }, visible), []);
  // An interviewer who is a job's hiring manager sees hires on that job only.
  const jobPermissions = jobPermissionsFrom([{ jobId: "team-job", teamRole: "hiring_manager" }, { jobId: "other", teamRole: "interviewer" }]);
  assert.deepEqual(hireVisibleJobs({ role: "interviewer", jobPermissions }, ["team-job", "other"]), ["team-job"]);
  // Team grants never reach a job the actor cannot see (a confidential job they were removed from).
  assert.deepEqual(hireVisibleJobs({ role: "interviewer", jobPermissions }, ["other"]), []);
  assert.equal(TEAM_ROLE_PRESETS.interviewer.permissions.includes("onboarding.view"), false);
  assert.equal(TEAM_ROLE_PRESETS.coordinator.permissions.includes("onboarding.manage_hires"), false);
});
