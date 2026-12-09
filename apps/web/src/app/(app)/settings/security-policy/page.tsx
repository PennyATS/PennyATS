import { ActionForm, SubmitButton } from "@/components/form";
import { daysUntil, LIMITS, mfaDeadline, mfaEnforcementSuspended } from "@/lib/account-security";
import { getStoredAccountSecurityPolicy, loadMfaCoverage } from "@/lib/account-security-data";
import { requireUser } from "@/lib/auth";
import { isDemoMode } from "@/lib/demo";
import { listRoles } from "@/lib/roles";
import { saveSecurityPolicyAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function SecurityPolicyPage() {
  const user = await requireUser("settings.manage");
  const [policy, roles] = await Promise.all([getStoredAccountSecurityPolicy(), listRoles()]);
  const coverage = await loadMfaCoverage(user, policy);
  const missing = coverage.filter((r) => !r.enrolled);
  const deadline = mfaDeadline(policy);
  const now = new Date();
  const suspended = mfaEnforcementSuspended();

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Security policy</h1>
      <p className="muted mt-1 text-sm">
        Password rules, how long people stay signed in, and who must use two-factor sign-in. API keys are not affected by session
        timeouts or two-factor requirements.
      </p>
      {isDemoMode() && <p className="muted mt-3 text-sm">These settings are read only on the public demo.</p>}
      {suspended && !isDemoMode() && (
        <p role="note" className="card mt-4 text-sm">
          Two-factor enforcement is switched off for this server (<code>PENNYATS_MFA_ENFORCEMENT=off</code>), so nobody is being prompted whatever is saved below.
        </p>
      )}

      <ActionForm resetKey={JSON.stringify(policy)} action={saveSecurityPolicyAction} className="mt-6 space-y-6">
        <fieldset className="card space-y-3">
          <legend className="card-title">Passwords</legend>
          <p className="muted text-sm">
            Applies when someone sets a password: first-run setup, accepting an invite, resetting, and changing it. Existing passwords are
            not checked, and signing in never asks for a new one. There are no rules about symbols or capitals, because they push people toward
            predictable passwords.
          </p>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Minimum length</span>
            <input type="number" name="passwordMinLength" defaultValue={policy.passwordMinLength} min={LIMITS.passwordMinLength.min} max={LIMITS.passwordMinLength.max} step={1} required className="input w-32" />
            <span className="muted text-xs">{LIMITS.passwordMinLength.min} to {LIMITS.passwordMinLength.max} characters. Default {LIMITS.passwordMinLength.default}.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="blockCommonPasswords" defaultChecked={policy.blockCommonPasswords} className="mt-1" />
            <span>
              <span className="font-medium">Refuse common passwords</span>
              <span className="muted block">Blocks the most used passwords and their usual variations, runs like 12345678, and a bare name or email name.</span>
            </span>
          </label>
        </fieldset>

        <fieldset className="card space-y-3">
          <legend className="card-title">Sessions</legend>
          <p className="muted text-sm">Checked on every request. Shortening a limit signs out people who are already past it.</p>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Sign out after (hours)</span>
            <input type="number" name="sessionAbsoluteHours" defaultValue={policy.sessionAbsoluteHours} min={LIMITS.sessionAbsoluteHours.min} max={LIMITS.sessionAbsoluteHours.max} step={1} required className="input w-32" />
            <span className="muted text-xs">However active they are. {LIMITS.sessionAbsoluteHours.min} to {LIMITS.sessionAbsoluteHours.max} hours. Default {LIMITS.sessionAbsoluteHours.default} (30 days).</span>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Sign out after being idle (minutes)</span>
            <input type="number" name="sessionIdleMinutes" defaultValue={policy.sessionIdleMinutes ?? ""} min={LIMITS.sessionIdleMinutes.min} max={LIMITS.sessionIdleMinutes.max} step={1} className="input w-32" />
            <span className="muted text-xs">Leave empty for no idle timeout. {LIMITS.sessionIdleMinutes.min} to {LIMITS.sessionIdleMinutes.max} minutes.</span>
          </label>
        </fieldset>

        <fieldset className="card space-y-3">
          <legend className="card-title">Two-factor sign-in</legend>
          <p className="muted text-sm">
            People who are required to use it and have not set it up keep working during the grace period, with a reminder. After it, they are sent
            to set it up before anything else. Nobody is locked out. You must set up two-factor sign-in on your own account before you can require it.
          </p>
          <div className="space-y-1 text-sm" role="radiogroup" aria-label="Who must use two-factor sign-in">
            {([
              ["off", "Optional for everyone"],
              ["all", "Required for everyone"],
              ["roles", "Required for the roles I choose"],
            ] as const).map(([value, label]) => (
              <label key={value} className="flex items-center gap-2">
                <input type="radio" name="mfaMode" value={value} defaultChecked={policy.mfaMode === value} />
                {label}
              </label>
            ))}
          </div>
          <div className="pl-6 text-sm">
            <p className="muted mb-1 text-xs">Roles, when you choose some:</p>
            <div className="grid gap-1 sm:grid-cols-2">
              {roles.map((role) => (
                <label key={role.key} className="flex items-center gap-2">
                  <input type="checkbox" name={`mfaRole:${role.key}`} defaultChecked={policy.mfaRoleKeys.includes(role.key)} />
                  {role.name}
                </label>
              ))}
            </div>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Grace period (days)</span>
            <input type="number" name="mfaGraceDays" defaultValue={policy.mfaGraceDays} min={LIMITS.mfaGraceDays.min} max={LIMITS.mfaGraceDays.max} step={1} required className="input w-32" />
            <span className="muted text-xs">Counted from when you change who is required. {LIMITS.mfaGraceDays.min} sends people to set it up on their next page. Default {LIMITS.mfaGraceDays.default}.</span>
          </label>
        </fieldset>

        <SubmitButton>Save security policy</SubmitButton>
      </ActionForm>

      {policy.mfaMode !== "off" && (
        <section className="mt-10" aria-labelledby="mfa-coverage">
          <h2 id="mfa-coverage" className="text-lg font-semibold">Who has set it up</h2>
          <p className="muted mt-1 text-sm">
            {coverage.length - missing.length} of {coverage.length} required people have set up two-factor sign-in.
            {deadline
              ? deadline.getTime() > now.getTime()
                ? ` The grace period ends in ${daysUntil(deadline, now)} day${daysUntil(deadline, now) === 1 ? "" : "s"}.`
                : " The grace period is over: anyone below is sent to set it up on their next page."
              : ""}
          </p>
          {missing.length > 0 && (
            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th scope="col" className="py-1 font-medium">Name</th>
                  <th scope="col" className="py-1 font-medium">Email</th>
                  <th scope="col" className="py-1 font-medium">Role</th>
                </tr>
              </thead>
              <tbody>
                {missing.map((row) => (
                  <tr key={row.id}>
                    <td className="py-1">{row.name}</td>
                    <td className="py-1">{row.email}</td>
                    <td className="py-1">{row.roleName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
