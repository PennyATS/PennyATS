import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { openSecret, rekeySecret, sealSecret, secretNeedsRekey } from "./secret-encryption";

const AUTH = "test-only-random-auth-secret-at-least-32-characters";

function withEnv(env: Record<string, string | undefined>, run: () => void) {
  const before = {
    AUTH_SECRET: process.env.AUTH_SECRET,
    PENNYATS_SECRET_KEYS: process.env.PENNYATS_SECRET_KEYS,
    PENNYATS_SECRET_ACTIVE_KEY: process.env.PENNYATS_SECRET_ACTIVE_KEY,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function legacySeal(purposeDomain: string, plaintext: string, authSecret: string): string {
  const key = createHash("sha256").update(purposeDomain).update(authSecret).digest();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".");
}

test("integration secrets are sealed with a key id and bound to purpose", () => withEnv({
  AUTH_SECRET: AUTH,
  PENNYATS_SECRET_KEYS: undefined,
  PENNYATS_SECRET_ACTIVE_KEY: undefined,
}, () => {
  const context = { purpose: "webhook.signing" as const };
  const sealed = sealSecret("whsec_test", context);
  assert.match(sealed, /^pas1\.auth1\./);
  assert.equal(sealed.includes("whsec_test"), false);
  assert.equal(openSecret(sealed, context), "whsec_test");
  assert.throws(() => openSecret(sealed, { purpose: "scheduling.email_body" }));
}));

test("legacy sealed secrets remain readable and can be rotated onto a dedicated key", () => withEnv({
  AUTH_SECRET: AUTH,
  PENNYATS_SECRET_KEYS: undefined,
  PENNYATS_SECRET_ACTIVE_KEY: undefined,
}, () => {
  const context = { purpose: "google.refresh_token" as const, subject: "user-1" };
  const legacy = legacySeal("pennyats-google-calendar-v1\0", "refresh-token", AUTH);
  assert.equal(openSecret(legacy, context), "refresh-token");
  assert.equal(secretNeedsRekey(legacy), true);

  const key = randomBytes(32).toString("base64url");
  process.env.PENNYATS_SECRET_KEYS = `sec2026=${key}`;
  process.env.PENNYATS_SECRET_ACTIVE_KEY = "sec2026";
  const rotated = rekeySecret(legacy, context);
  assert.match(rotated, /^pas1\.sec2026\./);
  assert.equal(openSecret(rotated, context), "refresh-token");
  assert.equal(secretNeedsRekey(rotated), false);
  assert.throws(() => openSecret(rotated, { ...context, subject: "other-user" }));
}));
