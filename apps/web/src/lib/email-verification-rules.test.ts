import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  emailVerificationStatus,
  hashVerificationToken,
  isVerificationToken,
  readEmailVerificationSettings,
  verificationLink,
  verificationMessage,
} from "./email-verification-rules";

const now = new Date("2026-12-02T12:00:00Z");
const hours = (n: number) => new Date(now.getTime() + n * 3600_000);
const row = (email: string, createdAt: Date, expiresAt: Date, verifiedAt: Date | null = null) => ({ email, createdAt, expiresAt, verifiedAt });

test("tokens: only the generated shape is accepted, and the hash is stable", () => {
  const token = randomBytes(32).toString("base64url");
  assert.equal(token.length, 43);
  assert.ok(isVerificationToken(token));
  for (const bad of ["", "short", `${token}x`, token.replace(/.$/, "/"), "../../etc/passwd", null, 42]) {
    assert.equal(isVerificationToken(bad), false, String(bad));
  }
  assert.equal(hashVerificationToken(token), hashVerificationToken(token));
  assert.notEqual(hashVerificationToken(token), hashVerificationToken(randomBytes(32).toString("base64url")));
  assert.match(hashVerificationToken(token), /^[0-9a-f]{64}$/);
});

test("links need APP_URL and stay on it", () => {
  assert.equal(verificationLink("abc", undefined), null);
  assert.equal(verificationLink("abc", "not a url"), null);
  assert.equal(verificationLink("abc", "https://ats.example.com/"), "https://ats.example.com/verify-email/abc");
});

test("the message is neutral and carries the link once", () => {
  const { subject, text } = verificationMessage({ company: "Acme", link: "https://ats.example.com/verify-email/abc" });
  assert.match(subject, /Acme/);
  assert.equal(text.split("https://ats.example.com/verify-email/abc").length, 2);
  assert.doesNotMatch(`${subject} ${text}`, /fraud|fake|suspicious|integrity/i);
});

test("settings default to off, ignore junk, and the automatic link needs the feature on", () => {
  assert.deepEqual(readEmailVerificationSettings(null), { enabled: false, sendOnApply: false });
  assert.deepEqual(readEmailVerificationSettings({ enabled: "yes", sendOnApply: true }), { enabled: false, sendOnApply: false });
  assert.deepEqual(readEmailVerificationSettings([true]), { enabled: false, sendOnApply: false });
  assert.deepEqual(readEmailVerificationSettings({ sendOnApply: true }), { enabled: false, sendOnApply: false });
  assert.deepEqual(readEmailVerificationSettings({ enabled: true }), { enabled: true, sendOnApply: false });
  assert.deepEqual(readEmailVerificationSettings({ enabled: true, sendOnApply: true }), { enabled: true, sendOnApply: true });
});

test("status: never sent is unverified, a waiting link is pending, a confirmed one is verified", () => {
  assert.deepEqual(emailVerificationStatus([], "a@example.com", now), { status: "unverified" });
  assert.deepEqual(emailVerificationStatus([], null, now), { status: "unverified" });
  const pending = row("a@example.com", hours(-1), hours(100));
  assert.deepEqual(emailVerificationStatus([pending], "A@Example.com", now), { status: "pending", sentAt: pending.createdAt, expiresAt: pending.expiresAt });
  const verified = row("a@example.com", hours(-5), hours(100), hours(-4));
  assert.deepEqual(emailVerificationStatus([pending, verified], "a@example.com", now), { status: "verified", at: verified.verifiedAt });
});

test("status: an expired link is back to unverified, and a confirmed old address does not count", () => {
  assert.deepEqual(emailVerificationStatus([row("a@example.com", hours(-200), hours(-1))], "a@example.com", now), { status: "unverified" });
  // They confirmed a@ and then their record changed to b@: b@ is not confirmed.
  const old = row("a@example.com", hours(-5), hours(100), hours(-4));
  assert.deepEqual(emailVerificationStatus([old], "b@example.com", now), { status: "unverified" });
});
