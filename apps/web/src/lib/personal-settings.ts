import { isEmail, normalizeEmail, type Parsed } from "./validation";

export const AVATAR_COLORS = ["sage", "blue", "plum", "amber"] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];
export const NOTIFICATION_KINDS = ["application", "stage_changed", "interview_assigned", "workflow"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type NotificationPreferences = Record<NotificationKind, boolean>;

export function isTimeZone(value: string): boolean {
  return Intl.supportedValuesOf("timeZone").includes(value);
}

export function parseProfile(form: FormData): Parsed<{ name: string; title: string | null; timeZone: string | null; avatarColor: AvatarColor }> {
  const rawName = form.get("name");
  const rawTitle = form.get("title");
  const rawZone = form.get("timeZone");
  const rawColor = form.get("avatarColor");
  if (typeof rawName !== "string" || !rawName.trim() || rawName.trim().length > 200) return { ok: false, error: "Name is required and must be at most 200 characters." };
  if (typeof rawTitle !== "string" || rawTitle.trim().length > 200) return { ok: false, error: "Job title must be at most 200 characters." };
  if (typeof rawZone !== "string" || (rawZone && !isTimeZone(rawZone))) return { ok: false, error: "Choose a valid timezone." };
  if (typeof rawColor !== "string" || !AVATAR_COLORS.includes(rawColor as AvatarColor)) return { ok: false, error: "Choose an avatar color." };
  return { ok: true, value: { name: rawName.trim(), title: rawTitle.trim() || null, timeZone: rawZone || null, avatarColor: rawColor as AvatarColor } };
}

export function parseAccountEmail(value: unknown): Parsed<string> {
  if (typeof value !== "string") return { ok: false, error: "Enter a valid email address." };
  const email = normalizeEmail(value);
  return isEmail(email) ? { ok: true, value: email } : { ok: false, error: "Enter a valid email address." };
}

export function normalizePreferences(value: unknown): NotificationPreferences {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    application: input.application !== false,
    stage_changed: input.stage_changed !== false,
    interview_assigned: input.interview_assigned !== false,
    workflow: input.workflow !== false,
  };
}

export function filterPreferredNotifications<T extends { userId: string; kind: NotificationKind }>(rows: T[], preferences: Map<string, NotificationPreferences>): T[] {
  return rows.filter((row) => preferences.get(row.userId)?.[row.kind] !== false);
}
