import Link from "next/link";
import { eq } from "drizzle-orm";
import { users } from "@pennyats/db";
import { ActionForm, Field, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { AVATAR_COLORS } from "@/lib/personal-settings";
import { changeEmailAction, saveProfileAction } from "./actions";

export const metadata = { robots: { index: false, follow: false } };

export default async function ProfilePage() {
  const user = await requireUser();
  const [profile] = await db().select({ name: users.name, email: users.email, title: users.title, timeZone: users.timeZone, avatarColor: users.avatarColor, pendingEmail: users.pendingEmail }).from(users).where(eq(users.id, user.id));
  const zones = Intl.supportedValuesOf("timeZone");
  return <div className="max-w-3xl space-y-6">
    <div><h1 className="text-2xl font-semibold tracking-tight">Profile</h1><p className="muted mt-2 text-sm">Choose how your name and times appear. Change your password under <Link href="/settings/security" className="link">Security</Link>.</p></div>
    <ActionForm action={saveProfileAction} resetKey={JSON.stringify(profile)} className="card space-y-4">
      <h2 className="card-title">Your details</h2>
      <Field label="Name" name="name" required defaultValue={profile.name} />
      <Field label="Job title" name="title" defaultValue={profile.title} />
      <div><label className="label" htmlFor="timeZone">Timezone</label><select className="input" id="timeZone" name="timeZone" defaultValue={profile.timeZone ?? ""}><option value="">Use my browser&apos;s timezone</option>{zones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}</select></div>
      <div><label className="label" htmlFor="avatarColor">Avatar initials color</label><select className="input" id="avatarColor" name="avatarColor" defaultValue={profile.avatarColor}>{AVATAR_COLORS.map((color) => <option key={color} value={color}>{color[0].toUpperCase() + color.slice(1)}</option>)}</select></div>
      <SubmitButton>Save profile</SubmitButton>
    </ActionForm>
    <ActionForm action={changeEmailAction} resetKey={profile.email} className="card space-y-4">
      <h2 className="card-title">Email address</h2>
      <Field label="New email" name="email" type="email" required defaultValue={profile.email} autoComplete="email" />
      <Field label="Current password" name="currentPassword" type="password" required autoComplete="current-password" />
      {profile.pendingEmail && <p className="muted text-sm">Confirmation pending for {profile.pendingEmail}.</p>}
      <SubmitButton>Change email</SubmitButton>
    </ActionForm>
  </div>;
}
