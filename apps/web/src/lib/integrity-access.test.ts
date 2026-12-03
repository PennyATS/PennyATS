import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accessField,
  applyIntegrityAccess,
  defaultIntegrityAccess,
  INTEGRITY_ACCESS_ROLES,
  parseIntegrityAccessForm,
  readIntegrityAccess,
} from "./integrity-access";
import { can, permissionsForRole, type Role } from "./permissions";

test("defaults follow the presets: hiring managers see but do not review; coordinators and interviewers get nothing", () => {
  const d = defaultIntegrityAccess();
  assert.deepEqual(d.hiring_manager, { view: true, review: false });
  assert.deepEqual(d.recruiter, { view: true, review: true });
  assert.deepEqual(d.ta_manager, { view: true, review: true });
  assert.deepEqual(d.coordinator, { view: false, review: false });
  assert.deepEqual(d.interviewer, { view: false, review: false });
  // Never changed: the presets apply as they are.
  for (const role of INTEGRITY_ACCESS_ROLES) assert.deepEqual(applyIntegrityAccess(role, permissionsForRole(role), null), permissionsForRole(role));
});

test("a workspace can turn access off and on per role, and review always brings view", () => {
  const access = readIntegrityAccess({ hiring_manager: { view: false }, coordinator: { review: true }, recruiter: { view: false, review: false } });
  const as = (role: Role) => ({ role, permissions: applyIntegrityAccess(role, permissionsForRole(role), access) });
  assert.equal(can(as("hiring_manager"), "integrity.view"), false);
  assert.equal(can(as("coordinator"), "integrity.view"), true);
  assert.equal(can(as("coordinator"), "integrity.review"), true);
  assert.equal(can(as("recruiter"), "integrity.review"), false);
  // Nothing else about the role changes.
  assert.equal(can(as("recruiter"), "applications.move"), true);
  assert.equal(can(as("coordinator"), "integrity.configure"), false);
});

test("admin, head of talent, and executive are never changed", () => {
  const off = readIntegrityAccess(Object.fromEntries(INTEGRITY_ACCESS_ROLES.map((r) => [r, { view: false, review: false }])));
  for (const role of ["admin", "head_of_talent"] as const) {
    for (const p of ["integrity.view", "integrity.review", "integrity.configure"] as const) {
      assert.equal(can({ role, permissions: applyIntegrityAccess(role, permissionsForRole(role), off) }, p), true, `${role} ${p}`);
    }
  }
  const junk = readIntegrityAccess({ executive: { view: true, review: true }, admin: { view: false } });
  assert.equal(can({ role: "executive", permissions: applyIntegrityAccess("executive", permissionsForRole("executive"), junk) }, "integrity.view"), false);
});

test("junk values fall back to the defaults; the form round-trips", () => {
  assert.deepEqual(readIntegrityAccess("nope"), defaultIntegrityAccess());
  assert.deepEqual(readIntegrityAccess({ recruiter: { view: "yes" }, made_up: { view: true } }), defaultIntegrityAccess());
  const d = defaultIntegrityAccess();
  const form = new Map<string, string>();
  for (const role of INTEGRITY_ACCESS_ROLES) {
    if (d[role].view) form.set(accessField(role, "view"), "on");
    if (d[role].review) form.set(accessField(role, "review"), "on");
  }
  assert.deepEqual(parseIntegrityAccessForm((n) => form.get(n) ?? null), d);
  // An unchecked view with a checked review is read as both on.
  assert.deepEqual(parseIntegrityAccessForm((n) => (n === accessField("coordinator", "review") ? "on" : null)).coordinator, { view: true, review: true });
});
