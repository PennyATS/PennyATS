import { eq } from "drizzle-orm";
import { settings } from "@pennyats/db";
import { db } from "./db";
import { can, type Actor } from "./permissions";
import { saveAuditedSetting } from "./privacy";
import { INTEGRITY_ACCESS_SETTINGS_KEY, readIntegrityAccess, type IntegrityAccess } from "./integrity-access";

/** The workspace's integrity access, or null when it was never changed (the presets apply as-is). */
export async function getIntegrityAccess(): Promise<IntegrityAccess | null> {
  const [row] = await db().select({ value: settings.value }).from(settings).where(eq(settings.key, INTEGRITY_ACCESS_SETTINGS_KEY));
  return row ? readIntegrityAccess(row.value) : null;
}

/** Needs `integrity.configure`. Audited with before and after (role keys and flags only). */
export async function saveIntegrityAccess(user: Actor & { id: string }, access: IntegrityAccess): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!can(user, "integrity.configure")) return { ok: false, error: "You do not have access to change integrity settings." };
  await saveAuditedSetting(INTEGRITY_ACCESS_SETTINGS_KEY, readIntegrityAccess(access), user.id);
  return { ok: true };
}
