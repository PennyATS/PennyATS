"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { requestEmailVerification, SEND_VERIFICATION_MESSAGES } from "@/lib/email-verification";
import { recheckIntegrity, reviewFinding, type ReviewAction } from "@/lib/integrity";
import { isUuid } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

const ACTIONS: readonly ReviewAction[] = ["reviewed", "dismissed", "resolved", "reopened"];
const DONE: Record<ReviewAction, string> = {
  reviewed: "Marked as reviewed.",
  dismissed: "Dismissed as not an issue.",
  resolved: "Marked as resolved.",
  reopened: "Reopened.",
};

/** Record a person's decision on one observation. Never changes the application. */
export async function reviewFindingAction(candidateId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("integrity.review");
    const findingId = form.get("findingId")?.toString() ?? "";
    const action = form.get("action")?.toString() as ReviewAction;
    if (!isUuid(findingId) || !ACTIONS.includes(action)) return { error: "Choose an action." };
    const result = await reviewFinding(user, findingId, { action, note: form.get("note")?.toString() ?? null });
    if (!result.ok) {
      return { error: result.reason === "note_required" ? "Add a reason before dismissing." : "That observation was not found." };
    }
    revalidatePath(`/candidates/${candidateId}/integrity`);
    return { message: DONE[action] };
  });
}

export async function recheckAction(candidateId: string): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("integrity.review");
    if (!isUuid(candidateId)) return { error: "Candidate not found." };
    const result = await recheckIntegrity(user, candidateId);
    if (!result.ok) return { error: "Candidate not found." };
    revalidatePath(`/candidates/${candidateId}/integrity`);
    if (!result.result || result.result.status !== "completed") return { error: "The check could not fully run. Try again later." };
    const n = result.result.findings;
    return { message: `Checked. ${n === 0 ? "Nothing to look at right now." : `${n} ${n === 1 ? "observation" : "observations"} seen.`}` };
  });
}

export async function sendConfirmationAction(candidateId: string): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("integrity.review");
    if (!isUuid(candidateId)) return { error: "Candidate not found." };
    const result = await requestEmailVerification(user, candidateId);
    revalidatePath(`/candidates/${candidateId}/integrity`);
    if (result.ok) return { message: "Confirmation link sent." };
    if (result.reason === "forbidden") return { error: "You do not have access to do that." };
    return { error: SEND_VERIFICATION_MESSAGES[result.reason] };
  });
}
