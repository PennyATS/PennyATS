"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { parseAuditRetentionForm } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { getAuditSettings, purgeExpiredAuditEntries, saveAuditSettings } from "@/lib/privacy";
import { withRequestScope } from "@/lib/db-context";

export async function saveAuditRetentionAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const parsed = parseAuditRetentionForm(form);
    if (!parsed.ok) return { error: parsed.error };
    await saveAuditSettings(parsed.value, admin.id);
    revalidatePath("/settings/audit");
    return { message: "Audit retention saved." };
  });
}

export async function purgeAuditNowAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    if (form.get("confirm") !== "on") {
      return { error: "Tick the box to confirm permanent deletion of expired audit entries." };
    }
    const { retentionMonths } = await getAuditSettings();
    if (!retentionMonths) return { error: "Set an audit retention period first." };
    const count = await purgeExpiredAuditEntries(retentionMonths, admin.id);
    revalidatePath("/settings/audit");
    revalidatePath("/settings/privacy");
    return {
      message:
        count === 0
          ? "No audit entries are past the retention period."
          : `Deleted ${count} expired audit entr${count === 1 ? "y" : "ies"}.`,
    };
  });
}
