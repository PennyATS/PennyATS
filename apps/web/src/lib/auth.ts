import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { forbidden, notFound, redirect } from "next/navigation";
import { cache } from "react";
import { and, eq, gt, lt } from "drizzle-orm";
import { applications, interviews, mfaChallenges, roles, sessions, users } from "@pennyats/db";
import { db } from "./db";
import { bindActor } from "./db-context";
import { canSeeCandidate, canSeeJob, loadJobPermissions } from "./hiring";
import { isUuid } from "./validation";
import { can, type Permission } from "./permissions";
import { getIntegrityAccess } from "./integrity-access-data";
import { effectivePermissions } from "./role-rules";
import { newSessionExpiry, sessionStatus, shouldTouchSession, type MfaEnrollment } from "./account-security";
import { getAccountSecurityPolicy, mfaEnrollmentForUser } from "./account-security-data";
import { getOrigins } from "./origins";

const COOKIE = "pennyats_session";
export const CHALLENGE_COOKIE = "pennyats_challenge";

/** `permissions` is resolved when the session is loaded, so checks with `can()` don't re-query. */
export type SessionUser = {
  id: string;
  email: string;
  name: string;
  timeZone: string | null;
  avatarColor: string;
  /** The role's key: a preset or a custom role (#99). Check access with `can()`, never by key. */
  role: string;
  /** The role's display name. */
  roleName: string;
  permissions: readonly Permission[];
  /** Extra permissions from hiring team roles, by job id (#96). Read per request, so changes apply at once. */
  jobPermissions: Readonly<Record<string, readonly Permission[]>>;
  /**
   * Set when the workspace requires two-factor sign-in (#234) of this person and they have not enrolled:
   * a reminder during the grace period, then `overdue` sends them to enrollment. Absent for API keys.
   */
  mfaEnrollment?: MfaEnrollment | null;
};

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Tokens are stored hashed, so a database leak can't be turned into logged-in sessions. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Hash of this request's session cookie; never expose the bearer token to a page. */
export async function currentSessionId(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  return token ? hashToken(token) : null;
}

// Mark the cookie Secure when the app is served over https. Self-hosters testing on
// plain http (e.g. `next start` on localhost) would otherwise be unable to sign in.
export const secureCookie = (getOrigins().staff ?? "").startsWith("https://");

export async function startSession(userId: string): Promise<void> {
  const token = newToken();
  const now = new Date();
  // The workspace's session lifetime (#234); 30 days until an admin changes it.
  const expiresAt = newSessionExpiry(now, await getAccountSecurityPolicy());
  await db().insert(sessions).values({ id: hashToken(token), userId, reauthenticatedAt: now, lastSeenAt: now, expiresAt });
  // Opportunistic cleanup instead of a cron job.
  await db().delete(sessions).where(lt(sessions.expiresAt, now));
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    path: "/",
    expires: expiresAt,
  });
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await db().delete(sessions).where(eq(sessions.id, hashToken(token)));
  jar.delete(COOKIE);
  const challengeToken = jar.get(CHALLENGE_COOKIE)?.value;
  if (challengeToken) await db().delete(mfaChallenges).where(eq(mfaChallenges.id, hashToken(challengeToken)));
  jar.delete(CHALLENGE_COOKIE);
}

/** Timestamp when this session last verified the user's primary credential. */
export async function currentSessionReauthenticatedAt(): Promise<Date | null> {
  const id = await currentSessionId();
  if (!id) return null;
  const [row] = await db()
    .select({ reauthenticatedAt: sessions.reauthenticatedAt })
    .from(sessions)
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())));
  return row?.reauthenticatedAt ?? null;
}

export async function markCurrentSessionReauthenticated(): Promise<boolean> {
  const id = await currentSessionId();
  if (!id) return false;
  const rows = await db()
    .update(sessions)
    .set({ reauthenticatedAt: new Date() })
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .returning({ id: sessions.id });
  return rows.length > 0;
}

/** Ends one session that ran out of time, and the person's pending MFA challenge, so neither outlives it. */
async function expireSession(sessionId: string, userId: string): Promise<void> {
  await db().delete(sessions).where(eq(sessions.id, sessionId));
  await db().delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
}

