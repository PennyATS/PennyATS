import { ActionForm, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { getEmailVerificationSettings } from "@/lib/email-verification";
import { getIntegrityConfig } from "@/lib/integrity";
import { accessField, defaultIntegrityAccess, INTEGRITY_ACCESS_ROLES } from "@/lib/integrity-access";
import { getIntegrityAccess } from "@/lib/integrity-access-data";
import { roleName } from "@/lib/permissions";
import { fieldName, ruleSettingsRows } from "@/lib/integrity/settings-form";
import { smtpConfigured } from "@/lib/smtp";
import { saveEmailVerificationAction, saveIntegrityAccessAction, saveIntegrityRulesAction } from "./actions";

const SEVERITY_LABEL = { info: "Info", needs_review: "Needs review" } as const;

export default async function IntegritySettingsPage() {
  await requireUser("integrity.configure");
  const [config, email, storedAccess] = await Promise.all([getIntegrityConfig(), getEmailVerificationSettings(), getIntegrityAccess()]);
  const access = storedAccess ?? defaultIntegrityAccess();
  const rows = ruleSettingsRows(config);
  const smtp = smtpConfigured();

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Integrity</h1>
      <p className="muted mt-1 max-w-2xl text-sm">
        Integrity checks compare a candidate&apos;s details with other records in this workspace and note anything a person may
        want to look at. They are observations, not conclusions: they never reject anyone, move a stage, or contact a
        candidate, and they need no AI key. <a href="https://github.com/PennyATS/PennyATS/blob/main/docs/integrity/checks.md">What each check can and cannot establish</a>.
      </p>

      <h2 className="mt-8 text-lg font-semibold">Checks</h2>
      <ActionForm resetKey={JSON.stringify(config)} action={saveIntegrityRulesAction} className="mt-3 max-w-2xl space-y-4">
        {rows.map((row) => (
          <fieldset key={row.meta.id} className="card space-y-3">
            <legend className="sr-only">{row.meta.title}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name={fieldName.enabled(row.meta.id)} defaultChecked={row.enabled} className="mt-1" />
              <span>
                <span className="font-medium">{row.meta.title}</span>
                <span className="muted block">Shows: {row.meta.canEstablish}</span>
                <span className="muted block">Does not show: {row.meta.cannotEstablish}</span>
              </span>
            </label>
            <div className="flex flex-wrap gap-4 pl-6 text-sm">
              {row.ceilingOptions.length > 1 ? (
                <label className="flex flex-col gap-1">
                  <span className="muted text-xs">Highest level</span>
                  <select name={fieldName.ceiling(row.meta.id)} defaultValue={row.ceiling} className="input">
                    {row.ceilingOptions.map((s) => (
                      <option key={s} value={s}>
                        {SEVERITY_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="muted text-xs">Level: {SEVERITY_LABEL[row.ceiling]}</p>
              )}
              {row.params.map((p) => (
                <label key={p.name} className="flex flex-col gap-1">
                  <span className="muted text-xs">{p.label}</span>
                  <input
                    type="number"
                    name={fieldName.param(row.meta.id, p.name)}
                    defaultValue={p.value}
                    min={p.min}
                    max={p.max}
                    step={1}
                    className="input w-32"
                    aria-describedby={`${row.meta.id}-${p.name}-range`}
                  />
                  <span id={`${row.meta.id}-${p.name}-range`} className="muted text-xs">
                    {p.min} to {p.max}, default {p.default}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <SubmitButton>Save checks</SubmitButton>
      </ActionForm>

      <h2 className="mt-10 text-lg font-semibold">Who can see observations</h2>
      <p className="muted mt-1 max-w-2xl text-sm">
        Admins and Heads of Talent can always see and review observations and change these settings. Everyone else only sees
        observations about candidates they can already see, so a Hiring Manager or Interviewer sees only their own jobs&apos;
        candidates. Reviewing means marking an observation reviewed, resolved, or dismissed, and includes seeing it.
      </p>
      <ActionForm resetKey={JSON.stringify(access)} action={saveIntegrityAccessAction} className="card mt-3 max-w-2xl space-y-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left">
              <th scope="col" className="py-1 font-medium">Role</th>
              <th scope="col" className="py-1 font-medium">See</th>
              <th scope="col" className="py-1 font-medium">Review</th>
            </tr>
          </thead>
          <tbody>
            {INTEGRITY_ACCESS_ROLES.map((role) => (
              <tr key={role}>
                <th scope="row" className="py-1 text-left font-normal">{roleName(role)}</th>
                <td className="py-1">
                  <input type="checkbox" name={accessField(role, "view")} defaultChecked={access[role].view} aria-label={`${roleName(role)} can see observations`} />
                </td>
                <td className="py-1">
                  <input type="checkbox" name={accessField(role, "review")} defaultChecked={access[role].review} aria-label={`${roleName(role)} can review observations`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted text-xs">Executives have no access to individual candidate records, so they are not listed.</p>
        <SubmitButton>Save access</SubmitButton>
      </ActionForm>

      <h2 className="mt-10 text-lg font-semibold">Email confirmation</h2>
      <p className="muted mt-1 max-w-2xl text-sm">
        When this is on, reviewers can send a candidate a one-time link that confirms the email address is theirs. An
        unconfirmed address is a neutral status, never an observation.
      </p>
      {!smtp && (
        <p className="card mt-3 max-w-2xl text-sm">Email is not set up, so no links can be sent. Configure SMTP on the Email settings page first.</p>
      )}
      <ActionForm resetKey={JSON.stringify(email)} action={saveEmailVerificationAction} className="card mt-3 max-w-2xl space-y-4">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={email.enabled} className="mt-1" />
          <span>
            <span className="font-medium">Turn on email confirmation</span>
            <span className="muted block">
              Off by default. While it is off, no confirmation links are sent and the status is not shown. Applying never
              needs a confirmed address.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 pl-6 text-sm">
          <input type="checkbox" name="sendOnApply" defaultChecked={email.sendOnApply} className="mt-1" />
          <span>
            <span className="font-medium">Also send a link automatically after each new application</span>
            <span className="muted block">Only new candidate records get one, and never twice within 10 minutes. Needs email confirmation turned on.</span>
          </span>
        </label>
        <SubmitButton>Save email confirmation</SubmitButton>
      </ActionForm>
    </>
  );
}
