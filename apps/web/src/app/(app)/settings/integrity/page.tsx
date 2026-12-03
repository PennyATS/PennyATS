import { ActionForm, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { getEmailVerificationSettings } from "@/lib/email-verification";
import { getIntegrityConfig } from "@/lib/integrity";
import { fieldName, ruleSettingsRows } from "@/lib/integrity/settings-form";
import { smtpConfigured } from "@/lib/smtp";
import { saveEmailVerificationAction, saveIntegrityRulesAction } from "./actions";

const SEVERITY_LABEL = { info: "Info", needs_review: "Needs review" } as const;

export default async function IntegritySettingsPage() {
  await requireUser("integrity.configure");
  const [config, email] = await Promise.all([getIntegrityConfig(), getEmailVerificationSettings()]);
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

      <h2 className="mt-10 text-lg font-semibold">Email confirmation</h2>
      <p className="muted mt-1 max-w-2xl text-sm">
        A candidate can be sent a one-time link that confirms the email address is theirs. An unconfirmed address is a
        neutral status, never an observation. Reviewers can send a link from a candidate&apos;s profile.
      </p>
      {!smtp && (
        <p className="card mt-3 max-w-2xl text-sm">Email is not set up, so no links can be sent. Configure SMTP on the Email settings page first.</p>
      )}
      <ActionForm resetKey={String(email.sendOnApply)} action={saveEmailVerificationAction} className="card mt-3 max-w-2xl space-y-4">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="sendOnApply" defaultChecked={email.sendOnApply} className="mt-1" />
          <span>
            <span className="font-medium">Send a confirmation link after each new application</span>
            <span className="muted block">Off by default. Only new candidate records get one; a link is never sent twice within 10 minutes.</span>
          </span>
        </label>
        <SubmitButton>Save email confirmation</SubmitButton>
      </ActionForm>
    </>
  );
}
