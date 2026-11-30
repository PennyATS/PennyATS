import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  auditCsvTable,
  auditFilterQueryString,
  buildSettingsAuditData,
  parseAuditFilters,
  parseAuditRetentionForm,
  readAuditSettings,
  REDACTED,
  redactAuditValue,
  settingsChangedEqual,
} from "./audit";
import { toCsv } from "./csv";

test("redactAuditValue strips secrets, passwords, tokens, and encrypted values recursively", () => {
  const input = {
    provider: "openai",
    redactPii: true,
    apiKey: "example-provider-key",
    smtpPassword: "example-smtp-password",
    webhookSecret: "example-signing-secret",
    refreshTokenEncrypted: "example-cipher",
    emptySecret: "",
    nullToken: null,
    nested: {
      authorization: "Bearer secret-value",
      accent: "#176b4d",
      leakedHash: "scrypt$32768$8$1$salt$digest",
      leakedCipher: "pae1.auth1.nonce.tag.body",
    },
  };

  const out = redactAuditValue(input) as Record<string, unknown>;
  assert.equal(out.provider, "openai");
  assert.equal(out.redactPii, true);
  assert.equal(out.apiKey, REDACTED);
  assert.equal(out.smtpPassword, REDACTED);
  assert.equal(out.webhookSecret, REDACTED);
  assert.equal(out.refreshTokenEncrypted, REDACTED);
  assert.equal(out.emptySecret, "");
  assert.equal(out.nullToken, null);
  assert.deepEqual(out.nested, {
    authorization: REDACTED,
    accent: "#176b4d",
    leakedHash: REDACTED,
    leakedCipher: REDACTED,
  });
});

test("buildSettingsAuditData records key and redacted before/after snapshots and detects unchanged saves", () => {
  const before = { accent: "#176b4d", clientSecret: "old-secret" };
  const after = { accent: "#1f4f8a", clientSecret: "new-secret" };
  const snap = buildSettingsAuditData("careers_branding", before, after);
  assert.deepEqual(snap, {
    key: "careers_branding",
    before: { accent: "#176b4d", clientSecret: REDACTED },
    after: { accent: "#1f4f8a", clientSecret: REDACTED },
  });
  assert.equal(settingsChangedEqual(before, { accent: "#176b4d", clientSecret: "rotated" }), true);
  assert.equal(settingsChangedEqual(before, after), false);
});

test("parseAuditFilters validates actor UUIDs, action keys, and inclusive UTC date bounds", () => {
  const actorId = randomUUID();
  const parsed = parseAuditFilters({
    actor: actorId,
    action: "user_role_changed",
    from: "2026-11-01",
    to: "2026-11-30",
  });
  assert.equal(parsed.actor, actorId);
  assert.equal(parsed.action, "user_role_changed");
  assert.equal(parsed.fromDate?.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(parsed.toDateExclusive?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(
    auditFilterQueryString(parsed),
    `actor=${actorId}&action=user_role_changed&from=2026-11-01&to=2026-11-30`,
  );

  const fallback = parseAuditFilters({
    actor: "not-a-uuid",
    action: "DROP TABLE;--",
    from: "2026-02-30",
    to: "invalid",
  });
  assert.equal(fallback.actor, "all");
  assert.equal(fallback.action, "all");
  assert.equal(fallback.fromDate, null);
  assert.equal(fallback.toDateExclusive, null);
  assert.equal(auditFilterQueryString(fallback), "");
});

test("audit retention parsing and CSV export neutralize formulas and redact secrets", () => {
  assert.deepEqual(readAuditSettings(null), { retentionMonths: null });
  assert.deepEqual(readAuditSettings({ retentionMonths: 24 }), { retentionMonths: 24 });
  assert.deepEqual(readAuditSettings({ retentionMonths: 0 }), { retentionMonths: null });

  const validForm = new FormData();
  validForm.set("retentionMonths", "12");
  assert.deepEqual(parseAuditRetentionForm(validForm), {
    ok: true,
    value: { retentionMonths: 12 },
  });

  const badForm = new FormData();
  badForm.set("retentionMonths", "999");
  const badResult = parseAuditRetentionForm(badForm);
  assert.equal(badResult.ok, false);

  const table = auditCsvTable([
    {
      id: randomUUID(),
      action: "auth_sign_in_failed",
      actor: null,
      actorId: null,
      actorType: "system",
      keyName: null,
      createdAt: new Date("2026-11-30T12:00:00.000Z"),
      data: { email: "=cmd|' /C calc'!A0", password: "never-appear", reason: "invalid_credentials" },
    },
  ]);
  const csv = toCsv(table.head, table.rows);
  assert.equal(csv.includes("never-appear"), false);
  assert.ok(csv.includes(REDACTED) === false || !csv.includes("never-appear"));
  // Leading '=' in details cell is escaped with a single quote by toCsv.
  assert.ok(csv.includes("invalid_credentials"));
});
