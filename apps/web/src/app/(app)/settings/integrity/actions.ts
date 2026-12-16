"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { saveEmailVerificationSettings } from "@/lib/email-verification";
import { saveIntegrityConfig } from "@/lib/integrity";
import { parseIntegrityAccessForm } from "@/lib/integrity-access";
import { saveIntegrityAccess } from "@/lib/integrity-access-data";
import { parseRuleSettingsForm } from "@/lib/integrity/settings-form";
import { withRequestScope } from "@/lib/db-context";

export async function saveIntegrityRulesAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("integrity.configure");
    const result = await saveIntegrityConfig(user, parseRuleSettingsForm((name) => form.get(name)?.toString() ?? null));
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/integrity");
    return { message: "Saved. New settings apply to the next check." };
  });
}

export async function saveEmailVerificationAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("integrity.configure");
    const result = await saveEmailVerificationSettings(user, {
      enabled: form.get("enabled") === "on",
      sendOnApply: form.get("sendOnApply") === "on",
    });
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/integrity");
    return { message: "Saved." };
  });
}

export async function saveIntegrityAccessAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("integrity.configure");
    const result = await saveIntegrityAccess(user, parseIntegrityAccessForm((name) => form.get(name)?.toString() ?? null));
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/integrity");
    return { message: "Saved. Changes apply on each person's next page load." };
  });
}
