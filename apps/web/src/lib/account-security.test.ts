import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absoluteExpiry,
  DEFAULT_POLICY,
  daysUntil,
  idleExpiry,
  isWeakPassword,
  mfaEnforcementSuspended,
  mfaEnrollmentFor,
  mfaRequiredFor,
  newSessionExpiry,
  parseAccountSecurityForm,
  passwordProblem,
  readAccountSecurityPolicy,
  sessionStatus,
  shouldTouchSession,
  type AccountSecurityPolicy,
} from "./account-security";
import { passwordContext, readPassword } from "./password";

const NOW = new Date("2026-12-03T12:00:00Z");
const minutes = (n: number) => n * 60 * 1000;
const hours = (n: number) => n * 60 * minutes(1);
const days = (n: number) => hours(24 * n);
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

function policy(overrides: Partial<AccountSecurityPolicy> = {}): AccountSecurityPolicy {
  return { ...DEFAULT_POLICY, ...overrides };
}

// --- reading stored settings -----------------------------------------------------------------

test("a missing or malformed setting reads as the defaults, which match the old behaviour", () => {
  for (const stored of [undefined, null, "x", 3, [], {}]) assert.deepEqual(readAccountSecurityPolicy(stored), DEFAULT_POLICY);
  assert.equal(DEFAULT_POLICY.sessionAbsoluteHours, 24 * 30);
  assert.equal(DEFAULT_POLICY.sessionIdleMinutes, null);
  assert.equal(DEFAULT_POLICY.mfaMode, "off");
  assert.equal(DEFAULT_POLICY.passwordMinLength, 10);
});

test("stored values are clamped to their limits and bad types fall back", () => {
  const read = readAccountSecurityPolicy({
    passwordMinLength: 3,
    sessionAbsoluteHours: 100000,
    sessionIdleMinutes: 1,
    mfaMode: "everyone",
    mfaRoleKeys: ["admin", 4, "", "admin"],
    mfaGraceDays: -5,
    mfaEnforcedAt: "not a date",
    blockCommonPasswords: "yes",
  });
  assert.equal(read.passwordMinLength, 8);
  assert.equal(read.sessionAbsoluteHours, 24 * 90);
  assert.equal(read.sessionIdleMinutes, 5);
  assert.equal(read.mfaMode, "off");
  assert.deepEqual(read.mfaRoleKeys, ["admin"]);
  assert.equal(read.mfaGraceDays, 0);
  assert.equal(read.mfaEnforcedAt, null);
  assert.equal(read.blockCommonPasswords, true);
});

// --- passwords -------------------------------------------------------------------------------

test("the minimum length is enforced and explained in plain words", () => {
  const p = policy({ passwordMinLength: 12 });
  assert.match(passwordProblem("eleven-char", p) ?? "", /at least 12 characters/);
  assert.equal(passwordProblem("twelve-chars", p), null);
  assert.equal(passwordProblem("a".repeat(201), p), "Password is too long.");
});

test("common passwords and their usual mutations are refused", () => {
  for (const weak of ["password", "Password123!", "P@ssw0rd", "qwertyuiop", "Welcome2024", "iloveyou1", "Letmein123!!", "12345678", "1234567890", "abcdefghij", "aaaaaaaaaa", "abcabcabcabc", "zxcvbnm123"]) {
    assert.equal(isWeakPassword(weak), true, `${weak} should be weak`);
  }
});

test("passphrases and unusual passwords are allowed, with no composition rules", () => {
  for (const fine of ["correct horse battery staple", "long-enough", "blue-lantern-cactus", "pennyats-demo", "purple elephants dance", "x7Qm2vLp9tRw"]) {
    assert.equal(isWeakPassword(fine), false, `${fine} should be allowed`);
    assert.equal(passwordProblem(fine, policy()), null, `${fine} should pass the policy`);
  }
});

test("the common-password check can be turned off, and only the length then applies", () => {
  const p = policy({ blockCommonPasswords: false });
  assert.equal(passwordProblem("password123", p), null);
  assert.match(passwordProblem("password123", policy()) ?? "", /too easy to guess/);
});

test("a bare name or email name is refused when the person's details are known", () => {
  const context = passwordContext("Ada Lovelace", "ada.lovelace@example.com");
  assert.equal(isWeakPassword("adalovelace", context), true);
  assert.equal(isWeakPassword("AdaLovelace2026", context), true);
  assert.equal(isWeakPassword("ada.lovelace", context), true);
  assert.equal(isWeakPassword("analytical engine notes", context), false);
  assert.equal(isWeakPassword("adalovelace", []), false);
});

test("readPassword applies the policy to every flow that uses it", () => {
  const form = (password: string, confirm = password) => {
    const f = new FormData();
    f.set("password", password);
    f.set("confirm", confirm);
    return f;
  };
  assert.deepEqual(readPassword(form("blue-lantern-cactus"), policy()), { password: "blue-lantern-cactus" });
  assert.ok("error" in readPassword(form("Password123!"), policy()));
  assert.ok("error" in readPassword(form("blue-lantern-cactus", "other"), policy()));
  assert.ok("error" in readPassword(form("blue-lantern"), policy({ passwordMinLength: 16 })));
  assert.ok("error" in readPassword(new FormData(), policy()));
});

