"use server";

import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { auditLog, invites, mfaChallenges, passwordResets, roles, sessions, users } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { hashToken, newToken, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { canAssignRolePermissions, removesLastRoleManager } from "@/lib/role-rules";
import { listRoles, rolesIn } from "@/lib/roles";
import { sendSmtp, smtpConfigured } from "@/lib/smtp";
import { field, isEmail, isUuid, normalizeEmail } from "@/lib/validation";
import { staffUrl } from "@/lib/origins";
import { withRequestScope } from "@/lib/db-context";

const INVITE_DAYS = 7;
const RESET_HOURS = 24;

/** Administrators can end another person's sessions without changing that account. */
export async function revokeUserSessionsAction(userId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("users.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    if (!isUuid(userId) || userId === admin.id) return { error: "Use Active sessions to manage your own sign-ins." };
    if (form.get("confirm") !== "on") return { error: "Confirm that you want to sign out this user." };
    const removed = await db().transaction(async (tx) => {
      const rows = await tx.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
      await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
      if (rows.length) await tx.insert(auditLog).values({
        action: "user_sessions_revoked", actorId: admin.id, data: { targetUserId: userId, count: rows.length },
      });
      return rows.length;
    });
    revalidatePath("/settings/users");
    return { message: removed ? `Signed out ${removed} session${removed === 1 ? "" : "s"}.` : "No active sessions were found." };
  });
}

/** Creates an invite, emailing it when SMTP is available and returning a manual fallback. */
export async function createInviteAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("users.invite");
    // Demo visitors share accounts, so nobody may lock the others out or add real people.
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const email = normalizeEmail(field(form, "email", 254) ?? "");
    const roleKey = form.get("role");
    if (!isEmail(email)) return { error: "Enter a valid email address." };
    const target = (await listRoles()).find((r) => r.key === roleKey);
    if (!target) return { error: "Pick a role." };
    const role = target.key;
    // Without roles.manage, people can only invite to roles with no more access than their own.
    if (!canAssignRolePermissions(admin, target.permissions)) return { error: "You can't invite someone to a role with more access than yours." };

    const [existing] = await db().select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing) return { error: "That person already has an account." };

    const token = newToken();
    const roleId = target.id;
    await db().transaction(async (tx) => {
      await tx.insert(invites).values({
        tokenHash: hashToken(token),
        email,
        roleId,
        invitedBy: admin.id,
        expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
      });
      await tx.insert(auditLog).values({
        action: "user_invited",
        actorId: admin.id,
        data: { email, role },
      });
    });
    revalidatePath("/settings/users");

    const link = staffUrl(`/invite/${token}`);
    if (smtpConfigured()) {
      try {
        await sendSmtp({ to: email, subject: "You're invited to PennyATS",
          text: `You've been invited to join PennyATS as ${target.name}.\n\nAccept your invite within ${INVITE_DAYS} days:\n${link}` });
        return { message: `Invite emailed to ${email}. It expires in ${INVITE_DAYS} days.` };
      } catch {
        return { message: `Email delivery failed. Send this one-time invite link manually: ${link}` };
      }
    }
    return {
      message: `Invite created. Send this link to ${email}. It works once, expires in ${INVITE_DAYS} days, and is only shown now: ${link}`,
    };
  });
}

export async function revokeInviteAction(inviteId: string): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("users.invite");
    if (!isUuid(inviteId)) return;
    const [invite] = await db()
      .select({ role: roles.key, email: invites.email })
      .from(invites)
      .innerJoin(roles, eq(roles.id, invites.roleId))
      .where(eq(invites.id, inviteId));
    // Same rule as inviting: only invites to roles this person could have created.
    const inviteRole = invite && (await listRoles()).find((r) => r.key === invite.role);
    if (!invite || !inviteRole || !canAssignRolePermissions(user, inviteRole.permissions)) return;
    await db().transaction(async (tx) => {
      const deleted = await tx
        .delete(invites)
        .where(and(eq(invites.id, inviteId), isNull(invites.acceptedAt)))
        .returning({ id: invites.id });
      if (deleted.length > 0) {
        await tx.insert(auditLog).values({
          action: "user_invite_revoked",
          actorId: user.id,
          data: { email: invite.email, role: invite.role },
        });
      }
    });
    revalidatePath("/settings/users");
  });
}

