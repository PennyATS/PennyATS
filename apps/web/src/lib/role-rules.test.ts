import assert from "node:assert/strict";
import { test } from "node:test";
import { readIntegrityAccess } from "./integrity-access";
import { can, PERMISSIONS, ROLE_PRESETS, ROLES, type Permission } from "./permissions";
import {
  canAssignRolePermissions,
  describeAccess,
  effectivePermissions,
  PERMISSION_INFO,
  permissionsBeyond,
  readRoleInput,
  removesLastRoleManager,
  roleEditRemovesLastManager,
} from "./role-rules";

test("presets resolve from code (with integrity access); custom roles from their row; unknown names grant nothing", () => {
  for (const role of ROLES) assert.deepEqual(effectivePermissions({ key: role, isSystem: true, permissions: [] }, null), ROLE_PRESETS[role].permissions);
  // A stored list on a preset row is ignored: code wins, so upgrades apply.
  assert.deepEqual(effectivePermissions({ key: "interviewer", isSystem: true, permissions: ["roles.manage"] }, null), ROLE_PRESETS.interviewer.permissions);
  const off = readIntegrityAccess({ hiring_manager: { view: false } });
  assert.equal(effectivePermissions({ key: "hiring_manager", isSystem: true, permissions: null }, off).includes("integrity.view"), false);
  assert.deepEqual(effectivePermissions({ key: "nope", isSystem: true, permissions: ["jobs.view"] }, null), []);
  // Custom: catalog order, duplicates and unknown names dropped; integrity access does not apply.
  assert.deepEqual(effectivePermissions({ key: "custom_x", isSystem: false, permissions: ["notes.view", "jobs.view", "jobs.view", "fraud.detect"] }, off), ["jobs.view", "notes.view"]);
});

test("a custom role's permissions decide access, and a bare custom key grants nothing", () => {
  const perms = effectivePermissions({ key: "custom_x", isSystem: false, permissions: ["jobs.view", "candidates.view"] }, null);
  assert.equal(can({ role: "custom_x", permissions: perms }, "candidates.view"), true);
  assert.equal(can({ role: "custom_x", permissions: perms }, "candidates.create"), false);
  assert.equal(can({ role: "custom_x" }, "jobs.view"), false);
});

test("role input: names and descriptions are trimmed and bounded, permissions validated and ordered", () => {
  const ok = readRoleInput({ name: "  Sourcer   lead ", description: " finds people ", permissions: ["candidates.view", "jobs.view"] });
  assert.deepEqual(ok, { ok: true, value: { name: "Sourcer lead", description: "finds people", permissions: ["jobs.view", "candidates.view"] } });
  assert.equal(readRoleInput({ name: " ", description: "", permissions: [] }).ok, false);
  assert.equal(readRoleInput({ name: "x".repeat(61), description: "", permissions: [] }).ok, false);
  assert.equal(readRoleInput({ name: "A", description: "x".repeat(301), permissions: [] }).ok, false);
  assert.equal(readRoleInput({ name: "A", description: "", permissions: ["admin.everything"] }).ok, false);
  const missingBase = readRoleInput({ name: "A", description: "", permissions: ["integrity.review"] });
  assert.equal(missingBase.ok, false);
  assert.match(!missingBase.ok ? missingBase.error : "", /needs "See integrity observations"/);
});

test("every preset can be cloned as is", () => {
  for (const role of ROLES) assert.equal(readRoleInput({ name: "Copy", description: "", permissions: [...ROLE_PRESETS[role].permissions] }).ok, true, role);
});

test("nobody can grant or invite to more access than they have, unless they manage roles", () => {
  const recruiter = { role: "recruiter" };
  assert.deepEqual(permissionsBeyond(recruiter, ["jobs.view", "privacy.delete"]), ["privacy.delete"]);
  assert.deepEqual(permissionsBeyond({ role: "admin" }, [...PERMISSIONS]), []);
  const taManager = { role: "ta_manager" };
  assert.equal(canAssignRolePermissions(taManager, ROLE_PRESETS.recruiter.permissions), true);
  assert.equal(canAssignRolePermissions(taManager, ["privacy.delete"]), false);
  assert.equal(canAssignRolePermissions(recruiter, ["jobs.view"]), false);
  assert.equal(canAssignRolePermissions({ role: "admin" }, [...PERMISSIONS]), true);
});

test("the last person who can manage roles can't lose that access through a role change, deactivation, or a role edit", () => {
  const base = { currentManages: true, currentActive: true, nextManages: true, nextActive: true, activeManagerCount: 1 };
  assert.equal(removesLastRoleManager({ ...base, nextManages: false }), true);
  assert.equal(removesLastRoleManager({ ...base, nextActive: false }), true);
  assert.equal(removesLastRoleManager({ ...base, nextManages: false, activeManagerCount: 2 }), false);
  assert.equal(removesLastRoleManager({ ...base, currentManages: false, nextManages: false }), false);
  assert.equal(removesLastRoleManager(base), false);
  const edit = { managesBefore: true, managesAfter: false, activeMembers: 2, activeManagersElsewhere: 0 };
  assert.equal(roleEditRemovesLastManager(edit), true);
  assert.equal(roleEditRemovesLastManager({ ...edit, activeManagersElsewhere: 1 }), false);
  assert.equal(roleEditRemovesLastManager({ ...edit, activeMembers: 0 }), false);
  assert.equal(roleEditRemovesLastManager({ ...edit, managesAfter: true }), false);
});

test("every permission has a plain-language label and help text", () => {
  for (const p of PERMISSIONS) {
    assert.ok(PERMISSION_INFO[p]?.label, p);
    assert.ok(PERMISSION_INFO[p]?.help, p);
  }
});

test("the preview describes scope, actions, and administration in plain sentences", () => {
  assert.deepEqual(describeAccess([]), ["No jobs or candidates."]);
  const interviewer = describeAccess(ROLE_PRESETS.interviewer.permissions);
  assert.ok(interviewer.includes("Jobs: only the jobs they are on the hiring team for."));
  assert.ok(interviewer.includes("Sees other scorecards only after submitting their own."));
  const admin = describeAccess(ROLE_PRESETS.admin.permissions);
  assert.ok(admin.includes("Jobs: every job, including confidential ones."));
  assert.ok(admin.some((l) => l.startsWith("Administration:") && l.includes("manage roles")));
  const exec = describeAccess(ROLE_PRESETS.executive.permissions as Permission[]);
  assert.ok(exec.includes("Candidates: no individual candidate records."));
  for (const lines of [interviewer, admin, exec]) for (const l of lines) assert.doesNotMatch(l, /fraud|score\b/i);
});