// --- session timeouts ------------------------------------------------------------------------

const session = (createdAgo: number, seenAgo: number, expiresIn: number) => ({
  createdAt: ago(createdAgo),
  lastSeenAt: ago(seenAgo),
  expiresAt: ahead(expiresIn),
});

test("a new session ends after the absolute lifetime", () => {
  assert.equal(newSessionExpiry(NOW, policy({ sessionAbsoluteHours: 8 })).getTime(), NOW.getTime() + hours(8));
  assert.equal(newSessionExpiry(NOW, DEFAULT_POLICY).getTime(), NOW.getTime() + hours(24 * 30));
});

test("a session is active until its absolute lifetime or idle time runs out", () => {
  const p = policy({ sessionAbsoluteHours: 8, sessionIdleMinutes: 30 });
  assert.equal(sessionStatus(session(hours(1), minutes(5), hours(7)), p, NOW), "active");
  assert.equal(sessionStatus(session(hours(1), minutes(31), hours(7)), p, NOW), "idle");
  assert.equal(sessionStatus(session(hours(9), minutes(1), hours(7)), p, NOW), "absolute");
  assert.equal(sessionStatus(session(hours(1), minutes(1), -1), p, NOW), "expired");
});

test("boundaries: a session ends exactly at its limit", () => {
  const p = policy({ sessionAbsoluteHours: 8, sessionIdleMinutes: 30 });
  assert.equal(sessionStatus(session(hours(8), minutes(1), hours(1)), p, NOW), "absolute");
  assert.equal(sessionStatus(session(hours(8) - 1, minutes(1), hours(1)), p, NOW), "active");
  assert.equal(sessionStatus(session(hours(1), minutes(30), hours(1)), p, NOW), "idle");
  assert.equal(sessionStatus(session(hours(1), minutes(30) - 1, hours(1)), p, NOW), "active");
});

test("with no idle timeout, only the lifetime matters", () => {
  const p = policy({ sessionAbsoluteHours: 24, sessionIdleMinutes: null });
  assert.equal(sessionStatus(session(hours(2), hours(2), hours(22)), p, NOW), "active");
  assert.equal(idleExpiry({ lastSeenAt: NOW }, p), null);
});

test("shortening the lifetime applies to sessions that are already open", () => {
  const open = session(hours(10), minutes(1), hours(710));
  assert.equal(sessionStatus(open, policy({ sessionAbsoluteHours: 720 }), NOW), "active");
  assert.equal(sessionStatus(open, policy({ sessionAbsoluteHours: 8 }), NOW), "absolute");
});

test("lengthening the lifetime never extends a session past its stored expiry", () => {
  const stored = session(hours(1), minutes(1), hours(7));
  assert.equal(absoluteExpiry(stored, policy({ sessionAbsoluteHours: 24 * 30 })).getTime(), stored.expiresAt.getTime());
});

test("last-seen is refreshed at most once a minute", () => {
  assert.equal(shouldTouchSession(ago(59_000), NOW), false);
  assert.equal(shouldTouchSession(ago(60_000), NOW), true);
});

// --- two-factor requirement ------------------------------------------------------------------

test("who must use two-factor sign-in follows the mode", () => {
  assert.equal(mfaRequiredFor(policy({ mfaMode: "off" }), "admin"), false);
  assert.equal(mfaRequiredFor(policy({ mfaMode: "all" }), "interviewer"), true);
  const roles = policy({ mfaMode: "roles", mfaRoleKeys: ["admin", "custom_finance"] });
  assert.equal(mfaRequiredFor(roles, "admin"), true);
  assert.equal(mfaRequiredFor(roles, "custom_finance"), true);
  assert.equal(mfaRequiredFor(roles, "recruiter"), false);
});

test("the grace period counts from when the requirement started", () => {
  const p = policy({ mfaMode: "all", mfaGraceDays: 7, mfaEnforcedAt: ago(days(3)).toISOString() });
  const within = mfaEnrollmentFor(p, "recruiter", false, NOW);
  assert.ok(within && !within.overdue);
  const after = mfaEnrollmentFor(p, "recruiter", false, ahead(days(5)));
  assert.ok(after?.overdue);
  assert.equal(mfaEnrollmentFor(p, "recruiter", true, ahead(days(30))), null);
});

test("a zero-day grace period is enforced at once, and enrolled or exempt people are never prompted", () => {
  const now0 = policy({ mfaMode: "all", mfaGraceDays: 0, mfaEnforcedAt: NOW.toISOString() });
  assert.equal(mfaEnrollmentFor(now0, "recruiter", false, NOW)?.overdue, true);
  assert.equal(mfaEnrollmentFor(now0, "recruiter", true, NOW), null);
  assert.equal(mfaEnrollmentFor(policy({ mfaMode: "roles", mfaRoleKeys: ["admin"], mfaEnforcedAt: ago(hours(1)).toISOString(), mfaGraceDays: 0 }), "recruiter", false, NOW), null);
  assert.equal(mfaEnrollmentFor(policy(), "admin", false, NOW), null);
});

