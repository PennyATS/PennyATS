import assert from "node:assert/strict";
import { test } from "node:test";
import { differingFields, planApplications, resolveFields, validateMergeRequest, type Contact, type MergeApplication } from "./candidate-merge-rules";

const blank: Contact = { fullName: null, email: null, phone: null, linkedinUrl: null, location: null, source: null };
const A: Contact = { ...blank, fullName: "Sam Rivera", email: "sam@example.com", phone: null, location: "Austin" };
const B: Contact = { ...blank, fullName: "Samuel Rivera", email: "sam.r@example.com", phone: "555-0100", location: null };

test("the surviving profile wins by default, but gaps are filled from the other", () => {
  assert.deepEqual(resolveFields(A, B), { ...blank, fullName: "Sam Rivera", email: "sam@example.com", phone: "555-0100", location: "Austin" });
});

test("a choice picks the other side, and never discards data when the chosen side is empty", () => {
  const r = resolveFields(A, B, { fullName: "merge", phone: "keep", location: "merge" });
  assert.equal(r.fullName, "Samuel Rivera");
  assert.equal(r.phone, "555-0100");
  assert.equal(r.location, "Austin");
});

test("fields that differ are flagged for a person to look at", () => {
  assert.deepEqual(differingFields(A, B), ["fullName", "email"]);
  assert.deepEqual(differingFields(A, { ...A, email: "SAM@example.com" }), []);
});

const app = (id: string, jobId: string, status: MergeApplication["status"], day: number, hasHire = false): MergeApplication =>
  ({ id, jobId, status, stageChangedAt: new Date(Date.UTC(2026, 11, day)), hasHire });

test("applications to different jobs just move over", () => {
  const plan = planApplications([app("k1", "j1", "active", 1)], [app("m1", "j2", "active", 1)]);
  assert.deepEqual(plan, { moves: ["m1"], conflicts: [], blockers: [] });
});

test("one rejected and one active: the active one stays", () => {
  const plan = planApplications([app("k1", "j1", "rejected", 5)], [app("m1", "j1", "active", 1)]);
  assert.equal(plan.conflicts[0].winnerId, "m1");
  assert.equal(plan.conflicts[0].loserId, "k1");
  assert.deepEqual(plan.moves, []);
});

test("hired beats active; ties go to the more recent move, then to the surviving profile", () => {
  assert.equal(planApplications([app("k", "j", "active", 9)], [app("m", "j", "hired", 1)]).conflicts[0].winnerId, "m");
  assert.equal(planApplications([app("k", "j", "active", 1)], [app("m", "j", "active", 9)]).conflicts[0].winnerId, "m");
  assert.equal(planApplications([app("k", "j", "active", 3)], [app("m", "j", "active", 3)]).conflicts[0].winnerId, "k");
});

test("a person's choice overrides the default", () => {
  const plan = planApplications([app("k", "j", "rejected", 5)], [app("m", "j", "active", 1)], { j: "keep" });
  assert.equal(plan.conflicts[0].winnerId, "k");
  assert.equal(plan.conflicts[0].reason, "Chosen by you.");
});

test("two hire records for the same job block the merge", () => {
  const plan = planApplications([app("k", "j", "hired", 1, true)], [app("m", "j", "hired", 2, true)]);
  assert.equal(plan.blockers.length, 1);
  assert.equal(planApplications([app("k", "j", "hired", 1, true)], [app("m", "j", "active", 2)]).blockers.length, 0);
});

test("a profile cannot be merged into itself", () => {
  assert.ok(validateMergeRequest("a", "a"));
  assert.equal(validateMergeRequest("a", "b"), null);
});
