import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  isPaletteShortcut,
  isShortcutsKey,
  matchScore,
  paletteCommands,
  rankMatches,
  shortcutGroups,
} from "./command-palette";
import { permissionsForRole, ROLES, type Role } from "./permissions";

const APP = join(import.meta.dirname, "..", "app");
const actor = (role: Role) => ({ role, permissions: permissionsForRole(role) });
const labels = (role: Role) => paletteCommands(actor(role)).map((c) => c.label);

/** The page file behind a palette link, so the test can read its `requireUser(...)`. */
function pageFile(href: string): string {
  const path = href.split("?")[0];
  const candidates = [
    join(APP, "(app)", "(home)", path, "page.tsx"),
    join(APP, "(app)", path, "page.tsx"),
    join(APP, "(public)", path, "page.tsx"),
  ];
  const found = candidates.find(existsSync);
  assert.ok(found, `no page for palette link ${href}`);
  return found;
}

test("every palette link opens for the roles it is shown to (its permission matches the page's own check)", () => {
  for (const role of ROLES) {
    const permissions = permissionsForRole(role);
    for (const command of paletteCommands(actor(role))) {
      if (!command.href) continue;
      const source = readFileSync(pageFile(command.href), "utf8");
      const required = /requireUser\("([a-z_.]+)"\)/.exec(source)?.[1];
      if (required) assert.ok(permissions.includes(required as never), `${role} is shown ${command.href}, which needs ${required}`);
    }
  }
});

test("roles see the destinations and actions their permissions allow", () => {
  const admin = labels("admin");
  for (const label of ["Home", "All candidates", "Hiring reports", "Roles", "Audit log", "New job", "Add candidate…", "Import candidates", "Sign out"]) {
    assert.ok(admin.includes(label), `admin should see ${label}`);
  }

  const recruiter = labels("recruiter");
  assert.ok(recruiter.includes("All candidates"));
  assert.ok(recruiter.includes("Add candidate…"));
  assert.ok(!recruiter.includes("Roles"), "recruiters can't manage roles");

  const interviewer = labels("interviewer");
  assert.ok(interviewer.includes("Home"));
  for (const label of ["New job", "Add candidate…", "Import candidates", "Hiring reports", "Roles", "Audit log", "Invite a teammate"]) {
    assert.ok(!interviewer.includes(label), `interviewer should not see ${label}`);
  }

  const executive = labels("executive");
  assert.ok(executive.includes("Executive dashboard"));
  assert.ok(!executive.includes("Home"), "executives land on their dashboard, not Home");
  for (const label of ["All candidates", "Active candidates", "Add candidate…", "Integrity review"]) {
    assert.ok(!executive.includes(label), `executive should not see ${label}`);
  }
  // Everyone can sign out, change the theme, and open their own settings.
  for (const role of ROLES) {
    const mine = labels(role);
    for (const label of ["Sign out", "Keyboard shortcuts", "Profile", "All settings"]) assert.ok(mine.includes(label), `${role}: ${label}`);
  }
});

test("command ids are unique so keyboard focus can follow a result", () => {
  for (const role of ROLES) {
    const ids = paletteCommands(actor(role)).map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, role);
  }
});

test("matching: every word must appear, prefixes rank first, accents and case are ignored", () => {
  assert.equal(matchScore("", "Anything"), 1);
  assert.equal(matchScore("zzz", "All jobs"), 0);
  assert.ok(matchScore("jobs", "Jobs dashboard") > matchScore("jobs", "All jobs"));
  assert.ok(matchScore("all jo", "All jobs") > 0);
  assert.equal(matchScore("jobs reports", "All jobs"), 0);
  assert.ok(matchScore("pipelines", "Jobs dashboard", ["pipelines"]) > 0);
  assert.ok(matchScore("jose", "José Álvarez") > 0);

  const items = ["All jobs", "Jobs dashboard", "Careers page"];
  assert.deepEqual(rankMatches(items, "jobs", (label) => ({ label })), ["Jobs dashboard", "All jobs"]);
  assert.deepEqual(rankMatches(items, "", (label) => ({ label })), items);
});

test("shortcuts: Ctrl+K or Cmd+K open the palette, ? opens the sheet, modifiers are respected", () => {
  const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
    key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods,
  });
  assert.ok(isPaletteShortcut(key("k", { ctrlKey: true })));
  assert.ok(isPaletteShortcut(key("K", { metaKey: true })));
  assert.ok(!isPaletteShortcut(key("k")));
  assert.ok(!isPaletteShortcut(key("k", { ctrlKey: true, shiftKey: true })));
  assert.ok(!isPaletteShortcut(key("k", { ctrlKey: true, altKey: true })));
  assert.ok(isShortcutsKey(key("?", { shiftKey: true })));
  assert.ok(!isShortcutsKey(key("?", { ctrlKey: true })));

  const mac = shortcutGroups(true).flatMap((g) => g.shortcuts);
  const pc = shortcutGroups(false).flatMap((g) => g.shortcuts);
  assert.deepEqual(mac[0].keys, [["⌘", "K"]]);
  assert.deepEqual(pc[0].keys, [["Ctrl", "K"]]);
});
