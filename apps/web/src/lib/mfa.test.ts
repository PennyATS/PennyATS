import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  formatTotpSecret,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashRecoveryCode,
  isRecentlyReauthenticated,
  mfaSecretNeedsRekey,
  normalizeRecoveryCode,
  openMfaSecret,
  REAUTH_MAX_AGE_MS,
  RECOVERY_CODE_COUNT,
  rekeyMfaSecret,
  sealMfaSecret,
  TOTP_PERIOD_SECONDS,
  totpProvisioningUri,
  totpQrDataUrl,
  verifyTotpCode,
} from "./mfa";
import { createRateLimiter } from "./rate-limit";

function makeEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    AUTH_SECRET: "test-only-random-auth-secret-at-least-32-characters",
    ...overrides,
  };
}

test("MFA secret encryption is authenticated, bound to userId, and supports rotatable keys", () => {
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const secret = generateTotpSecret();
  const env = makeEnv();

  const sealed = sealMfaSecret(secret, userId, env);
  assert.match(sealed, /^pam1\.auth1\./);
  assert.equal(sealed.includes(secret), false);
  assert.notEqual(sealMfaSecret(secret, userId, env), sealed);
  assert.equal(openMfaSecret(sealed, userId, env), secret);

  // Secret cannot be transplanted to another user's row or tampered with.
  assert.throws(() => openMfaSecret(sealed, otherUserId, env));
  const tampered = sealed.split(".");
  tampered[4] = Buffer.from("modified-payload").toString("base64url");
  assert.throws(() => openMfaSecret(tampered.join("."), userId, env));

  // Dedicated keyring rotation and lost-key failure.
  const key1 = Buffer.alloc(32, 4).toString("base64url");
  const key2 = Buffer.alloc(32, 9).toString("base64url");
  const envKey1 = makeEnv({
    PENNYATS_MFA_KEYS: `mfa1=${key1},mfa2=${key2}`,
    PENNYATS_MFA_ACTIVE_KEY: "mfa1",
  });
  assert.equal(mfaSecretNeedsRekey(sealed, envKey1), true);
  const rotated1 = rekeyMfaSecret(sealed, userId, envKey1);
  assert.match(rotated1, /^pam1\.mfa1\./);
  assert.equal(openMfaSecret(rotated1, userId, envKey1), secret);

  const envKey2 = makeEnv({
    PENNYATS_MFA_KEYS: `mfa1=${key1},mfa2=${key2}`,
    PENNYATS_MFA_ACTIVE_KEY: "mfa2",
  });
  const rotated2 = rekeyMfaSecret(rotated1, userId, envKey2);
  assert.match(rotated2, /^pam1\.mfa2\./);
  assert.equal(mfaSecretNeedsRekey(rotated2, envKey2), false);

  // Removing mfa1 makes secrets still under mfa1 unreadable while mfa2 continues to work.
  const envLostKey1 = makeEnv({
    PENNYATS_MFA_KEYS: `mfa2=${key2}`,
    PENNYATS_MFA_ACTIVE_KEY: "mfa2",
  });
  assert.throws(() => openMfaSecret(rotated1, userId, envLostKey1));
  assert.equal(openMfaSecret(rotated2, userId, envLostKey1), secret);

  // Invalid key configuration fails closed.
  assert.throws(() => sealMfaSecret(secret, userId, makeEnv({ AUTH_SECRET: "too-short" })));
  assert.throws(() =>
    sealMfaSecret(
      secret,
      userId,
      makeEnv({ PENNYATS_MFA_KEYS: "bad=not32bytes", PENNYATS_MFA_ACTIVE_KEY: "bad" }),
    ),
  );
});

