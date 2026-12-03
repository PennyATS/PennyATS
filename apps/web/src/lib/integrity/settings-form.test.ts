import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_RULES } from "@pennyats/integrity";
import { readIntegrityConfig } from "./config";
import { fieldName, parseRuleSettingsForm, ruleSettingsRows } from "./settings-form";

/** A form where every rule is on at its defaults, like the page renders it. */
function defaultsForm(): Map<string, string> {
  const form = new Map<string, string>();
  for (const row of ruleSettingsRows({})) {
    form.set(fieldName.enabled(row.meta.id), "on");
    form.set(fieldName.ceiling(row.meta.id), row.ceiling);
    for (const p of row.params) form.set(fieldName.param(row.meta.id, p.name), String(p.value));
  }
  return form;
}
const getter = (form: Map<string, string>) => (name: string) => form.get(name) ?? null;

test("every rule gets a row, on by default, at its own severity", () => {
  const rows = ruleSettingsRows({});
  assert.equal(rows.length, DEFAULT_RULES.length);
  for (const row of rows) {
    assert.equal(row.enabled, true);
    assert.equal(row.ceiling, row.meta.defaultSeverity);
    // An info rule cannot be raised to needs_review from the settings page.
    if (row.meta.defaultSeverity === "info") assert.deepEqual(row.ceilingOptions, ["info"]);
  }
});

test("submitting the defaults saves nothing", () => {
  assert.deepEqual(parseRuleSettingsForm(getter(defaultsForm())), {});
});

test("an unchecked box turns a rule off; a lowered ceiling and changed thresholds are kept", () => {
  const form = defaultsForm();
  form.delete(fieldName.enabled("phone.shared"));
  form.set(fieldName.ceiling("profile_url.shared"), "info");
  form.set(fieldName.param("submission.rate", "perEmailMax"), "12");
  form.set(fieldName.param("submission.rate", "windowHours"), "9999"); // clamped to the max
  const config = parseRuleSettingsForm(getter(form));
  assert.deepEqual(config["phone.shared"], { enabled: false });
  assert.deepEqual(config["profile_url.shared"], { severityCeiling: "info" });
  assert.deepEqual(config["submission.rate"], { params: { perEmailMax: 12, windowHours: 168 } });
  // What the form produces is exactly what survives validation on save.
  assert.deepEqual(readIntegrityConfig(config), config);
  // And it renders back the way it was saved.
  const rows = ruleSettingsRows(config);
  assert.equal(rows.find((r) => r.meta.id === "phone.shared")!.enabled, false);
  assert.equal(rows.find((r) => r.meta.id === "profile_url.shared")!.ceiling, "info");
  assert.equal(rows.find((r) => r.meta.id === "submission.rate")!.params.find((p) => p.name === "perEmailMax")!.value, 12);
});

test("junk in number fields and a raised ceiling on an info rule are ignored", () => {
  const form = defaultsForm();
  form.set(fieldName.param("submission.rate", "perEmailMax"), "lots");
  form.set(fieldName.param("submission.rate", "perNetworkMax"), "");
  form.set(fieldName.ceiling("phone.shared"), "needs_review");
  assert.deepEqual(parseRuleSettingsForm(getter(form)), {});
});
