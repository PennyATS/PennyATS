import { cache } from "react";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { roles, settings, userMfa, users } from "@pennyats/db";
import { ACCOUNT_SECURITY_KEY, mfaEnrollmentFor, mfaRequiredFor, parseAccountSecurityForm, readAccountSecurityPolicy, type AccountSecurityPolicy, type MfaEnrollment } from "./account-security";
import { db } from "./db";
import { asSystem } from "./db-context";
import { isDemoMode } from "./demo";
import { hasVerifiedMfa } from "./mfa-service";
import { can, type Actor } from "./permissions";
import { saveAuditedSetting } from "./privacy";
import { listRoles } from "./roles";

/**
 * Operator escape hatch for MFA enforcement (#234): with `PENNYATS_MFA_ENFORCEMENT=off` in the
 * server environment, nobody is prompted or redirected, whatever the saved policy says. For the
 * case where enrollment cannot work (a lost encryption key) and the admin cannot reach the page.
 * The public demo never enforces MFA because visitors share its accounts.
 */
export function mfaEnforcementSuspended(env: Record<string, string | undefined> = process.env): boolean {
  return env.PENNYATS_MFA_ENFORCEMENT === "off" || isDemoMode(env);
}

/** The policy as saved, for the settings page. Defaults apply until an admin saves one. */
export async function getStoredAccountSecurityPolicy(): Promise<AccountSecurityPolicy> {
  const [row] = await db().select({ value: settings.value }).from(settings).where(eq(settings.key, ACCOUNT_SECURITY_KEY));
  return readAccountSecurityPolicy(row?.value);
}

/** The policy in force: the saved one, with MFA enforcement off when it is suspended. Cached per request. */
export const getAccountSecurityPolicy = cache(async (): Promise<AccountSecurityPolicy> => {
  const stored = await getStoredAccountSecurityPolicy();
  return mfaEnforcementSuspended() ? { ...stored, mfaMode: "off" } : stored;
});

/** Whether this person must still enroll in MFA, and by when. Null when it is not required of them or they have. */
export async function mfaEnrollmentForUser(policy: AccountSecurityPolicy, user: { id: string; role: string }, now: Date = new Date()): Promise<MfaEnrollment | null> {
  // Skip the lookup for the common case of no requirement.
  if (!mfaRequiredFor(policy, user.role)) return null;
  return mfaEnrollmentFor(policy, user.role, await hasVerifiedMfa(user.id), now);
}

type Result = { ok: true } | { ok: false; error: string };

/**
 * Needs `settings.manage`. Audited with before and after; the policy holds no secrets. An admin who
 * is covered by a new or changed requirement must have enrolled first, so enforcement is never
 * switched on by someone who has not seen what it asks of people.
 */
export async function saveAccountSecurityPolicy(
  user: Actor & { id: string; role: string },
  get: (name: string) => string | null,
  now: Date = new Date(),
): Promise<Result> {
  if (!can(user, "settings.manage")) return { ok: false, error: "You do not have access to change security settings." };
  const [previous, allRoles] = await Promise.all([getStoredAccountSecurityPolicy(), listRoles()]);
  const parsed = parseAccountSecurityForm(get, allRoles.map((r) => r.key), previous, now);
  if (!parsed.ok) return parsed;
  const { policy } = parsed;
  if (policy.mfaMode !== "off" && policy.mfaEnforcedAt !== previous.mfaEnforcedAt && mfaRequiredFor(policy, user.role) && !(await hasVerifiedMfa(user.id))) {
    return { ok: false, error: "Set up two-factor sign-in on your own account first (Account security), so you have seen what you are asking people to do." };
  }
  await saveAuditedSetting(ACCOUNT_SECURITY_KEY, policy, user.id);
  return { ok: true };
}

export type MfaCoverageRow = { id: string; name: string; email: string; roleKey: string; roleName: string; enrolled: boolean };

/**
 * Active people the requirement covers, and whether each has enrolled. Needs `settings.manage`.
 * Reads `user_mfa`, which row-level security limits to the owner, so it runs as the system after that check.
 */
export async function loadMfaCoverage(actor: Actor, policy: AccountSecurityPolicy): Promise<MfaCoverageRow[]> {
  if (!can(actor, "settings.manage") || policy.mfaMode === "off") return [];
  const rows = await asSystem(() =>
    db()
      .select({ id: users.id, name: users.name, email: users.email, roleKey: roles.key, roleName: roles.name, verifiedAt: userMfa.verifiedAt })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .leftJoin(userMfa, and(eq(userMfa.userId, users.id), isNotNull(userMfa.verifiedAt)))
      .where(eq(users.active, true))
      .orderBy(asc(users.name)),
  );
  return rows
    .filter((r) => mfaRequiredFor(policy, r.roleKey))
    .map((r) => ({ id: r.id, name: r.name, email: r.email, roleKey: r.roleKey, roleName: r.roleName, enrolled: r.verifiedAt !== null }));
}
