"use server";

import { and, eq, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { auditLog, sessions } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { currentSessionId, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { withRequestScope } from "@/lib/db-context";

const SESSION_ID = /^[a-f0-9]{64}$/;

/** Revoke one of the signed-in person's other sessions. Ownership is checked in SQL. */
export async function revokeSessionAction(id: string, _: FormState, _form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const currentId = await currentSessionId();
    if (!SESSION_ID.test(id) || !currentId || id === currentId) return { error: "Session not found." };
    const removed = await db().transaction(async (tx) => {
      const rows = await tx.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, user.id)))
        .returning({ id: sessions.id });
      if (rows.length) await tx.insert(auditLog).values({ action: "session_revoked", actorId: user.id, data: {} });
      return rows.length;
    });
    revalidatePath("/settings/sessions");
    return removed ? { message: "Session signed out." } : { error: "Session not found." };
  });
}

/** Revoke all other sessions without invalidating the request that submitted this action. */
export async function revokeOtherSessionsAction(_: FormState, _form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const currentId = await currentSessionId();
    if (!currentId) return { error: "Sign in again and retry." };
    const removed = await db().transaction(async (tx) => {
      const rows = await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, currentId)))
        .returning({ id: sessions.id });
      if (rows.length) await tx.insert(auditLog).values({ action: "user_sessions_revoked", actorId: user.id, data: { count: rows.length } });
      return rows.length;
    });
    revalidatePath("/settings/sessions");
    return { message: removed ? `Signed out ${removed} other session${removed === 1 ? "" : "s"}.` : "No other sessions were active." };
  });
}
