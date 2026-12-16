"use server";

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { auditLog, hashPassword, mfaChallenges, sessions, userMfa, userRecoveryCodes, users, verifyPassword } from "@pennyats/db";
import {
  currentSessionReauthenticatedAt,
  currentSessionId,
  markCurrentSessionReauthenticated,
  requireUser,
} from "@/lib/auth";
import { db } from "@/lib/db";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import {
  cleanTotpInput,
  generateRecoveryCodes,
  generateTotpSecret,
  isRecentlyReauthenticated,
  openMfaSecret,
  sealMfaSecret,
  verifyTotpCode,
} from "@/lib/mfa";
import { verifyUserMfaFactorTx } from "@/lib/mfa-service";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";
import { getAccountSecurityPolicy } from "@/lib/account-security-data";
import { passwordContext, readPassword } from "@/lib/password";
import type { FormState } from "@/components/form";
import { field } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

export type SecurityActionState =
  | {
      at: number;
      error?: string;
      message?: string;
      recoveryCodes?: string[];
    }
  | undefined;

const mfaSettingsLimiter = createRateLimiter({ limit: 8, windowMs: 15 * 60 * 1000 });
const reauthLimiter = createRateLimiter({ limit: 8, windowMs: 15 * 60 * 1000 });

export async function changePasswordAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const currentPassword = form.get("currentPassword");
    if (typeof currentPassword !== "string" || !currentPassword) return { error: "Enter your current password." };
    if (!reauthLimiter(`${await clientIp()}:${user.id}`)) return { error: "Too many attempts. Try again in 15 minutes." };
    const next = readPassword(form, await getAccountSecurityPolicy(), passwordContext(user.name, user.email));
    if ("error" in next) return next;
    const currentSession = await currentSessionId();
    if (!currentSession) return { error: "Sign in again and retry." };
    const [row] = await db().select({ hash: users.passwordHash }).from(users).where(eq(users.id, user.id));
    if (!row?.hash || !(await verifyPassword(currentPassword, row.hash))) return { error: "Current password is incorrect." };
    const priorHash = row.hash;
    const hash = await hashPassword(next.password);
    const changed = await db().transaction(async (tx) => {
      const updated = await tx.update(users).set({ passwordHash: hash }).where(and(eq(users.id, user.id), eq(users.passwordHash, priorHash))).returning({ id: users.id });
      if (!updated.length) return false;
      await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, currentSession)));
      await tx.update(sessions).set({ reauthenticatedAt: new Date() }).where(and(eq(sessions.userId, user.id), eq(sessions.id, currentSession)));
      await tx.insert(auditLog).values({ action: "password_changed", actorId: user.id, data: {} });
      return true;
    });
    if (!changed) return { error: "Your password changed in another session. Sign in again and retry." };
    revalidatePath("/settings/security");
    return { message: "Password changed. Other sessions were signed out." };
  });
}

const DUMMY_HASH =
  "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");

function respond(payload: Omit<NonNullable<SecurityActionState>, "at">): SecurityActionState {
  return { at: Date.now(), ...payload };
}

async function hasRecentReauthentication(): Promise<boolean> {
  const reauthenticatedAt = await currentSessionReauthenticatedAt();
  return Boolean(reauthenticatedAt && isRecentlyReauthenticated(reauthenticatedAt));
}

function factorErrorMessage(reason: "invalid" | "replayed" | "key_unavailable"): string {
  if (reason === "key_unavailable") {
    return "Authenticator verification is unavailable. Use an unused recovery code or ask an administrator to check the server encryption key.";
  }
  if (reason === "replayed") {
    return "That authenticator code was already used. Wait for the next 6-digit code or enter an unused recovery code.";
  }
  return "Enter a valid 6-digit authenticator code or unused recovery code.";
}

