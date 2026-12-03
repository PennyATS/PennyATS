import { test } from "node:test";
import assert from "node:assert/strict";
import { applicationActions } from "./action-hints";
import { ROLE_PRESETS } from "./permissions";

const actor = (role: keyof typeof ROLE_PRESETS, jobPermissions = {}) => ({ role, permissions: ROLE_PRESETS[role].permissions, jobPermissions });

test("recruiters can do everything, so there is no hint", () => {
  assert.deepEqual(applicationActions(actor("recruiter"), "j1"), { move: true, reject: true, hire: true, hint: null });
});

test("coordinators can move but are told who rejects and hires", () => {
  const a = applicationActions(actor("coordinator"), "j1");
  assert.equal(a.move, true);
  assert.equal(a.reject, false);
  assert.equal(a.hire, false);
  assert.match(a.hint ?? "", /can't reject or hire/);
});

test("interviewers can't change anything and are told so", () => {
  const a = applicationActions(actor("interviewer"), "j1");
  assert.deepEqual([a.move, a.reject, a.hire], [false, false, false]);
  assert.match(a.hint ?? "", /Ask the job's recruiter/);
});

test("a hiring team role adds actions on that job only", () => {
  const user = actor("interviewer", { j1: ["applications.move", "applications.reject", "applications.hire"] });
  assert.equal(applicationActions(user, "j1").hint, null);
  assert.equal(applicationActions(user, "j2").move, false);
});
