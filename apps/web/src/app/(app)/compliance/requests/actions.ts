"use server";

import { eq } from "drizzle-orm";
import { privacyRequests } from "@pennyats/db";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireCandidateAccess, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

const PATH = "/compliance/requests";

export async function createPrivacyRequestAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const kind = form.get("kind");
    const candidateId = form.get("candidateId");
    const dueDate = form.get("dueDate");
    if (kind !== "access" && kind !== "deletion") return { error: "Choose a request type." };
    if (typeof candidateId !== "string" || !isUuid(candidateId)) return { error: "Enter a candidate ID." };
    if (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return { error: "Enter a due date." };
    const dueAt = new Date(`${dueDate}T23:59:59.999Z`);
    if (Number.isNaN(dueAt.getTime()) || dueAt <= new Date()) return { error: "The due date must be in the future." };
    await requireCandidateAccess(kind === "deletion" ? "privacy.delete" : "privacy.export", candidateId);
    await db().insert(privacyRequests).values({ kind, candidateId, dueAt });
    revalidatePath(PATH);
    return { message: "Request recorded. Verify identity and the applicable deadline before fulfilling it." };
  });
}

export async function resolvePrivacyRequestAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    await requireUser("privacy.export");
    const id = form.get("requestId");
    const status = form.get("status");
    if (typeof id !== "string" || !isUuid(id) || (status !== "completed" && status !== "denied")) return { error: "Invalid request update." };
    const [request] = await db().select().from(privacyRequests).where(eq(privacyRequests.id, id));
    if (!request || request.status !== "open") return { error: "This request is no longer open." };
    await requireUser(request.kind === "deletion" ? "privacy.delete" : "privacy.export");
    if (status === "completed" && request.kind === "deletion" && request.candidateId) {
      return { error: "Delete the candidate first; the request can be completed after their record is gone." };
    }
    await db().update(privacyRequests).set({ status, resolvedAt: new Date() }).where(eq(privacyRequests.id, id));
    revalidatePath(PATH);
    return { message: `Request marked ${status}.` };
  });
}
