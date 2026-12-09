import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ROLES } from "./permissions";
import { hasOrganizationSettings, SETTINGS_PAGES, settingsGroupsFor, settingsPagesFor } from "./settings-nav";

const SETTINGS_DIR = join(import.meta.dirname, "..", "app", "(app)", "settings");

test("every settings page is in the hub, and the hub's permission matches the page's own check", () => {
  const dirs = readdirSync(SETTINGS_DIR).filter((d) => statSync(join(SETTINGS_DIR, d)).isDirectory());
  const listed = new Map(SETTINGS_PAGES.map((p) => [p.href.slice("/settings/".length), p]));
  for (const dir of dirs) {
    const entry = listed.get(dir);
    assert.ok(entry, `settings/${dir} is missing from SETTINGS_PAGES`);
    const source = readFileSync(join(SETTINGS_DIR, dir, "page.tsx"), "utf8");
    const match = source.match(/requireUser\((?:"([a-z_.]+)"|undefined)?(?:,\s*\{[^}]*\})?\)/);
    assert.ok(match, `settings/${dir}/page.tsx calls requireUser`);
    assert.equal(entry.permission, match[1] ?? null, `settings/${dir}: hub permission matches the page`);
  }
  for (const key of listed.keys()) assert.ok(dirs.includes(key), `SETTINGS_PAGES lists /settings/${key}, which does not exist`);
});

test("everyone gets their own account settings; only some roles get organization settings", () => {
  for (const role of ROLES) {
    const labels = settingsPagesFor({ role }).map((p) => p.label);
    assert.ok(labels.includes("Account security"), role);
  }
  assert.equal(hasOrganizationSettings({ role: "interviewer" }), false);
  assert.equal(hasOrganizationSettings({ role: "hiring_manager" }), false);
  assert.equal(hasOrganizationSettings({ role: "admin" }), true);
  assert.deepEqual(settingsGroupsFor({ role: "interviewer" }).map((g) => g.group), ["Your account"]);
  assert.equal(settingsPagesFor({ role: "admin" }).length, SETTINGS_PAGES.length);
  // A custom role sees exactly what its permissions open.
  assert.deepEqual(settingsPagesFor({ role: "custom_x", permissions: ["roles.manage"] }).filter((p) => p.group !== "Your account").map((p) => p.label), ["Roles"]);
});
