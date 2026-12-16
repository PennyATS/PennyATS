"use server";

import type { FormState } from "@/components/form";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { saveCompanyName } from "@/lib/candidate-email";
import { getApplicationReceivedSettings, saveApplicationReceivedSettings } from "@/lib/application-received";
import { parseJobOverride, readApplicationReceived, type JobOverride } from "@/lib/application-received-rules";
import { smtpConfigured, verifySmtp } from "@/lib/smtp";
import { field } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

export async function testSmtpAction(_: FormState): Promise<FormState> {
  return withRequestScope(async () => {
    await requireUser("settings.manage");
    if (!smtpConfigured()) return { error: "Configure SMTP in the server environment first." };
    try { await verifySmtp(); return { message: "SMTP connection verified." }; }
    catch { return { error: "SMTP connection failed. Check host, TLS, and credentials." }; }
  });
}

export async function saveCompanyNameAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    await saveCompanyName(field(form, "companyName", 120), admin.id);
    revalidatePath("/settings/email");
    return { message: "Company name saved." };
  });
}

export async function saveApplicationReceivedAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    const current = await getApplicationReceivedSettings();
    const jobs: Record<string, JobOverride> = {};
    for (const [key, value] of form.entries()) {
      if (!key.startsWith("job:")) continue;
      const override = parseJobOverride(value);
      if (override) jobs[key.slice(4)] = override;
    }
    const next = readApplicationReceived({ ...current, enabled: form.get("enabled") === "on", jobs });
    await saveApplicationReceivedSettings(next, admin.id);
    revalidatePath("/settings/email");
    return { message: "Saved." };
  });
}
