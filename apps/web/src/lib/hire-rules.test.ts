import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canTransition,
  changedHireFields,
  hireDefaultsFromJob,
  hireEventData,
  CANCEL_REASON_CODES,
  UNHIRE_OK_STATUSES,
  hireVisibleJobs,
  HIRE_STATUSES,
  HIRE_TYPES,
  HIRE_TRANSITIONS,
  isIsoDate,
  missingHireFields,
  parseHireDetails,
  parseCancelReason,
  type HireEventRow,
} from "./hire-rules";

import { EMPLOYMENT_TYPES } from "./job-fields";
import { TEAM_ROLE_PRESETS, jobPermissionsFrom } from "./permissions";

const MANAGER = "4f7b1d0e-8f55-4b8e-9d3c-0d1a6a3a2b11";

test("missing fields flag every skipped detail", () => {
  const none = { startDate: null, managerUserId: null, hireType: null, department: null, location: null };
  assert.deepEqual(missingHireFields(none), ["start_date", "manager_user_id", "hire_type", "department", "location"]);
  assert.deepEqual(missingHireFields({ ...none, startDate: "2030-01-06", department: "Engineering" }), ["manager_user_id", "hire_type", "location"]);
  assert.deepEqual(missingHireFields({ startDate: "2030-01-06", managerUserId: MANAGER, hireType: "full_time", department: "Ops", location: "Remote" }), []);
});

test("job details prefill the hire, and hire types are the job's employment types", () => {
  const d = hireDefaultsFromJob({ department: "Engineering", location: "Austin", employmentType: "contract", workplaceType: "hybrid", hiringManagerId: MANAGER, targetStartDate: "2030-02-03" });
  assert.deepEqual(d, { startDate: "2030-02-03", managerUserId: MANAGER, hireType: "contract", department: "Engineering", location: "Austin", workArrangement: "hybrid" });
  const bare = hireDefaultsFromJob({ department: null, location: null, employmentType: null, workplaceType: null, hiringManagerId: null, targetStartDate: null });
  assert.equal(missingHireFields(bare).length, 5);
  assert.deepEqual([...HIRE_TYPES], Object.keys(EMPLOYMENT_TYPES));
});

