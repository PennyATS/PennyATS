import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, count, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { auditLog, mfaChallenges, roles, userMfa, userRecoveryCodes, users, type Db } from "@pennyats/db";
import { endSession, hashToken, CHALLENGE_COOKIE, newToken, secureCookie, startSession } from "./auth";
import { getAccountSecurityPolicy, mfaEnrollmentForUser } from "./account-security-data";
import { db } from "./db";
import {
  cleanTotpInput,
  hashRecoveryCode,
  MAX_MFA_CHALLENGE_ATTEMPTS,
  MFA_CHALLENGE_TTL_MS,
  mfaSecretNeedsRekey,
  normalizeRecoveryCode,
  openMfaSecret,
  rekeyMfaSecret,
  verifyTotpCode,
} from "./mfa";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function hasVerifiedMfa(userId: string): Promise<boolean> {
  const [row] = await db()
    .select({ userId: userMfa.userId })
    .from(userMfa)
    .where(and(eq(userMfa.userId, userId), isNotNull(userMfa.verifiedAt)));
  return Boolean(row);
}

/** Issues a short-lived, restricted cookie that can only complete `/login/mfa`. */
export async function startMfaChallenge(userId: string): Promise<void> {
  await endSession();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + MFA_CHALLENGE_TTL_MS);
  const token = newToken();
  await db().delete(mfaChallenges).where(lt(mfaChallenges.expiresAt, now));
  await db().insert(mfaChallenges).values({ id: hashToken(token), userId, expiresAt });
  (await cookies()).set(CHALLENGE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    path: "/",
    expires: expiresAt,
  });
}

export async function clearMfaChallenge(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(CHALLENGE_COOKIE)?.value;
  if (token) {
    await db().delete(mfaChallenges).where(eq(mfaChallenges.id, hashToken(token)));
  }
  jar.delete(CHALLENGE_COOKIE);
}

export async function getPendingMfaChallenge(): Promise<{
  challengeId: string;
  userId: string;
  email: string;
  attempts: number;
} | null> {
  const token = (await cookies()).get(CHALLENGE_COOKIE)?.value;
  if (!token) return null;
  const challengeId = hashToken(token);
  const [row] = await db()
    .select({
      challengeId: mfaChallenges.id,
      userId: users.id,
      email: users.email,
      attempts: mfaChallenges.attempts,
    })
    .from(mfaChallenges)
    .innerJoin(users, eq(users.id, mfaChallenges.userId))
    .innerJoin(userMfa, eq(userMfa.userId, users.id))
    .where(
      and(
        eq(mfaChallenges.id, challengeId),
        gt(mfaChallenges.expiresAt, new Date()),
        lt(mfaChallenges.attempts, MAX_MFA_CHALLENGE_ATTEMPTS),
        eq(users.active, true),
        isNotNull(userMfa.verifiedAt),
      ),
    );
  return row ?? null;
}

/** Shared post-password gate for sign-in, password reset, setup, and invite acceptance. */
export async function completePasswordSignIn(
  userId: string,
  signIn?: { method: string },
): Promise<never> {
  if (await hasVerifiedMfa(userId)) {
    await startMfaChallenge(userId);
    redirect("/login/mfa");
  }
  await clearMfaChallenge();
  await startSession(userId);
  if (signIn) {
    await db().insert(auditLog).values({
      action: "auth_sign_in",
      actorId: userId,
      data: { method: signIn.method },
    });
  }
  redirect((await mustEnroll(userId)) ? "/settings/security?mfa=required" : "/");
}

/** Whether the workspace requires MFA of this person (#234) and they have not enrolled, so sign-in ends on enrollment. */
export async function mustEnroll(userId: string): Promise<boolean> {
  const [row] = await db()
    .select({ role: roles.key })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(eq(users.id, userId));
  return row ? (await mfaEnrollmentForUser(await getAccountSecurityPolicy(), { id: userId, role: row.role })) !== null : false;
}

export type FactorVerifyResult =
  | { ok: true; factor: "totp" | "recovery_code" }
  | { ok: false; reason: "invalid" | "replayed" | "key_unavailable" };

/**
 * Atomically verifies either a 6-digit TOTP code (updating `lastUsedStep` to block replay)
 * or an unused single-use recovery code (marking `usedAt` and writing an audit entry).
 */
export async function verifyUserMfaFactorTx(
  tx: Tx,
  userId: string,
  rawCode: string,
  auditContext: "login" | "settings",
): Promise<FactorVerifyResult> {
  const totpInput = cleanTotpInput(rawCode);
  if (totpInput) {
    const [row] = await tx
      .select({
        secretEncrypted: userMfa.secretEncrypted,
        lastUsedStep: userMfa.lastUsedStep,
      })
      .from(userMfa)
      .where(and(eq(userMfa.userId, userId), isNotNull(userMfa.verifiedAt)));
    if (!row) return { ok: false, reason: "invalid" };

    let secret: string;
    try {
      secret = openMfaSecret(row.secretEncrypted, userId);
    } catch {
      return { ok: false, reason: "key_unavailable" };
    }

    const check = verifyTotpCode(secret, totpInput, row.lastUsedStep);
    if (!check.ok) return { ok: false, reason: check.reason };

    let nextSecret = row.secretEncrypted;
    try {
      if (mfaSecretNeedsRekey(row.secretEncrypted)) {
        nextSecret = rekeyMfaSecret(row.secretEncrypted, userId);
      }
    } catch {
      // Keep the existing envelope if the active key cannot re-seal right now.
    }

    const [updated] = await tx
      .update(userMfa)
      .set({
        lastUsedStep: check.matchedStep,
        secretEncrypted: nextSecret,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(userMfa.userId, userId),
          isNotNull(userMfa.verifiedAt),
          or(isNull(userMfa.lastUsedStep), lt(userMfa.lastUsedStep, check.matchedStep)),
        ),
      )
      .returning({ userId: userMfa.userId });
    if (!updated) return { ok: false, reason: "replayed" };
    return { ok: true, factor: "totp" };
  }

  const normalizedRecovery = normalizeRecoveryCode(rawCode);
  if (normalizedRecovery) {
    const [enrolled] = await tx
      .select({ userId: userMfa.userId })
      .from(userMfa)
      .where(and(eq(userMfa.userId, userId), isNotNull(userMfa.verifiedAt)));
    if (!enrolled) return { ok: false, reason: "invalid" };

    const [consumed] = await tx
      .update(userRecoveryCodes)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(userRecoveryCodes.userId, userId),
          eq(userRecoveryCodes.codeHash, hashRecoveryCode(userId, normalizedRecovery)),
          isNull(userRecoveryCodes.usedAt),
        ),
      )
      .returning({ id: userRecoveryCodes.id });
    if (!consumed) return { ok: false, reason: "invalid" };

    const [{ remaining }] = await tx
      .select({ remaining: count() })
      .from(userRecoveryCodes)
      .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));
    await tx.insert(auditLog).values({
      action: "mfa_recovery_code_used",
      actorId: userId,
      data: { context: auditContext, remainingCodes: remaining },
    });
    return { ok: true, factor: "recovery_code" };
  }

  return { ok: false, reason: "invalid" };
}
