import { MIN_PASSWORD_LENGTH } from "@pennyats/db";
import { COMMON_PASSWORDS, SEQUENCES } from "./common-passwords";
import { isDemoMode } from "./demo";

/*
 * Workspace account-security policy (#234): the password rules, session lifetimes, and who must
 * use two-factor sign-in. Pure (no database, no Next.js), so the rules are unit tested and the
 * server code in `account-security-data.ts` and `auth.ts` only loads and applies them.
 *
 * Stored in the `settings` table under `ACCOUNT_SECURITY_KEY`. Nothing here is a secret, so the
 * audit log can hold before and after values. Defaults match how PennyATS behaved before this
 * existed (30-day sessions, no idle timeout, no required MFA), apart from the common-password
 * check, which only affects passwords set from now on.
 */

export const ACCOUNT_SECURITY_KEY = "account_security";

export const LIMITS = {
  passwordMinLength: { min: 8, max: 64, default: MIN_PASSWORD_LENGTH },
  /** One hour to 90 days. */
  sessionAbsoluteHours: { min: 1, max: 24 * 90, default: 24 * 30 },
  /** Five minutes to 30 days. Null means no idle timeout. */
  sessionIdleMinutes: { min: 5, max: 60 * 24 * 30 },
  mfaGraceDays: { min: 0, max: 90, default: 14 },
} as const;

export const MAX_PASSWORD_LENGTH = 200;

export type MfaMode = "off" | "all" | "roles";

export type AccountSecurityPolicy = {
  passwordMinLength: number;
  blockCommonPasswords: boolean;
  /** A session ends this long after sign-in, whatever the person is doing. */
  sessionAbsoluteHours: number;
  /** A session ends after this long without a request. Null: no idle timeout. */
  sessionIdleMinutes: number | null;
  mfaMode: MfaMode;
  /** Role keys (presets and custom roles) that must use MFA when `mfaMode` is "roles". */
  mfaRoleKeys: string[];
  /** Days between the requirement starting and people without MFA being sent to enrollment. */
  mfaGraceDays: number;
  /** When the requirement last changed, as an ISO time. The grace period counts from here. */
  mfaEnforcedAt: string | null;
};

export const DEFAULT_POLICY: AccountSecurityPolicy = {
  passwordMinLength: LIMITS.passwordMinLength.default,
  blockCommonPasswords: true,
  sessionAbsoluteHours: LIMITS.sessionAbsoluteHours.default,
  sessionIdleMinutes: null,
  mfaMode: "off",
  mfaRoleKeys: [],
  mfaGraceDays: LIMITS.mfaGraceDays.default,
  mfaEnforcedAt: null,
};

function int(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Reads a stored value defensively: anything missing or out of range falls back to the default. */
export function readAccountSecurityPolicy(value: unknown): AccountSecurityPolicy {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const d = DEFAULT_POLICY;
  const mode = v.mfaMode === "all" || v.mfaMode === "roles" ? v.mfaMode : "off";
  const enforced = typeof v.mfaEnforcedAt === "string" && !Number.isNaN(Date.parse(v.mfaEnforcedAt)) ? v.mfaEnforcedAt : null;
  const idle = v.sessionIdleMinutes === null || v.sessionIdleMinutes === undefined
    ? null
    : int(v.sessionIdleMinutes, LIMITS.sessionIdleMinutes.min, LIMITS.sessionIdleMinutes.max, 0) || null;
  return {
    passwordMinLength: int(v.passwordMinLength, LIMITS.passwordMinLength.min, LIMITS.passwordMinLength.max, d.passwordMinLength),
    blockCommonPasswords: typeof v.blockCommonPasswords === "boolean" ? v.blockCommonPasswords : d.blockCommonPasswords,
    sessionAbsoluteHours: int(v.sessionAbsoluteHours, LIMITS.sessionAbsoluteHours.min, LIMITS.sessionAbsoluteHours.max, d.sessionAbsoluteHours),
    sessionIdleMinutes: idle,
    mfaMode: mode,
    mfaRoleKeys: Array.isArray(v.mfaRoleKeys) ? [...new Set(v.mfaRoleKeys.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 100))] : [],
    mfaGraceDays: int(v.mfaGraceDays, LIMITS.mfaGraceDays.min, LIMITS.mfaGraceDays.max, d.mfaGraceDays),
    mfaEnforcedAt: enforced,
  };
}

// ---------------------------------------------------------------------------------------------
// Passwords

const DE_LEET: Record<string, string> = { "@": "a", "0": "o", $: "s", "3": "e", "!": "i", "5": "s", "4": "a" };

function deleet(value: string): string {
  return value.replace(/[@0$3!54]/g, (c) => DE_LEET[c] ?? c);
}

/** Whether the password is only a stretch of a keyboard row, the alphabet, or the digits. */
function isSequence(n: string): boolean {
  if (n.length < 8) return false;
  const reversed = [...n].reverse().join("");
  return SEQUENCES.some((seq) => seq.includes(n) || seq.includes(reversed));
}

