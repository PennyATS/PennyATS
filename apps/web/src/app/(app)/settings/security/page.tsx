import Link from "next/link";
import { and, count, eq, isNull } from "drizzle-orm";
import { userMfa, userRecoveryCodes } from "@pennyats/db";
import { currentSessionReauthenticatedAt, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { isDemoMode } from "@/lib/demo";
import {
  formatTotpSecret,
  isRecentlyReauthenticated,
  openMfaSecret,
  totpProvisioningUri,
  totpQrDataUrl,
} from "@/lib/mfa";
import { MfaSettingsClient } from "./mfa-settings";
import { ActionForm, Field, SubmitButton } from "@/components/form";
import { changePasswordAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

function displayDate(value: Date): string {
  return `${value.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

export default async function AccountSecurityPage() {
  const user = await requireUser();
  const [mfaRow, reauthenticatedAt] = await Promise.all([
    db()
      .select({
        secretEncrypted: userMfa.secretEncrypted,
        verifiedAt: userMfa.verifiedAt,
      })
      .from(userMfa)
      .where(eq(userMfa.userId, user.id))
      .then((rows) => rows[0] ?? null),
    currentSessionReauthenticatedAt(),
  ]);

  const status: "disabled" | "pending" | "enabled" = !mfaRow
    ? "disabled"
    : mfaRow.verifiedAt
      ? "enabled"
      : "pending";

  let remainingRecoveryCodes = 0;
  if (status === "enabled") {
    const [{ remaining }] = await db()
      .select({ remaining: count() })
      .from(userRecoveryCodes)
      .where(and(eq(userRecoveryCodes.userId, user.id), isNull(userRecoveryCodes.usedAt)));
    remainingRecoveryCodes = remaining;
  }

  let pendingSetup: { qrDataUrl: string; formattedSecret: string } | null = null;
  let keyError: string | null = null;
  if (status === "pending" && mfaRow) {
    try {
      const rawSecret = openMfaSecret(mfaRow.secretEncrypted, user.id);
      const uri = totpProvisioningUri(user.email, rawSecret);
      pendingSetup = {
        qrDataUrl: await totpQrDataUrl(uri),
        formattedSecret: formatTotpSecret(rawSecret),
      };
    } catch {
      keyError = "Unable to read the pending setup key. Cancel setup and start again.";
    }
  }

  const recentlyReauthenticated = Boolean(
    reauthenticatedAt && isRecentlyReauthenticated(reauthenticatedAt),
  );

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Account security</h1>
      <p className="muted mt-2 text-sm">
        Set up optional authenticator-app two-factor sign-in and single-use recovery codes. Review
        or end signed-in browsers on{" "}
        <Link href="/settings/sessions" className="font-medium text-[var(--accent)] hover:underline">
          Active sessions
        </Link>
        .
      </p>
      <ActionForm action={changePasswordAction} resetKey={user.id} className="card mt-6 space-y-4">
        <h2 className="card-title">Change password</h2>
        <Field label="Current password" name="currentPassword" type="password" required autoComplete="current-password" />
        <Field label="New password" name="password" type="password" required autoComplete="new-password" />
        <Field label="Confirm new password" name="confirm" type="password" required autoComplete="new-password" />
        <SubmitButton>Change password</SubmitButton>
      </ActionForm>
      <p className="muted mt-2 text-sm">Your name, timezone, and email are on your <Link href="/settings/profile" className="link">Profile</Link>.</p>
      <MfaSettingsClient
        status={status}
        verifiedAtDisplay={mfaRow?.verifiedAt ? displayDate(mfaRow.verifiedAt) : null}
        remainingRecoveryCodes={remainingRecoveryCodes}
        recentlyReauthenticated={recentlyReauthenticated}
        demoMode={isDemoMode()}
        pendingSetup={pendingSetup}
        keyError={keyError}
      />
    </div>
  );
}