/** Confirms the signed-in user's password to refresh recent reauthentication on this session. */
export async function reauthenticateAction(
  _: SecurityActionState,
  form: FormData,
): Promise<SecurityActionState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return respond({ error: DEMO_BLOCKED });
    const password = form.get("currentPassword");
    if (typeof password !== "string" || !password) {
      return respond({ error: "Enter your current password." });
    }
    if (!reauthLimiter(`${await clientIp()}:${user.id}`)) {
      return respond({ error: "Too many attempts. Try again in 15 minutes." });
    }

    const [row] = await db()
      .select({ passwordHash: users.passwordHash, active: users.active })
      .from(users)
      .where(eq(users.id, user.id));
    const ok = await verifyPassword(password, row?.passwordHash ?? DUMMY_HASH);
    if (!row?.active || !ok) {
      return respond({ error: "Current password is incorrect." });
    }
    if (!(await markCurrentSessionReauthenticated())) {
      return respond({ error: "Sign in again and retry." });
    }
    revalidatePath("/settings/security");
    return respond({
      message: "Password confirmed. You can change two-factor settings for the next 10 minutes.",
    });
  });
}

/** Generates an unverified encrypted TOTP secret; MFA stays inactive until a code is confirmed. */
export async function startMfaEnrollmentAction(
  _: SecurityActionState,
  _form: FormData,
): Promise<SecurityActionState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return respond({ error: DEMO_BLOCKED });
    if (!(await hasRecentReauthentication())) {
      return respond({ error: "Confirm your current password before setting up two-factor sign-in." });
    }

    let secretEncrypted: string;
    try {
      secretEncrypted = sealMfaSecret(generateTotpSecret(), user.id);
    } catch {
      return respond({
        error: "Two-factor setup is unavailable until the server encryption key is configured.",
      });
    }

    const saved = await db()
      .insert(userMfa)
      .values({
        userId: user.id,
        secretEncrypted,
        verifiedAt: null,
        lastUsedStep: null,
      })
      .onConflictDoUpdate({
        target: userMfa.userId,
        set: {
          secretEncrypted,
          verifiedAt: null,
          lastUsedStep: null,
          updatedAt: sql`now()`,
        },
        setWhere: isNull(userMfa.verifiedAt),
      })
      .returning({ userId: userMfa.userId });

    if (saved.length === 0) {
      return respond({ error: "Two-factor sign-in is already active." });
    }
    revalidatePath("/settings/security");
    return respond({
      message: "Scan the QR code or enter the setup key in your authenticator app, then confirm a 6-digit code.",
    });
  });
}

export async function cancelMfaEnrollmentAction(
  _: SecurityActionState,
  _form: FormData,
): Promise<SecurityActionState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return respond({ error: DEMO_BLOCKED });
    await db().delete(userMfa).where(and(eq(userMfa.userId, user.id), isNull(userMfa.verifiedAt)));
    revalidatePath("/settings/security");
    return respond({ message: "Two-factor setup canceled." });
  });
}

/** Activates MFA only after validating a live 6-digit TOTP code and returns single-use recovery codes once. */
export async function confirmMfaEnrollmentAction(
  _: SecurityActionState,
  form: FormData,
): Promise<SecurityActionState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return respond({ error: DEMO_BLOCKED });
    if (!(await hasRecentReauthentication())) {
      return respond({ error: "Confirm your current password before activating two-factor sign-in." });
    }

    const code = field(form, "code", 32);
    if (!code || !cleanTotpInput(code)) {
      return respond({ error: "Enter the 6-digit code from your authenticator app." });
    }
    if (!mfaSettingsLimiter(`${await clientIp()}:${user.id}`)) {
      return respond({ error: "Too many verification attempts. Try again in 15 minutes." });
    }

    const [pending] = await db()
      .select({ secretEncrypted: userMfa.secretEncrypted })
      .from(userMfa)
      .where(and(eq(userMfa.userId, user.id), isNull(userMfa.verifiedAt)));
    if (!pending) {
      return respond({ error: "Start two-factor setup first." });
    }

    let secret: string;
    try {
      secret = openMfaSecret(pending.secretEncrypted, user.id);
    } catch {
      return respond({
        error: "Unable to read the pending setup key. Cancel setup and start again.",
      });
    }

    const check = verifyTotpCode(secret, code, null);
    if (!check.ok) {
      return respond({
        error: "Invalid 6-digit authenticator code. Check your device clock and try again.",
      });
    }

    const generated = generateRecoveryCodes(user.id);
    const activated = await db().transaction(async (tx) => {
      const [row] = await tx
        .update(userMfa)
        .set({
          verifiedAt: sql`now()`,
          lastUsedStep: check.matchedStep,
          updatedAt: sql`now()`,
        })
        .where(and(eq(userMfa.userId, user.id), isNull(userMfa.verifiedAt)))
        .returning({ userId: userMfa.userId });
      if (!row) return false;
      await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, user.id));
      await tx
        .insert(userRecoveryCodes)
        .values(generated.hashes.map((codeHash) => ({ userId: user.id, codeHash })));
      await tx.insert(auditLog).values({
        action: "mfa_enrolled",
        actorId: user.id,
        data: { method: "totp" },
      });
      return true;
    });

    if (!activated) {
      return respond({ error: "Two-factor sign-in is already active." });
    }
    revalidatePath("/settings/security");
    return respond({
      message: "Two-factor sign-in is active. Save your recovery codes now.",
      recoveryCodes: generated.codes,
    });
  });
}