test("a required policy that never recorded a start does not lock anyone out", () => {
  const unstarted = policy({ mfaMode: "all", mfaGraceDays: 0, mfaEnforcedAt: null });
  assert.deepEqual(mfaEnrollmentFor(unstarted, "admin", false, NOW), { overdue: false, deadline: null });
});

test("days left are rounded up and never negative", () => {
  assert.equal(daysUntil(ahead(hours(1)), NOW), 1);
  assert.equal(daysUntil(ahead(hours(49)), NOW), 3);
  assert.equal(daysUntil(ago(hours(5)), NOW), 0);
});

test("the operator switch and demo mode suspend enforcement; nothing else does", () => {
  assert.equal(mfaEnforcementSuspended({}), false);
  assert.equal(mfaEnforcementSuspended({ PENNYATS_MFA_ENFORCEMENT: "off" }), true);
  assert.equal(mfaEnforcementSuspended({ PENNYATS_MFA_ENFORCEMENT: "on" }), false);
  assert.equal(mfaEnforcementSuspended({ DEMO_MODE: "true" }), true);
});

// --- settings form ---------------------------------------------------------------------------

function form(values: Record<string, string>) {
  return (name: string) => values[name] ?? null;
}

const BASE = { passwordMinLength: "12", blockCommonPasswords: "on", sessionAbsoluteHours: "168", sessionIdleMinutes: "", mfaMode: "off", mfaGraceDays: "14" };
const ROLES = ["admin", "recruiter", "interviewer"];

test("the form saves a valid policy", () => {
  const result = parseAccountSecurityForm(form({ ...BASE, sessionIdleMinutes: "45" }), ROLES, DEFAULT_POLICY, NOW);
  assert.ok(result.ok);
  assert.equal(result.policy.passwordMinLength, 12);
  assert.equal(result.policy.sessionAbsoluteHours, 168);
  assert.equal(result.policy.sessionIdleMinutes, 45);
  assert.equal(result.policy.mfaMode, "off");
  assert.equal(result.policy.mfaEnforcedAt, null);
});

test("the form rejects out-of-range numbers with a plain message", () => {
  for (const bad of [
    { passwordMinLength: "7" },
    { passwordMinLength: "65" },
    { passwordMinLength: "ten" },
    { sessionAbsoluteHours: "0" },
    { sessionAbsoluteHours: "2161" },
    { sessionIdleMinutes: "2" },
    { sessionIdleMinutes: "1.5" },
    { mfaGraceDays: "91" },
    { mfaMode: "sometimes" },
  ]) {
    const result = parseAccountSecurityForm(form({ ...BASE, ...bad }), ROLES, DEFAULT_POLICY, NOW);
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
});

test("requiring MFA for chosen roles needs at least one real role", () => {
  const none = parseAccountSecurityForm(form({ ...BASE, mfaMode: "roles" }), ROLES, DEFAULT_POLICY, NOW);
  assert.equal(none.ok, false);
  const unknown = parseAccountSecurityForm(form({ ...BASE, mfaMode: "roles", "mfaRole:deleted_role": "on" }), ROLES, DEFAULT_POLICY, NOW);
  assert.equal(unknown.ok, false);
  const ok = parseAccountSecurityForm(form({ ...BASE, mfaMode: "roles", "mfaRole:admin": "on", "mfaRole:recruiter": "on" }), ROLES, DEFAULT_POLICY, NOW);
  assert.ok(ok.ok);
  assert.deepEqual(ok.policy.mfaRoleKeys, ["admin", "recruiter"]);
});

test("the grace period starts when the requirement changes, not when unrelated settings are saved", () => {
  const first = parseAccountSecurityForm(form({ ...BASE, mfaMode: "all" }), ROLES, DEFAULT_POLICY, NOW);
  assert.ok(first.ok);
  assert.equal(first.policy.mfaEnforcedAt, NOW.toISOString());

  const later = new Date(NOW.getTime() + hours(48));
  const unrelated = parseAccountSecurityForm(form({ ...BASE, mfaMode: "all", passwordMinLength: "14" }), ROLES, first.policy, later);
  assert.ok(unrelated.ok);
  assert.equal(unrelated.policy.mfaEnforcedAt, NOW.toISOString());

  const longer = parseAccountSecurityForm(form({ ...BASE, mfaMode: "all", mfaGraceDays: "30" }), ROLES, first.policy, later);
  assert.ok(longer.ok);
  assert.equal(longer.policy.mfaEnforcedAt, later.toISOString());

  const off = parseAccountSecurityForm(form({ ...BASE, mfaMode: "off" }), ROLES, first.policy, later);
  assert.ok(off.ok);
  assert.equal(off.policy.mfaEnforcedAt, null);
});
