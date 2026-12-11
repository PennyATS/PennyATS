"use client";

import { useActionState } from "react";
import { Field, SubmitButton, type FormAction } from "@/components/form";
import { useResumePrefill } from "@/components/use-resume-prefill";

export function AddCandidateForm({
  action,
  jobTitle,
}: {
  action: FormAction;
  jobTitle: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const prefill = useResumePrefill("/api/resumes/parse");

  return (
    <form action={formAction} onSubmit={prefill.cancelPrefill} className="card space-y-4">
      <div>
        <label className="label" htmlFor="resume">
          Resume
        </label>
        <input
          id="resume"
          name="resume"
          type="file"
          accept=".pdf,.doc,.docx,.txt,.rtf"
          className="text-sm"
          onChange={(e) => void prefill.parseFile(e.currentTarget.files?.[0] ?? null)}
        />
        <p className="muted mt-1 text-xs">
          PDF, DOCX, and TXT resumes extract searchable text locally and prefill empty fields below without overwriting what you typed.
        </p>
        {prefill.notice.kind !== "idle" && (
          <p
            role="status"
            aria-live="polite"
            className={
              prefill.notice.kind === "warning"
                ? "error mt-2 rounded-md border border-[var(--error-border)] bg-[var(--error-bg)] px-3 py-2 text-xs"
                : "muted mt-2 text-xs"
            }
          >
            {prefill.notice.text}
          </p>
        )}
      </div>

      <Field
        label="Full name"
        name="fullName"
        value={prefill.values.fullName}
        onChange={(e) => prefill.updateField("fullName", e.target.value)}
        required
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Email"
          name="email"
          type="email"
          value={prefill.values.email}
          onChange={(e) => prefill.updateField("email", e.target.value)}
        />
        <Field
          label="Phone"
          name="phone"
          type="tel"
          value={prefill.values.phone}
          onChange={(e) => prefill.updateField("phone", e.target.value)}
        />
        <Field
          label="LinkedIn URL"
          name="linkedinUrl"
          type="url"
          value={prefill.values.linkedinUrl}
          onChange={(e) => prefill.updateField("linkedinUrl", e.target.value)}
        />
        <Field label="Location" name="location" />
      </div>
      <Field label="Source" name="source" placeholder="e.g. Referral, LinkedIn, Event" />

      {state?.error && (
        <p role="alert" className="error text-sm">
          {state.error}
        </p>
      )}
      {state?.message && (
        <p role="status" className="text-sm">
          {state.message}
        </p>
      )}

      <SubmitButton>Add to {jobTitle}</SubmitButton>
    </form>
  );
}