/** Replaces all recovery codes after checking recent reauthentication and the current MFA factor. */
export async function regenerateRecoveryCodesAction(
  _: SecurityActionState,
  form: FormData,
): Promise<SecurityActionState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return respond({ error: DEMO_BLOCKED });
    if (!(await hasRecentReauthentication())) {
      return respond({ error: "Confirm your current password before regenerating recovery codes." });
    }

    const code = field(form, "code", 64);
    if (!code) {
      return respond({ error: "Enter a current 6-digit authenticator code or unused recovery code." });
    }
    if (!mfaSettingsLimiter(`${await clientIp()}:${user.id}`)) {
      return respond({ error: "Too many verification attempts. Try again in 15 minutes." });
    }

    const generated = generateRecoveryCodes(user.id);
    const outcome = await db().transaction(async (tx) => {
      const verified = await verifyUserMfaFactorTx(tx, user.id, code, "settings");
      if (!verified.ok) return verified;
      await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, user.id));
      await tx
        .insert(userRecoveryCodes)
        .values(generated.hashes.map((codeHash) => ({ userId: user.id, codeHash })));
      await tx.insert(auditLog).values({
        action: "mfa_recovery_codes_regenerated",
        actorId: user.id,
        data: { factor: verified.factor },
      });
      return verified;
    });

    if (!outcome.ok) {
      return respond({ error: factorErrorMessage(outcome.reason) });
    }
    revalidatePath("/settings/security");
    return respond({
      message: "Generated new recovery codes. Earlier recovery codes no longer work.",
      recoveryCodes: generated.codes,
    });
  });
}

/** Disables MFA after checking recent reauthentication and the current MFA factor. */
export async function disableMfaAction(
  _: SecurityActionState,
  form: FormData,
): Promise<SecurityActionState> {
  return withRequestScope(async () => {
    const user = await requireUser(undefined, { allowMfaEnrollment: true });
    if (isDemoMode()) return respond({ error: DEMO_BLOCKED });
    if (!(await hasRecentReauthentication())) {
      return respond({ error: "Confirm your current password before turning off two-factor sign-in." });
    }

    const code = field(form, "code", 64);
    if (!code) {
      return respond({ error: "Enter a current 6-digit authenticator code or unused recovery code." });
    }
    if (!mfaSettingsLimiter(`${await clientIp()}:${user.id}`)) {
      return respond({ error: "Too many verification attempts. Try again in 15 minutes." });
    }

    const outcome = await db().transaction(async (tx) => {
      const verified = await verifyUserMfaFactorTx(tx, user.id, code, "settings");
      if (!verified.ok) return verified;
      await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, user.id));
      await tx.delete(userMfa).where(eq(userMfa.userId, user.id));
      await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, user.id));
      await tx.insert(auditLog).values({
        action: "mfa_disabled",
        actorId: user.id,
        data: { factor: verified.factor },
      });
      return verified;
    });

    if (!outcome.ok) {
      return respond({ error: factorErrorMessage(outcome.reason) });
    }
    revalidatePath("/settings/security");
    return respond({ message: "Two-factor sign-in turned off." });
  });
}
