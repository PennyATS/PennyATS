"use server";

import { and, eq, gt } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { auditLog, users, verifyPassword } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { hashToken, newToken, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { isResetToken } from "@/lib/password";
import { parseAccountEmail, parseProfile } from "@/lib/personal-settings";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";
import { sendSmtp, smtpConfigured } from "@/lib/smtp";
import { getOrigins, staffUrl } from "@/lib/origins";
import { withRequestScope } from "@/lib/db-context";

const emailLimiter = createRateLimiter({ limit: 8, windowMs: 15 * 60 * 1000 });
const uniqueConflict = (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "23505";

export async function saveProfileAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const parsed = parseProfile(form);
    if (!parsed.ok) return { error: parsed.error };
    await db().transaction(async (tx) => {
      await tx.update(users).set(parsed.value).where(eq(users.id, user.id));
      await tx.insert(auditLog).values({ action: "profile_updated", actorId: user.id, data: { changed: ["name", "title", "time_zone", "avatar_color"] } });
    });
    revalidatePath("/", "layout");
    return { message: "Profile saved." };
  });
}

export async function changeEmailAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const parsed = parseAccountEmail(form.get("email"));
    if (!parsed.ok) return { error: parsed.error };
    const password = form.get("currentPassword");
    if (typeof password !== "string" || !password) return { error: "Enter your current password." };
    if (!emailLimiter(`${await clientIp()}:${user.id}`)) return { error: "Too many attempts. Try again in 15 minutes." };
    const [current] = await db().select({ email: users.email, passwordHash: users.passwordHash }).from(users).where(eq(users.id, user.id));
    if (!current || !(await verifyPassword(password, current.passwordHash ?? ""))) return { error: "Current password is incorrect." };
    if (parsed.value === current.email) return { error: "This is already your email address." };
    const [existing] = await db().select({ id: users.id }).from(users).where(eq(users.email, parsed.value));
    if (existing) return { error: "That email address is already in use." };
    if (smtpConfigured()) {
      if (!getOrigins().staff) return { error: "Account email confirmation requires APP_URL to be configured." };
      const token = newToken();
      const tokenHash = hashToken(token);
      await db().update(users).set({ pendingEmail: parsed.value, pendingEmailTokenHash: tokenHash, pendingEmailExpiresAt: new Date(Date.now() + 60 * 60 * 1000) }).where(eq(users.id, user.id));
      try {
        await sendSmtp({ to: parsed.value, subject: "Confirm your PennyATS email address", text: `Confirm your new account email within one hour:\n\n${staffUrl(`/confirm-account-email/${token}`)}\n\nIf you did not request this, ignore this message.` });
      } catch {
        await db().update(users).set({ pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null }).where(and(eq(users.id, user.id), eq(users.pendingEmailTokenHash, tokenHash)));
        return { error: "Could not send the confirmation email. Your address was not changed." };
      }
      revalidatePath("/settings/profile");
      return { message: "Check the new address for a confirmation link. Your current address remains active until you confirm." };
    }
    try {
      await db().transaction(async (tx) => {
        await tx.update(users).set({ email: parsed.value, pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null }).where(eq(users.id, user.id));
        await tx.insert(auditLog).values({ action: "account_email_changed", actorId: user.id, data: { oldEmail: current.email, newEmail: parsed.value, confirmation: "current_password_no_smtp" } });
      });
    } catch (error) {
      if (uniqueConflict(error)) return { error: "That email address is already in use." };
      throw error;
    }
    revalidatePath("/", "layout");
    return { message: "Email address updated." };
  });
}

export async function confirmAccountEmailAction(token: string, _: FormState, _form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    if (!isResetToken(token)) return { error: "This confirmation link is invalid or expired." };
    const [pending] = await db().select({ email: users.email, pendingEmail: users.pendingEmail }).from(users).where(and(eq(users.id, user.id), eq(users.pendingEmailTokenHash, hashToken(token)), gt(users.pendingEmailExpiresAt, new Date())));
    if (!pending?.pendingEmail) return { error: "This confirmation link is invalid or expired." };
    const confirmedEmail = pending.pendingEmail;
    try {
      await db().transaction(async (tx) => {
        const [updated] = await tx.update(users).set({ email: confirmedEmail, pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null }).where(and(eq(users.id, user.id), eq(users.pendingEmailTokenHash, hashToken(token)), gt(users.pendingEmailExpiresAt, new Date()))).returning({ id: users.id });
        if (!updated) throw new Error("Confirmation expired.");
        await tx.insert(auditLog).values({ action: "account_email_changed", actorId: user.id, data: { oldEmail: pending.email, newEmail: confirmedEmail, confirmation: "email_link" } });
      });
    } catch (error) {
      if (uniqueConflict(error)) return { error: "That email address is already in use." };
      return { error: "This confirmation link is invalid or expired." };
    }
    revalidatePath("/", "layout");
    return { message: "Email address confirmed and updated." };
  });
}
