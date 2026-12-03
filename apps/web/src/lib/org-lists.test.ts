import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STAGES } from "@pennyats/db";
import { REJECTION_REASONS, rejectionReasonKey, rejectionReasonText } from "./candidate-review";
import { DEFAULT_REASON_GROUPS, flatReasons, LIMITS, parseListText, parseReasonText, readDefaultStages, readReasonGroups, readStringList, reasonGroupsText } from "./org-lists";

test("never saved: built-in reasons and stages, empty pickers", () => {
  assert.deepEqual(flatReasons(readReasonGroups(undefined)), [...REJECTION_REASONS]);
  assert.deepEqual(readDefaultStages(undefined), [...DEFAULT_STAGES]);
  assert.deepEqual(readStringList(undefined), []);
  // Junk falls back rather than breaking the app.
  assert.deepEqual(readReasonGroups([{ label: 5, reasons: "x" }]), DEFAULT_REASON_GROUPS);
  assert.deepEqual(readDefaultStages(["", "   "]), [...DEFAULT_STAGES]);
});

test("reason text round-trips, groups by # lines, and drops duplicates ignoring case", () => {
  assert.deepEqual(parseReasonText(reasonGroupsText(DEFAULT_REASON_GROUPS)), { ok: true, value: DEFAULT_REASON_GROUPS });
  const parsed = parseReasonText("No group yet\n# Fit\n  Not a fit  \nnot a fit\n\n# Empty\n# Logistics\nVisa");
  assert.deepEqual(parsed, { ok: true, value: [{ label: "Reasons", reasons: ["No group yet"] }, { label: "Fit", reasons: ["Not a fit"] }, { label: "Logistics", reasons: ["Visa"] }] });
});

test("reason limits: at least one, short enough, no note separator, not too many", () => {
  assert.equal(parseReasonText("# Only a heading").ok, false);
  assert.equal(parseReasonText("x".repeat(LIMITS.reasonLength + 1)).ok, false);
  assert.equal(parseReasonText("Late — very late").ok, false);
  assert.equal(parseReasonText(Array.from({ length: LIMITS.reasons + 1 }, (_, i) => `Reason ${i}`).join("\n")).ok, false);
});

test("lists: trimmed, unique, bounded; stages need at least one", () => {
  assert.deepEqual(parseListText(" Engineering \nSales\nengineering\n\n", { what: "department", maxLength: 100, maxItems: 200 }), { ok: true, value: ["Engineering", "Sales"] });
  assert.equal(parseListText("", { what: "stage", maxLength: 60, maxItems: 20, min: 1 }).ok, false);
  assert.equal(parseListText("a\nb\nc", { what: "stage", maxLength: 60, maxItems: 2 }).ok, false);
  assert.equal(parseListText("x".repeat(61), { what: "stage", maxLength: 60, maxItems: 2 }).ok, false);
});

test("a workspace reason is accepted and grouped; one not on the list is refused", () => {
  const custom = ["Team changed plans"];
  assert.equal(rejectionReasonText("Team changed plans", "hiring freeze", custom), "Team changed plans — hiring freeze");
  assert.equal(rejectionReasonText("Overqualified", null, custom), null);
  assert.equal(rejectionReasonKey("Team changed plans — hiring freeze", custom), "Team changed plans");
});
