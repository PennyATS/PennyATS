"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { isHireStatus } from "@/lib/hire-rules";
import { backfillHires, cancelHire, setHireStatus, startHire, updateHireDetails } from "@/lib/hires";
import { withRequestScope } from "@/lib/db-context";

const text = (form: FormData, name: string) => form.get(name)?.toString() ?? "";

/** Save the hire's details. Needs `onboarding.manage_hires` on the hire's job. */
export async function saveHireDetailsAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("onboarding.view");
    const result = await updateHireDetails(user, text(form, "hireId"), {
      startDate: text(form, "startDate"),
      managerUserId: text(form, "managerUserId"),
      hireType: text(form, "hireType"),
      department: text(form, "department"),
      location: text(form, "location"),
      workArrangement: text(form, "workArrangement"),
    });
    if (!result.ok) return { error: result.message };
    revalidatePath("/hires");
    revalidatePath(`/hires/${result.hire.id}`);
    return { message: "Saved." };
  });
}

/**
 * Change the hire's status: confirm Day 1, complete, mark no show, or reopen a cancelled or no-show
 * hire to pending. Cancelling has its own action because it needs a reason code. Never changes the application.
 */
export async function setHireStatusAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("onboarding.view");
    const status = text(form, "status");
    const id = text(form, "hireId");
    if (!isHireStatus(status) || status === "cancelled" || status === "preboarding") return { error: "Pick a status." };
    const result = status === "active" ? await startHire(user, id) : await setHireStatus(user, id, status);
    if (!result.ok) return { error: result.message };
    revalidatePath("/hires");
    revalidatePath(`/hires/${result.hire.id}`);
    return { message: "Status updated." };
  });
}

/** Cancel a pending or preboarding hire with a reason code. The application stays hired. */
export async function cancelHireAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("onboarding.view");
    const result = await cancelHire(user, text(form, "hireId"), text(form, "reasonCode"), text(form, "note"));
    if (!result.ok) return { error: result.message };
    revalidatePath("/hires");
    revalidatePath(`/hires/${result.hire.id}`);
    return { message: "Hire cancelled. The application is still marked hired." };
  });
}

/** Explicit admin action: create pending hire records for applications hired earlier. */
export async function backfillHiresAction(_: FormState): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("onboarding.manage_hires");
    const result = await backfillHires(user);
    if (!result.ok) return { error: result.message };
    revalidatePath("/hires");
    return { message: result.created === 0 ? "Nothing to create." : `Created ${result.created} hire ${result.created === 1 ? "record" : "records"}. No one was emailed or notified.` };
  });
}
