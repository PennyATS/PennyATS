"use server";

import { and, eq, gt } from "drizzle-orm";
import { auditLog, hashPassword, mfaChallenges, passwordResets, sessions, users } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { hashToken } from "@/lib/auth";
import { db } from "@/lib/db";
import { completePasswordSignIn } from "@/lib/mfa-service";
import { getAccountSecurityPolicy } from "@/lib/account-security-data";
import { isResetToken, passwordContext, readPassword } from "@/lib/password";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";

const resetLimiter = createRateLimiter({ limit: 10, windowMs: 60 * 60 * 1000 });
const INVALID_LINK = "This reset link is invalid or has expired. Ask an admin for a new one.";

/** Consumes the link and ends every existing session before starting the new one. */
export async function resetPasswordAction(token: string, _: FormState, form: FormData): Promise<FormState> {
  if (!isResetToken(token)) return { error: INVALID_LINK };
  if (!resetLimiter(await clientIp())) return { error: "Too many attempts. Try again later." };

  const [owner] = await db()
    .select({ name: users.name, email: users.email })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(and(eq(passwordResets.tokenHash, hashToken(token)), gt(passwordResets.expiresAt, new Date())));
  const parsed = readPassword(form, await getAccountSecurityPolicy(), passwordContext(owner?.name, owner?.email));
  if ("error" in parsed) return parsed;
  const passwordHash = await hashPassword(parsed.password);

  const userId = await db().transaction(async (tx) => {
    const tokenHash = hashToken(token);
    const valid = and(eq(passwordResets.tokenHash, tokenHash), gt(passwordResets.expiresAt, new Date()));
    const [reset] = await tx.select({ userId: passwordResets.userId }).from(passwordResets).where(valid);
    if (!reset) return null;

    // Match link issuance's lock order. A deactivated user cannot use an old link.
    const [user] = await tx.select({ active: users.active }).from(users)
      .where(eq(users.id, reset.userId)).for("update");
    if (!user?.active) return null;

    // Only one concurrent submission can delete this token and update the password.
    const [consumed] = await tx.delete(passwordResets).where(and(
      eq(passwordResets.tokenHash, tokenHash),
      gt(passwordResets.expiresAt, new Date()),
    ))
      .returning({ userId: passwordResets.userId });
    if (!consumed) return null;
    await tx.update(users).set({ passwordHash }).where(eq(users.id, consumed.userId));
    await tx.delete(sessions).where(eq(sessions.userId, consumed.userId));
    await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, consumed.userId));
    // Sign-in audit is written only when the session actually starts (after any MFA step).
    await tx.insert(auditLog).values({
      action: "password_reset_completed",
      actorId: consumed.userId,
      data: {},
    });
    return consumed.userId;
  });

  if (!userId) return { error: INVALID_LINK };
  await completePasswordSignIn(userId, { method: "password_reset" });
}
