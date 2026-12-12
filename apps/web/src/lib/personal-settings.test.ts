import assert from "node:assert/strict";
import { test } from "node:test";
import { filterPreferredNotifications, isTimeZone, normalizePreferences, parseAccountEmail, parseProfile } from "./personal-settings";

function profile(values: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return parseProfile(form);
}

test("profile parsing trims fields and validates the palette and IANA timezone", () => {
  const zone = Intl.supportedValuesOf("timeZone")[0];
  assert.deepEqual(profile({ name: "  Ada Lovelace  ", title: "  Engineer  ", timeZone: zone, avatarColor: "blue" }), { ok: true, value: { name: "Ada Lovelace", title: "Engineer", timeZone: zone, avatarColor: "blue" } });
  assert.equal(profile({ name: "  ", title: "", timeZone: "", avatarColor: "sage" }).ok, false);
  assert.equal(profile({ name: "Ada", title: "", timeZone: "Mars/Olympus", avatarColor: "sage" }).ok, false);
  assert.equal(profile({ name: "Ada", title: "", timeZone: "", avatarColor: "invisible" }).ok, false);
  assert.equal(isTimeZone(zone), true);
  assert.equal(isTimeZone("Mars/Olympus"), false);
  assert.deepEqual(parseAccountEmail("  ADA@Example.COM  "), { ok: true, value: "ada@example.com" });
});

test("notification filtering defaults on and applies each user's choices", () => {
  const preferences = new Map([
    ["a", normalizePreferences({ stage_changed: false })],
    ["b", normalizePreferences({})],
  ]);
  const rows = [
    { userId: "a", kind: "stage_changed" as const },
    { userId: "a", kind: "application" as const },
    { userId: "b", kind: "stage_changed" as const },
  ];
  assert.deepEqual(filterPreferredNotifications(rows, preferences), rows.slice(1));
  assert.deepEqual(normalizePreferences(null), { application: true, stage_changed: true, interview_assigned: true, workflow: true });
});