test("details are validated and only present keys are returned", () => {
  assert.deepEqual(parseHireDetails({ startDate: "2030-01-06" }), { ok: true, value: { startDate: "2030-01-06" } });
  assert.deepEqual(parseHireDetails({ department: "  Finance ", location: "" }), { ok: true, value: { department: "Finance", location: null } });
  assert.deepEqual(parseHireDetails({ startDate: "" }), { ok: true, value: { startDate: null } });
  assert.deepEqual(parseHireDetails({ contactEmail: " ada@example.com ", workEmail: "" }), { ok: true, value: { contactEmail: "ada@example.com", workEmail: null } });
  for (const bad of [{ startDate: "2030-02-30" }, { startDate: "next week" }, { managerUserId: "bob" }, { hireType: "volunteer" }, { hireType: "contractor" }, { workArrangement: "moon" }, { department: "x".repeat(201) }, { contactEmail: "not an email" }, { jobTitle: "" }]) {
    assert.equal(parseHireDetails(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(isIsoDate("2028-02-29"), true);
  assert.equal(isIsoDate("2029-02-29"), false);
});

test("sensitive fields have nowhere to go", () => {
  const parsed = parseHireDetails({ ssn: "000-00-0000", bankAccount: "123", governmentId: "X1", startDate: "2030-01-06" });
  assert.deepEqual(parsed, { ok: true, value: { startDate: "2030-01-06" } });
});

test("status transitions follow the design doc", () => {
  assert.equal(canTransition("pending", "preboarding"), true);
  assert.equal(canTransition("preboarding", "active"), true);
  assert.equal(canTransition("pending", "active"), true);
  assert.equal(canTransition("active", "completed"), true);
  assert.equal(canTransition("active", "cancelled"), false, "an active hire cannot be cancelled");
  assert.equal(canTransition("active", "pending"), false);
  assert.equal(canTransition("preboarding", "pending"), false);
  assert.equal(canTransition("completed", "cancelled"), false);
  assert.equal(canTransition("cancelled", "pending"), true);
  assert.equal(canTransition("no_show", "pending"), true);
  assert.equal(canTransition("pending", "pending"), false);
  for (const s of HIRE_STATUSES) assert.ok(HIRE_TRANSITIONS[s].every((t) => (HIRE_STATUSES as readonly string[]).includes(t) && t !== s));
  assert.deepEqual([...UNHIRE_OK_STATUSES], ["cancelled", "no_show"]);
});

test("cancelling needs a reason code from the list, with an optional staff note", () => {
  assert.equal(parseCancelReason(undefined, "").ok, false);
  assert.equal(parseCancelReason("because", "").ok, false);
  assert.deepEqual(parseCancelReason("withdrew", " Took another job "), { ok: true, value: { code: "withdrew", note: "Took another job" } });
  assert.deepEqual(parseCancelReason("other", ""), { ok: true, value: { code: "other", note: null } });
  assert.equal(parseCancelReason("other", "x".repeat(501)).ok, false);
  assert.deepEqual([...CANCEL_REASON_CODES], ["offer_declined", "offer_rescinded", "withdrew", "no_show", "other"]);
});

test("changed fields ignore untouched and unchanged values", () => {
  const before = { startDate: "2030-01-06", managerUserId: null, hireType: "full_time" as const, department: "Ops", location: null, workArrangement: null, preferredName: null, contactEmail: null, jobTitle: "Engineer", timeZone: null, workEmail: null, externalRef: null };
  assert.deepEqual(changedHireFields(before, { startDate: "2030-01-13", department: "Ops", location: "Remote" }), ["startDate", "location"]);
  assert.deepEqual(changedHireFields(before, {}), []);
});

test("webhook payloads match the design doc and carry ids, enums, and dates only", () => {
  const row: HireEventRow = { id: "h", applicationId: "a", candidateId: "c", jobId: "j", status: "pending", hireType: "full_time", startDate: "2030-01-06", managerUserId: MANAGER, department: "Ops", workArrangement: "hybrid" };
  assert.deepEqual(Object.keys(hireEventData.created(row)).sort(), ["application_id", "candidate_id", "department", "hire_id", "hire_type", "job_id", "manager_user_id", "start_date", "status", "work_arrangement"]);
  assert.deepEqual(Object.keys(hireEventData.updated(row, ["department"])).sort(), ["changed", "hire_id", "manager_user_id", "start_date"]);
  assert.deepEqual(Object.keys(hireEventData.updated(row, ["start_date"], "2030-01-01")).sort(), ["changed", "hire_id", "manager_user_id", "previous_start_date", "start_date"]);
  assert.deepEqual(Object.keys(hireEventData.started(row, new Date(0), "user")).sort(), ["application_id", "hire_id", "job_id", "start_date", "started_at", "via"]);
  assert.deepEqual(Object.keys(hireEventData.completed(row, new Date(0))).sort(), ["application_id", "completed_at", "hire_id", "job_id"]);
  assert.deepEqual(Object.keys(hireEventData.noShow(row)).sort(), ["application_id", "hire_id", "job_id", "start_date"]);
  assert.deepEqual(hireEventData.cancelled(row, "withdrew"), { hire_id: "h", application_id: "a", candidate_id: "c", job_id: "j", reason_code: "withdrew" });
  assert.ok(!JSON.stringify(hireEventData.created({ ...row, department: "Ops" })).includes("note"));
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
  assert.equal(TEAM_ROLE_PRESETS.hiring_manager.permissions.includes("onboarding.manage_hires"), false, "a hiring manager sees hires but a recruiter manages them");
  assert.equal(TEAM_ROLE_PRESETS.recruiter.permissions.includes("onboarding.manage_hires"), true);
});
