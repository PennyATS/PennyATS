import Link from "next/link";
import { and, count, eq, isNull } from "drizzle-orm";
import { userMfa, userRecoveryCodes } from "@pennyats/db";
import { currentSessionReauthenticatedAt, requireUser } from "@/lib/auth";
import { daysUntil, passwordHint } from "@/lib/account-security";
import { getAccountSecurityPolicy } from "@/lib/account-security-data";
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
  const user = await requireUser(undefined, { allowMfaEnrollment: true });
  const policy = await getAccountSecurityPolicy();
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

  // Two-factor enforcement (#234): this page is where people are sent to enroll, so say why.
  const required = status !== "enabled" ? user.mfaEnrollment : null;
  const deadline = required?.deadline ? new Date(required.deadline) : null;

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Account security</h1>
      {required && (
        <div role="alert" className="card mt-4 border-[var(--accent)]">
          <p className="font-medium">Your workspace requires two-factor sign-in</p>
          <p className="muted mt-1 text-sm">
            {required.overdue
              ? "The grace period is over, so set up an authenticator app below to keep using PennyATS. It takes about a minute. Your work is safe and nothing has been locked."
              : deadline
                ? `Set up an authenticator app below within ${daysUntil(deadline, new Date())} day${daysUntil(deadline, new Date()) === 1 ? "" : "s"}. After that, setting it up will be required before you can continue.`
                : "Set up an authenticator app below."}
          </p>
        </div>
      )}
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
        <p className="muted text-sm">Use {passwordHint(policy)}. A few unrelated words in a row works well, and there are no rules about symbols or capitals.</p>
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