/**
 * True for passwords a person or a script would try first: the common list and its usual
 * mutations ("Password123!", "p@ssw0rd"), runs and repeats ("12345678", "abcabcabc"), and a bare
 * name or email name when `context` is given. Only guessability is checked, never composition,
 * because forcing symbols and digits pushes people toward weaker, predictable passwords.
 */
export function isWeakPassword(password: string, context: readonly string[] = []): boolean {
  const n = password.normalize("NFKC").toLowerCase();
  const stripped = n.replace(/[\d!@#$%^&*()_+=.,?\-\s]+$/, "");
  const forms = new Set([n, stripped, deleet(n), deleet(stripped)]);
  for (const form of forms) if (COMMON_PASSWORDS.has(form)) return true;
  if (new Set(n).size < 4) return true;
  if (/^(.{1,4})\1+$/.test(n)) return true;
  if (isSequence(n.replace(/[\s-]/g, ""))) return true;
  const words = context.map((c) => c.normalize("NFKC").toLowerCase().trim()).filter((c) => c.length >= 3);
  return words.some((w) => stripped === w || n === w);
}

/** The reason a password is not allowed, in plain words, or null when it is fine. */
export function passwordProblem(
  password: string,
  policy: Pick<AccountSecurityPolicy, "passwordMinLength" | "blockCommonPasswords">,
  context: readonly string[] = [],
): string | null {
  if (password.length < policy.passwordMinLength) {
    return `Use at least ${policy.passwordMinLength} characters. A few unrelated words in a row is an easy way to get there.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return "Password is too long.";
  if (policy.blockCommonPasswords && isWeakPassword(password, context)) {
    return "That password is too easy to guess. Try a longer phrase of unrelated words instead.";
  }
  return null;
}

/** One line for forms, so the rule is visible before the person types. */
export function passwordHint(policy: Pick<AccountSecurityPolicy, "passwordMinLength">): string {
  return `${policy.passwordMinLength}+ characters`;
}

// ---------------------------------------------------------------------------------------------
// Sessions

export type SessionTimes = { createdAt: Date; lastSeenAt: Date; expiresAt: Date };
export type SessionStatus = "active" | "expired" | "absolute" | "idle";

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/** When a session started now will end at the latest. */
export function newSessionExpiry(now: Date, policy: Pick<AccountSecurityPolicy, "sessionAbsoluteHours">): Date {
  return new Date(now.getTime() + policy.sessionAbsoluteHours * HOUR);
}

/** The absolute end of a session under today's policy: the sooner of its stored expiry and the policy lifetime. */
export function absoluteExpiry(session: Pick<SessionTimes, "createdAt" | "expiresAt">, policy: Pick<AccountSecurityPolicy, "sessionAbsoluteHours">): Date {
  const policyEnd = session.createdAt.getTime() + policy.sessionAbsoluteHours * HOUR;
  return new Date(Math.min(session.expiresAt.getTime(), policyEnd));
}

/** The idle end of a session, or null without an idle timeout. */
export function idleExpiry(session: Pick<SessionTimes, "lastSeenAt">, policy: Pick<AccountSecurityPolicy, "sessionIdleMinutes">): Date | null {
  return policy.sessionIdleMinutes === null ? null : new Date(session.lastSeenAt.getTime() + policy.sessionIdleMinutes * MINUTE);
}

/**
 * Whether a session may still be used. Evaluated on every request against the policy as it is
 * now, so shortening a timeout ends sessions that were already open.
 */
export function sessionStatus(session: SessionTimes, policy: Pick<AccountSecurityPolicy, "sessionAbsoluteHours" | "sessionIdleMinutes">, now: Date): SessionStatus {
  if (session.expiresAt.getTime() <= now.getTime()) return "expired";
  if (absoluteExpiry(session, policy).getTime() <= now.getTime()) return "absolute";
  const idle = idleExpiry(session, policy);
  if (idle && idle.getTime() <= now.getTime()) return "idle";
  return "active";
}

/** `last_seen_at` is written at most this often, so reading a page is not a write every time. */
export const LAST_SEEN_REFRESH_MS = 60 * 1000;

export function shouldTouchSession(lastSeenAt: Date, now: Date): boolean {
  return now.getTime() - lastSeenAt.getTime() >= LAST_SEEN_REFRESH_MS;
}

// ---------------------------------------------------------------------------------------------
// Two-factor requirement

/**
 * Operator escape hatch for MFA enforcement (#234): with `PENNYATS_MFA_ENFORCEMENT=off` in the
 * server environment, nobody is prompted or redirected, whatever the saved policy says. For the
 * case where enrollment cannot work (a lost encryption key) and the admin cannot reach the page.
 * The public demo never enforces MFA because visitors share its accounts.
 */
export function mfaEnforcementSuspended(env: Record<string, string | undefined> = process.env): boolean {
  return env.PENNYATS_MFA_ENFORCEMENT === "off" || isDemoMode(env);
}

/** Whether a role must use MFA under the policy. */
export function mfaRequiredFor(policy: Pick<AccountSecurityPolicy, "mfaMode" | "mfaRoleKeys">, roleKey: string): boolean {
  if (policy.mfaMode === "all") return true;
  return policy.mfaMode === "roles" && policy.mfaRoleKeys.includes(roleKey);
}

/** When people without MFA are sent to enrollment, or null if the grace period has not started. */
export function mfaDeadline(policy: Pick<AccountSecurityPolicy, "mfaEnforcedAt" | "mfaGraceDays">): Date | null {
  if (!policy.mfaEnforcedAt) return null;
  return new Date(Date.parse(policy.mfaEnforcedAt) + policy.mfaGraceDays * 24 * HOUR);
}

export type MfaEnrollment = {
  /** True once the grace period is over: the person is sent to enrollment before anything else. */
  overdue: boolean;
  /** The end of the grace period, as an ISO time, or null when it has not started. */
  deadline: string | null;
};

/**
 * What a person who must use MFA and has not enrolled should see: a reminder during the grace
 * period, then a redirect to enrollment. Null when MFA is not required of them or they are enrolled.
 */
export function mfaEnrollmentFor(
  policy: Pick<AccountSecurityPolicy, "mfaMode" | "mfaRoleKeys" | "mfaEnforcedAt" | "mfaGraceDays">,
  roleKey: string,
  enrolled: boolean,
  now: Date,
): MfaEnrollment | null {
  if (enrolled || !mfaRequiredFor(policy, roleKey)) return null;
  const deadline = mfaDeadline(policy);
  return { overdue: deadline !== null && deadline.getTime() <= now.getTime(), deadline: deadline?.toISOString() ?? null };
}

/** Whole days left in a grace period, rounded up, never below zero. */
export function daysUntil(deadline: Date, now: Date): number {
  return Math.max(0, Math.ceil((deadline.getTime() - now.getTime()) / (24 * HOUR)));
}

// ---------------------------------------------------------------------------------------------
// Settings form

export type PolicyFormResult = { ok: true; policy: AccountSecurityPolicy } | { ok: false; error: string };

function wholeNumber(raw: string | null, label: string, min: number, max: number): number | string {
  const text = (raw ?? "").trim();
  const n = Number(text);
  if (!text || !Number.isInteger(n) || n < min || n > max) return `${label} must be a whole number from ${min} to ${max}.`;
  return n;
}

/**
 * Turns the settings form into a policy. `validRoleKeys` are the roles that exist, so a stale form
 * cannot save a role that was deleted. `enforcedAt` restarts the grace period only when the
 * requirement changed, so saving unrelated settings does not give everyone more time.
 */
export function parseAccountSecurityForm(
  get: (name: string) => string | null,
  validRoleKeys: readonly string[],
  previous: AccountSecurityPolicy,
  now: Date,
): PolicyFormResult {
  const minLength = wholeNumber(get("passwordMinLength"), "Minimum password length", LIMITS.passwordMinLength.min, LIMITS.passwordMinLength.max);
  if (typeof minLength === "string") return { ok: false, error: minLength };

  const absoluteHours = wholeNumber(get("sessionAbsoluteHours"), "Session lifetime in hours", LIMITS.sessionAbsoluteHours.min, LIMITS.sessionAbsoluteHours.max);
  if (typeof absoluteHours === "string") return { ok: false, error: absoluteHours };

  let idle: number | null = null;
  if ((get("sessionIdleMinutes") ?? "").trim()) {
    const parsed = wholeNumber(get("sessionIdleMinutes"), "Idle timeout in minutes", LIMITS.sessionIdleMinutes.min, LIMITS.sessionIdleMinutes.max);
    if (typeof parsed === "string") return { ok: false, error: parsed };
    idle = parsed;
  }

  const rawMode = get("mfaMode");
  if (rawMode !== "off" && rawMode !== "all" && rawMode !== "roles") return { ok: false, error: "Choose who must use two-factor sign-in." };
  const roleKeys = rawMode === "roles" ? validRoleKeys.filter((key) => get(`mfaRole:${key}`) === "on") : [];
  if (rawMode === "roles" && roleKeys.length === 0) return { ok: false, error: "Choose at least one role, or require two-factor sign-in for everyone." };

  const grace = wholeNumber(get("mfaGraceDays"), "Grace period in days", LIMITS.mfaGraceDays.min, LIMITS.mfaGraceDays.max);
  if (typeof grace === "string") return { ok: false, error: grace };

  const changed =
    rawMode !== previous.mfaMode ||
    grace !== previous.mfaGraceDays ||
    roleKeys.slice().sort().join("\n") !== previous.mfaRoleKeys.slice().sort().join("\n");
  const enforcedAt = rawMode === "off" ? null : changed || !previous.mfaEnforcedAt ? now.toISOString() : previous.mfaEnforcedAt;

  return {
    ok: true,
    policy: {
      passwordMinLength: minLength,
      blockCommonPasswords: get("blockCommonPasswords") === "on",
      sessionAbsoluteHours: absoluteHours,
      sessionIdleMinutes: idle,
      mfaMode: rawMode,
      mfaRoleKeys: roleKeys,
      mfaGraceDays: grace,
      mfaEnforcedAt: enforcedAt,
    },
  };
}
