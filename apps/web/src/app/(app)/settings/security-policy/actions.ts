"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { saveAccountSecurityPolicy } from "@/lib/account-security-data";
import { requireUser } from "@/lib/auth";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { withRequestScope } from "@/lib/db-context";

/** Password rules, session timeouts, and required two-factor sign-in (#234). Needs `settings.manage`. */
export async function saveSecurityPolicyAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const result = await saveAccountSecurityPolicy(user, (name) => form.get(name)?.toString() ?? null);
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/security-policy");
    return { message: "Saved. Password rules apply to the next password set; timeouts and two-factor apply on each person's next request." };
  });
}