/** Generate a one-time reset link for an active user; any older link is revoked. */
export async function createPasswordResetAction(userId: string, _: FormState, _form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("users.manage");
    // Demo visitors share accounts, so nobody may lock the others out or add real people.
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    if (!isUuid(userId)) return { error: "User not found." };

    const token = newToken();
    const target = await db().transaction(async (tx) => {
      // Lock the account so concurrent requests cannot leave two usable links.
      const [user] = await tx.select({ id: users.id, email: users.email, active: users.active })
        .from(users).where(eq(users.id, userId)).for("update");
      if (!user || !user.active) return null;
      await tx.delete(passwordResets).where(eq(passwordResets.userId, userId));
      await tx.insert(passwordResets).values({
        tokenHash: hashToken(token),
        userId,
        expiresAt: new Date(Date.now() + RESET_HOURS * 60 * 60 * 1000),
      });
      await tx.insert(auditLog).values({
        action: "password_reset_issued",
        actorId: admin.id,
        data: { targetUserId: user.id, email: user.email },
      });
      return user;
    });
    if (!target) return { error: "Active user not found." };

    const link = staffUrl(`/reset/${token}`);
    if (smtpConfigured()) {
      try {
        await sendSmtp({ to: target.email, subject: "Reset your PennyATS password",
          text: `Reset your PennyATS password within ${RESET_HOURS} hours:\n${link}\n\nIf you did not expect this, ask an administrator.` });
        return { message: `Password reset emailed to ${target.email}.` };
      } catch {
        return { message: `Email delivery failed. Send this one-time reset link manually: ${link}` };
      }
    }
    return {
      message: `Reset link for ${target.email}. Send it to them now. It works once, expires in ${RESET_HOURS} hours, and is only shown here: ${link}`,
    };
  });
}

/** Change a role or deactivate/reactivate an account without deleting its attribution. */
export async function updateUserAction(userId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const actor = await requireUser("users.manage");
    // Demo visitors share accounts, so nobody may lock the others out or add real people.
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    if (!isUuid(userId)) return { error: "User not found." };

    const intent = form.get("intent");
    if (intent !== "role" && intent !== "deactivate" && intent !== "reactivate") {
      return { error: "Invalid change." };
    }
    const role = form.get("role");
    if (intent === "role" && typeof role !== "string") return { error: "Pick a role." };
    const requestedRole = intent === "role" && typeof role === "string" ? role : null;
    if (intent === "deactivate" && form.get("confirm") !== "on") {
      return { error: "Confirm that you want to deactivate this user." };
    }

    const result = await db().transaction(async (tx) => {
      // Serialize role and status changes so two admins cannot each remove the other last admin.
      await tx.execute(sql`select pg_advisory_xact_lock(21472, 1)`);
      const [target] = await tx
        .select({ email: users.email, role: roles.key, active: users.active })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(eq(users.id, userId));
      if (!target) return { error: "User not found." } as const;
      // Presets and custom roles (#99), judged by their permissions.
      const all = await rolesIn(tx);
      const current = all.find((r) => r.key === target.role);
      const next = requestedRole ? all.find((r) => r.key === requestedRole) : current;
      if (!current || !next) return { error: "Pick a role." } as const;
      const nextRole = next.key;

      const nextActive = intent === "deactivate" ? false : intent === "reactivate" ? true : target.active;
      const managerRoleIds = all.filter((r) => r.permissions.includes("roles.manage")).map((r) => r.id);
      const [{ n }] = managerRoleIds.length
        ? await tx.select({ n: count() }).from(users).where(and(inArray(users.roleId, managerRoleIds), eq(users.active, true)))
        : [{ n: 0 }];
      if (removesLastRoleManager({
        currentManages: current.permissions.includes("roles.manage"),
        currentActive: target.active,
        nextManages: next.permissions.includes("roles.manage"),
        nextActive,
        activeManagerCount: n,
      })) {
        return { error: "The last active person who can manage roles cannot be moved off that access or deactivated." } as const;
      }

      if (nextRole === target.role && nextActive === target.active) {
        return { message: "No change needed." } as const;
      }
      await tx.update(users).set({ roleId: next.id, active: nextActive }).where(eq(users.id, userId));
      if (nextRole !== target.role) {
        await tx.insert(auditLog).values({
          action: "user_role_changed",
          actorId: actor.id,
          data: { targetUserId: userId, email: target.email, before: target.role, after: nextRole },
        });
      }
      if (target.active && !nextActive) {
        await tx.delete(sessions).where(eq(sessions.userId, userId));
        await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
        await tx.insert(auditLog).values({
          action: "user_deactivated",
          actorId: actor.id,
          data: { targetUserId: userId, email: target.email },
        });
      } else if (!target.active && nextActive) {
        await tx.insert(auditLog).values({
          action: "user_reactivated",
          actorId: actor.id,
          data: { targetUserId: userId, email: target.email },
        });
      }
      return { message: intent === "role" ? "Role saved." : nextActive ? "User reactivated." : "User deactivated." } as const;
    });

    revalidatePath("/settings/users");
    return result;
  });
}