/** The signed-in user, or null. Cached per request. */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const now = new Date();
  const [[row], policy] = await Promise.all([db()
    .select({
      sessionCreatedAt: sessions.createdAt,
      sessionLastSeenAt: sessions.lastSeenAt,
      sessionExpiresAt: sessions.expiresAt,
      id: users.id,
      email: users.email,
      name: users.name,
      timeZone: users.timeZone,
      avatarColor: users.avatarColor,
      role: roles.key,
      roleName: roles.name,
      isSystem: roles.isSystem,
      rolePermissions: roles.permissions,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(sessions.id, hashToken(token)), gt(sessions.expiresAt, now), eq(users.active, true))), getAccountSecurityPolicy()]);
  if (!row) return null;
  // Session timeouts (#234) are checked here, on every request, so they hold for pages, server
  // actions, and route handlers alike. An expired session is removed along with any pending MFA challenge.
  const status = sessionStatus({ createdAt: row.sessionCreatedAt, lastSeenAt: row.sessionLastSeenAt, expiresAt: row.sessionExpiresAt }, policy, now);
  if (status !== "active") {
    await expireSession(hashToken(token), row.id);
    return null;
  }
  if (shouldTouchSession(row.sessionLastSeenAt, now)) {
    await db().update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, hashToken(token)));
  }
  const [access, jobPermissions] = await Promise.all([getIntegrityAccess(), loadJobPermissions(row.id)]);
  // Presets resolve from code, custom roles (#99) from their row, read on every request so edits
  // apply at once. A role that grants nothing (an unknown preset key) gets no access rather than a guess.
  const permissions = effectivePermissions({ key: row.role, isSystem: row.isSystem, permissions: row.rolePermissions }, access);
  if (!permissions.length) return null;
  const mfaEnrollment = await mfaEnrollmentForUser(policy, { id: row.id, role: row.role }, now);
  const user: SessionUser = { id: row.id, email: row.email, name: row.name, timeZone: row.timeZone, avatarColor: row.avatarColor, role: row.role, roleName: row.roleName, permissions, jobPermissions, mfaEnrollment };
  // Row-level security (#119): later queries in this request run as this user.
  bindActor(user);
  return user;
});

/**
 * Use at the top of every protected page and server action.
 * Signed out: redirect to /login. Missing the permission: 403 with the "You don't have access"
 * page (`app/forbidden.tsx`, #105), which says who to ask. Records someone can't see (a job or
 * candidate outside their scope) still answer 404, so their existence isn't revealed.
 */
export async function requireUser(permission?: Permission, options: { allowMfaEnrollment?: boolean } = {}): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // Two-factor enforcement (#234): once the grace period is over, everything except enrollment
  // itself sends the person to Account security. They are never locked out, only redirected.
  if (user.mfaEnrollment?.overdue && !options.allowMfaEnrollment) redirect(MFA_ENROLLMENT_PATH);
  if (permission && !can(user, permission)) forbidden();
  return user;
}

export const MFA_ENROLLMENT_PATH = "/settings/security?mfa=required";

/**
 * `getCurrentUser` for route handlers that serve a signed-in browser (downloads, exports): null for
 * someone who must enroll in two-factor sign-in and has not (#234), so those routes answer as signed out
 * rather than redirecting. API keys never pass through here.
 */
export async function getRouteUser(): Promise<SessionUser | null> {
  const user = await getCurrentUser();
  return user?.mfaEnrollment?.overdue ? null : user;
}

/**
 * The user must hold `permission` on this job, through their role or their team role on it
 * (#96), and be able to see the job. Use it in every action that changes a job.
 */
export async function requireJobAccess(permission: Permission, jobId: string): Promise<SessionUser> {
  const user = await requireUser();
  if (!isUuid(jobId) || !can(user, permission, { jobId }) || !(await canSeeJob(user, jobId))) notFound();
  return user;
}

/** `requireJobAccess` for actions that start from an application. */
export async function requireApplicationAccess(permission: Permission, applicationId: string): Promise<SessionUser> {
  if (!isUuid(applicationId)) notFound();
  const [app] = await db().select({ jobId: applications.jobId }).from(applications).where(eq(applications.id, applicationId));
  if (!app) notFound();
  return requireJobAccess(permission, app.jobId);
}

/** `requireJobAccess` for actions that start from an interview. */
export async function requireInterviewAccess(permission: Permission, interviewId: string): Promise<SessionUser> {
  if (!isUuid(interviewId)) notFound();
  const [row] = await db()
    .select({ jobId: applications.jobId })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .where(eq(interviews.id, interviewId));
  if (!row) notFound();
  return requireJobAccess(permission, row.jobId);
}

/** The user must hold `permission` and be able to see the candidate through one of their jobs. */
export async function requireCandidateAccess(permission: Permission, candidateId: string): Promise<SessionUser> {
  const user = await requireUser(permission);
  if (!isUuid(candidateId) || !(await canSeeCandidate(user, candidateId))) notFound();
  return user;
}
