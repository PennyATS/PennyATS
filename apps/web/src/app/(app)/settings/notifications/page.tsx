import { eq } from "drizzle-orm";
import { users } from "@pennyats/db";
import { ActionForm, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { NOTIFICATION_KINDS, normalizePreferences } from "@/lib/personal-settings";
import { saveNotificationPreferencesAction } from "./actions";

export const metadata = { robots: { index: false, follow: false } };
const LABELS = {
  application: "New application",
  stage_changed: "Stage move",
  interview_assigned: "Interview assigned",
  workflow: "Workflow automations",
} as const;

export default async function NotificationSettingsPage() {
  const user = await requireUser();
  const [row] = await db().select({ preferences: users.notificationPreferences }).from(users).where(eq(users.id, user.id));
  const preferences = normalizePreferences(row?.preferences);
  return <div className="max-w-3xl space-y-5">
    <div><h1 className="text-2xl font-semibold tracking-tight">Notifications</h1><p className="muted mt-2 text-sm">Choose which updates appear in your inbox. Changes affect new notifications only.</p></div>
    <ActionForm action={saveNotificationPreferencesAction} resetKey={JSON.stringify(preferences)} className="card space-y-5">
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-[var(--border)] text-left"><th className="pb-3">Update</th><th className="pb-3">In-app</th><th className="pb-3">Email</th></tr></thead><tbody>{NOTIFICATION_KINDS.map((kind) => <tr key={kind} className="border-b border-[var(--border)] last:border-0"><th scope="row" className="py-4 text-left font-medium">{LABELS[kind]}</th><td><label className="inline-flex items-center gap-2"><input type="checkbox" name={kind} defaultChecked={preferences[kind]} /><span className="sr-only">{LABELS[kind]} in-app</span></label></td><td><span className="muted" aria-disabled="true">Coming with email delivery</span></td></tr>)}</tbody></table></div>
      <SubmitButton>Save preferences</SubmitButton>
    </ActionForm>
  </div>;
}
