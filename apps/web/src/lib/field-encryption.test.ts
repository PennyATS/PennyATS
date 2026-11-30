import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { openSensitiveField, rekeySensitiveField, sealSensitiveField } from "./field-encryption";

const context = { candidateId: "b15b341b-4f31-45af-b417-bc441abecb79", field: "eeo.gender" } as const;

function withKeys(run: () => void) {
  const before = {
    secret: process.env.AUTH_SECRET,
    keys: process.env.PENNYATS_FIELD_KEYS,
    active: process.env.PENNYATS_FIELD_ACTIVE_KEY,
  };
  process.env.AUTH_SECRET = "test-only-random-auth-secret-at-least-32-characters";
  delete process.env.PENNYATS_FIELD_KEYS;
  delete process.env.PENNYATS_FIELD_ACTIVE_KEY;
  try { run(); } finally {
    for (const [name, value] of [
      ["AUTH_SECRET", before.secret],
      ["PENNYATS_FIELD_KEYS", before.keys],
      ["PENNYATS_FIELD_ACTIVE_KEY", before.active],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("EEO field encryption is authenticated and bound to its candidate and field", () => withKeys(() => {
  const sealed = sealSensitiveField("Woman", context);
  assert.match(sealed, /^pae1\.auth1\./);
  assert.equal(sealed.includes("Woman"), false);
  assert.equal(openSensitiveField(sealed, context), "Woman");
  assert.notEqual(sealSensitiveField("Woman", context), sealed);
  assert.throws(() => openSensitiveField(sealed, { ...context, candidateId: randomUUID() }));
  assert.throws(() => openSensitiveField(sealed, { ...context, field: "eeo.raceEthnicity" }));
  const parts = sealed.split(".");
  parts[4] = Buffer.from("changed").toString("base64url");
  assert.throws(() => openSensitiveField(parts.join("."), context));
}));

test("legacy plaintext can be re-encrypted and an old key can be rotated", () => withKeys(() => {
  assert.equal(openSensitiveField("Woman", context), "Woman");
  const old = rekeySensitiveField("Woman", context);
  assert.equal(openSensitiveField(old, context), "Woman");

  const key1 = Buffer.alloc(32, 1).toString("base64url");
  const key2 = Buffer.alloc(32, 2).toString("base64url");
  process.env.PENNYATS_FIELD_KEYS = `key1=${key1},key2=${key2}`;
  process.env.PENNYATS_FIELD_ACTIVE_KEY = "key1";
  const first = sealSensitiveField("Asian", { ...context, field: "eeo.raceEthnicity" });
  process.env.PENNYATS_FIELD_ACTIVE_KEY = "key2";
  const rotated = rekeySensitiveField(first, { ...context, field: "eeo.raceEthnicity" });
  assert.match(rotated, /^pae1\.key2\./);
  assert.equal(openSensitiveField(rotated, { ...context, field: "eeo.raceEthnicity" }), "Asian");

  process.env.PENNYATS_FIELD_KEYS = `key2=${key2}`;
  assert.throws(() => openSensitiveField(first, { ...context, field: "eeo.raceEthnicity" }));
  assert.equal(openSensitiveField(rotated, { ...context, field: "eeo.raceEthnicity" }), "Asian");
  assert.equal(rekeySensitiveField(rotated, { ...context, field: "eeo.raceEthnicity" }), rotated);
}));

test("invalid key configuration fails closed", () => withKeys(() => {
  process.env.PENNYATS_FIELD_ACTIVE_KEY = "";
  assert.equal(openSensitiveField(sealSensitiveField("Woman", context), context), "Woman");
  process.env.PENNYATS_FIELD_KEYS = "bad=short";
  process.env.PENNYATS_FIELD_ACTIVE_KEY = "bad";
  assert.throws(() => sealSensitiveField("Woman", context));
}));
