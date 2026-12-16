"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { markTourSeen } from "@/lib/onboarding";
import { withRequestScope } from "@/lib/db-context";

export async function markTourSeenAction(): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser();
    await markTourSeen(user.id);
    revalidatePath("/", "layout");
  });
}

/** Start (or replay) the product tour from Settings or Help. */
export async function startTourAction(): Promise<void> {
  return withRequestScope(async () => {
    await requireUser();
    redirect("/?tour=1");
  });
}
