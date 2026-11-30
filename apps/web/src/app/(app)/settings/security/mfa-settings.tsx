"use client";

import { useActionState, useState } from "react";
import { Field, SubmitButton } from "@/components/form";
import {
  cancelMfaEnrollmentAction,
  confirmMfaEnrollmentAction,
  disableMfaAction,
  reauthenticateAction,
  regenerateRecoveryCodesAction,
  startMfaEnrollmentAction,
  type SecurityActionState,
} from "./actions";

export type MfaSettingsProps = {
  status: "disabled" | "pending" | "enabled";
  verifiedAtDisplay: string | null;
  remainingRecoveryCodes: number;
  recentlyReauthenticated: boolean;
  demoMode: boolean;
  pendingSetup: {
    qrDataUrl: string;
    formattedSecret: string;
  } | null;
  keyError: string | null;
};

function newestState(states: SecurityActionState[]): SecurityActionState {
  let latest: SecurityActionState;
  for (const state of states) {
    if (state && (!latest || state.at >= latest.at)) {
      latest = state;
    }
  }
  return latest;
}

export function MfaSettingsClient({
  status,
  verifiedAtDisplay,
  remainingRecoveryCodes,
  recentlyReauthenticated,
  demoMode,
  pendingSetup,
  keyError,
}: MfaSettingsProps) {
  const [reauthState, reauthFormAction] = useActionState(reauthenticateAction, undefined);
  const [startState, startFormAction] = useActionState(startMfaEnrollmentAction, undefined);
  const [cancelState, cancelFormAction] = useActionState(cancelMfaEnrollmentAction, undefined);
  const [confirmState, confirmFormAction] = useActionState(confirmMfaEnrollmentAction, undefined);
  const [regenState, regenFormAction] = useActionState(regenerateRecoveryCodesAction, undefined);
  const [disableState, disableFormAction] = useActionState(disableMfaAction, undefined);

  const [dismissedCodesAt, setDismissedCodesAt] = useState<number>(0);
  const [copiedAt, setCopiedAt] = useState<number>(0);

  const latest = newestState([
    reauthState,
    startState,
    cancelState,
    confirmState,
    regenState,
    disableState,
  ]);
  const codeSource = newestState([confirmState, regenState]);
  const showCodes = Boolean(
    codeSource?.recoveryCodes &&
      codeSource.at > dismissedCodesAt &&
      (!disableState?.message || codeSource.at > disableState.at),
  );

  return (
    <div className="mt-6 space-y-6">
      {demoMode && (
        <div className="inset text-sm">
          Two-factor changes are disabled on the public demo because visitors share its synthetic accounts.
        </div>
      )}

      {latest?.message && (
        <p role="status" className="inset text-sm">
          {latest.message}
        </p>
      )}

      {showCodes && codeSource?.recoveryCodes && (
        <section
          aria-label="Single-use recovery codes"
          className="card space-y-3 border-[var(--accent)]"
        >
          <div>
            <h2 className="text-base font-semibold">Save your recovery codes now</h2>
            <p className="muted mt-1 text-sm">
              Each code works once if you lose access to your authenticator app. Store them in a
              password manager. They are not stored in plaintext and will not be shown again after
              you leave this page. Keep at least two codes if you ever need to sign in and replace a
              lost device.
            </p>
          </div>
          <ul
            data-testid="recovery-codes"
            className="grid grid-cols-2 gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] p-3 font-mono text-sm sm:grid-cols-2"
          >
            {codeSource.recoveryCodes.map((code) => (
              <li key={code} data-testid="recovery-code-item">
                {code}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                const text = codeSource.recoveryCodes?.join("\n") ?? "";
                void navigator.clipboard?.writeText(text).then(() => setCopiedAt(codeSource.at));
              }}
            >
              {copiedAt === codeSource.at ? "Copied" : "Copy recovery codes"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDismissedCodesAt(codeSource.at)}
            >
              I have saved these codes
            </button>
          </div>
        </section>
      )}

      {!recentlyReauthenticated && (
        <form action={reauthFormAction} className="card space-y-4">
          <div>
            <h2 className="text-base font-semibold">Confirm your password</h2>
            <p className="muted mt-1 text-sm">
              Sensitive two-factor changes require confirming your password within the last 10
              minutes.
            </p>
          </div>
          <Field
            id="reauth-password"
            label="Current password"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
          />
          <SubmitButton>Confirm password</SubmitButton>
          {reauthState?.error && reauthState.at === latest?.at && (
            <p role="alert" className="error text-sm">
              {reauthState.error}
            </p>
          )}
        </form>
      )}

      {status === "disabled" && (
        <section className="card space-y-4">
          <div>
            <h2 className="text-base font-semibold">Authenticator app (TOTP)</h2>
            <p className="muted mt-1 text-sm">
              Status: <span className="font-medium text-[var(--text)]">Off</span>. Protect your
              account with a time-based 6-digit code from an authenticator app such as 1Password,
              Bitwarden, Ente Auth, or Google Authenticator.
            </p>
          </div>
          <form action={startFormAction} className="space-y-3">
            <SubmitButton>Start two-factor setup</SubmitButton>
            {startState?.error && startState.at === latest?.at && (
              <p role="alert" className="error text-sm">
                {startState.error}
              </p>
            )}
          </form>
        </section>
      )}

      {status === "pending" && (
        <section className="card space-y-4">
          <div>
            <h2 className="text-base font-semibold">Finish setting up your authenticator app</h2>
            <p className="muted mt-1 text-sm">
              Two-factor sign-in is not active yet. Scan this QR code in your authenticator app (or
              enter the setup key manually), then confirm a 6-digit code below.
            </p>
          </div>

          {keyError && (
            <p role="alert" className="error text-sm">
              {keyError}
            </p>
          )}

          {pendingSetup && (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <img
                src={pendingSetup.qrDataUrl}
                alt="Authenticator app setup QR code"
                width={180}
                height={180}
                className="rounded-md border border-[var(--border)] bg-white p-2"
              />
              <div className="space-y-2 text-sm">
                <p className="font-medium">Manual setup key</p>
                <p className="muted text-xs">
                  Account uses 6 digits, SHA-1, and a 30-second interval.
                </p>
                <code
                  data-testid="totp-setup-key"
                  className="input block w-auto max-w-full select-all overflow-x-auto font-mono text-xs"
                >
                  {pendingSetup.formattedSecret}
                </code>
              </div>
            </div>
          )}

          <form action={confirmFormAction} className="space-y-4">
            <Field
              id="confirm-totp-code"
              label="Authenticator code (6 digits)"
              name="code"
              autoComplete="one-time-code"
              placeholder="123456"
              required
            />
            <SubmitButton>Activate two-factor sign-in</SubmitButton>
            {confirmState?.error && confirmState.at === latest?.at && (
              <p role="alert" className="error text-sm">
                {confirmState.error}
              </p>
            )}
          </form>

          <form action={cancelFormAction} className="space-y-2">
            <SubmitButton variant="secondary">Cancel setup</SubmitButton>
            {cancelState?.error && cancelState.at === latest?.at && (
              <p role="alert" className="error text-sm">
                {cancelState.error}
              </p>
            )}
          </form>
        </section>
      )}

      {status === "enabled" && (
        <>
          <section className="card space-y-2">
            <h2 className="text-base font-semibold">Authenticator app (TOTP)</h2>
            <p className="muted text-sm">
              Status: <span className="font-medium text-[var(--text)]">Enabled</span>
              {verifiedAtDisplay ? ` since ${verifiedAtDisplay}` : ""}.
            </p>
            <p className="muted text-sm" data-testid="recovery-codes-remaining">
              Unused recovery codes remaining: {remainingRecoveryCodes}
            </p>
          </section>

          <form action={regenFormAction} className="card space-y-4">
            <div>
              <h2 className="text-base font-semibold">Regenerate recovery codes</h2>
              <p className="muted mt-1 text-sm">
                Create 10 new single-use recovery codes and invalidate all earlier recovery codes.
                Requires a recent password confirmation and a current authenticator or recovery
                code.
              </p>
            </div>
            <Field
              id="regen-factor-code"
              label="Current authenticator or recovery code"
              name="code"
              autoComplete="one-time-code"
              placeholder="123456 or ABCDE-FGHJK"
              required
            />
            <SubmitButton variant="secondary">Regenerate recovery codes</SubmitButton>
            {regenState?.error && regenState.at === latest?.at && (
              <p role="alert" className="error text-sm">
                {regenState.error}
              </p>
            )}
          </form>

          <form action={disableFormAction} className="card space-y-4">
            <div>
              <h2 className="text-base font-semibold">Turn off two-factor sign-in</h2>
              <p className="muted mt-1 text-sm">
                Removes your authenticator secret and invalidates remaining recovery codes. Requires
                a recent password confirmation and a current authenticator or recovery code.
              </p>
            </div>
            <Field
              id="disable-factor-code"
              label="Current authenticator or recovery code"
              name="code"
              autoComplete="one-time-code"
              placeholder="123456 or ABCDE-FGHJK"
              required
            />
            <SubmitButton variant="secondary">Turn off two-factor sign-in</SubmitButton>
            {disableState?.error && disableState.at === latest?.at && (
              <p role="alert" className="error text-sm">
                {disableState.error}
              </p>
            )}
          </form>
        </>
      )}
    </div>
  );
}