test("TOTP provisioning URI and SVG QR data URL render offline without exposing scripts", async () => {
  const secret = generateTotpSecret();
  const formatted = formatTotpSecret(secret);
  assert.equal(formatted.replace(/\s+/g, ""), secret);

  const uri = totpProvisioningUri("recruiter.mfa@example.com", secret);
  assert.match(uri, /^otpauth:\/\/totp\/PennyATS:/);
  assert.ok(uri.includes("issuer=PennyATS"));

  const qr = await totpQrDataUrl(uri);
  assert.match(qr, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(qr.slice("data:image/svg+xml;base64,".length), "base64").toString("utf8");
  assert.match(svg, /<svg\b/);
  assert.equal(/<script\b/i.test(svg), false);
});

test("TOTP verification accepts valid codes within ±1 step and rejects wrong or replayed codes", () => {
  const secret = generateTotpSecret();
  const baseTime = 1_795_900_015_000; // Mid-step timestamp

  const prevCode = generateTotpCode(secret, baseTime - TOTP_PERIOD_SECONDS * 1000);
  const currentCode = generateTotpCode(secret, baseTime);
  const nextCode = generateTotpCode(secret, baseTime + TOTP_PERIOD_SECONDS * 1000);
  const expiredCode = generateTotpCode(secret, baseTime - 3 * TOTP_PERIOD_SECONDS * 1000);

  // Reject malformed and out-of-window codes.
  assert.deepEqual(verifyTotpCode(secret, "abcdef", null, baseTime), { ok: false, reason: "invalid" });
  assert.deepEqual(verifyTotpCode(secret, "12345", null, baseTime), { ok: false, reason: "invalid" });
  assert.deepEqual(verifyTotpCode(secret, expiredCode, null, baseTime), { ok: false, reason: "invalid" });

  // Accept previous step, then reject replaying it or any earlier step.
  const first = verifyTotpCode(secret, `${prevCode.slice(0, 3)} ${prevCode.slice(3)}`, null, baseTime);
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error("Expected valid previous-step TOTP code");

  assert.deepEqual(verifyTotpCode(secret, prevCode, first.matchedStep, baseTime), {
    ok: false,
    reason: "replayed",
  });

  // Accept current step (monotonic progression).
  const second = verifyTotpCode(secret, currentCode, first.matchedStep, baseTime);
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error("Expected valid current-step TOTP code");
  assert.equal(second.matchedStep, first.matchedStep + 1);

  // Reject replaying currentCode both in the same 30s window AND in the next 30s window (where delta = -1).
  assert.deepEqual(verifyTotpCode(secret, currentCode, second.matchedStep, baseTime + 5_000), {
    ok: false,
    reason: "replayed",
  });
  assert.deepEqual(
    verifyTotpCode(secret, currentCode, second.matchedStep, baseTime + TOTP_PERIOD_SECONDS * 1000),
    { ok: false, reason: "replayed" },
  );

  // Next step succeeds.
  const third = verifyTotpCode(secret, nextCode, second.matchedStep, baseTime);
  assert.equal(third.ok, true);
});

test("recovery codes are unique, normalized, hashed with user context, and reject invalid formats", () => {
  const userA = randomUUID();
  const userB = randomUUID();
  const { codes, hashes } = generateRecoveryCodes(userA);

  assert.equal(codes.length, RECOVERY_CODE_COUNT);
  assert.equal(hashes.length, RECOVERY_CODE_COUNT);
  assert.equal(new Set(codes).size, RECOVERY_CODE_COUNT);
  assert.equal(new Set(hashes).size, RECOVERY_CODE_COUNT);

  for (let i = 0; i < codes.length; i++) {
    assert.match(codes[i], /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/);
    assert.match(hashes[i], /^[a-f0-9]{64}$/);
    assert.equal(hashes[i].includes(codes[i]), false);

    // Case-insensitive and separator-tolerant normalization produces the exact stored hash for userA only.
    const messy = `  ${codes[i].toLowerCase().replace("-", " ")} `;
    const normalized = normalizeRecoveryCode(messy);
    assert.ok(normalized);
    assert.equal(hashRecoveryCode(userA, normalized), hashes[i]);
    assert.notEqual(hashRecoveryCode(userB, normalized), hashes[i]);
  }

  // Ambiguous characters (0, O, 1, I) and wrong lengths are rejected.
  assert.equal(normalizeRecoveryCode("00000-11111"), null);
  assert.equal(normalizeRecoveryCode("OOOOO-IIIII"), null);
  assert.equal(normalizeRecoveryCode("ABCDE-FGHI"), null);
});

test("reauthentication window and verification rate limiter enforce thresholds", () => {
  const now = 1_795_900_000_000;
  assert.equal(isRecentlyReauthenticated(new Date(now - REAUTH_MAX_AGE_MS + 1_000), now), true);
  assert.equal(isRecentlyReauthenticated(new Date(now - REAUTH_MAX_AGE_MS - 1), now), false);

  const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });
  assert.equal(limiter("ip:user", now), true);
  assert.equal(limiter("ip:user", now + 100), true);
  assert.equal(limiter("ip:user", now + 200), true);
  assert.equal(limiter("ip:user", now + 300), false);
  assert.equal(limiter("ip:other-user", now + 300), true);
  assert.equal(limiter("ip:user", now + 60_001), true);
});
