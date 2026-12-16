"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { auditLog, users } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { NOTIFICATION_KINDS, type NotificationPreferences } from "@/lib/personal-settings";
import { withRequestScope } from "@/lib/db-context";

export async function saveNotificationPreferencesAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const preferences = Object.fromEntries(NOTIFICATION_KINDS.map((kind) => [kind, form.get(kind) === "on"])) as NotificationPreferences;
    await db().transaction(async (tx) => {
      await tx.update(users).set({ notificationPreferences: preferences }).where(eq(users.id, user.id));
      await tx.insert(auditLog).values({ action: "notification_preferences_updated", actorId: user.id, data: { inApp: preferences } });
    });
    revalidatePath("/settings/notifications");
    return { message: "Notification preferences saved." };
  });
}
