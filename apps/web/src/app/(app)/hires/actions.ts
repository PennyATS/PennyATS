"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { isHireStatus } from "@/lib/hire-rules";
import { backfillHires, changeHireStatus, updateHireDetails } from "@/lib/hires";

const text = (form: FormData, name: string) => form.get(name)?.toString() ?? "";

/** Save the hire's details. Needs `onboarding.manage_hires` on the hire's job. */
export async function saveHireDetailsAction(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser("onboarding.view");
  const result = await updateHireDetails(user, text(form, "hireId"), {
    startDate: text(form, "startDate"),
    managerId: text(form, "managerId"),
    hireType: text(form, "hireType"),
    department: text(form, "department"),
    location: text(form, "location"),
    workArrangement: text(form, "workArrangement"),
  });
  if (!result.ok) return { error: result.message };
  revalidatePath("/hires");
  revalidatePath(`/hires/${result.hire.id}`);
  return { message: "Saved." };
}

/** Change the hire's status. Cancelling needs a reason and never changes the application. */
export async function setHireStatusAction(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser("onboarding.view");
  const status = text(form, "status");
  if (!isHireStatus(status)) return { error: "Pick a status." };
  const result = await changeHireStatus(user, text(form, "hireId"), status, text(form, "reason"));
  if (!result.ok) return { error: result.message };
  revalidatePath("/hires");
  revalidatePath(`/hires/${result.hire.id}`);
  return { message: "Status updated." };
}

/** Explicit admin action: create pending hire records for applications hired earlier. */
export async function backfillHiresAction(_: FormState): Promise<FormState> {
  const user = await requireUser("onboarding.manage_hires");
  const result = await backfillHires(user);
  if (!result.ok) return { error: result.message };
  revalidatePath("/hires");
  return { message: result.created === 0 ? "Nothing to create." : `Created ${result.created} hire ${result.created === 1 ? "record" : "records"}. No one was emailed or notified.` };
}
