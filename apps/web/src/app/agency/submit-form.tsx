"use client";

import { useActionState } from "react";
import { agencySubmitCandidateAction, type AgencySubmitState } from "./actions";

const EMPTY: AgencySubmitState = {};

export function AgencySubmitForm({ jobs }: { jobs: { id: string; title: string }[] }) {
  const [state, action] = useActionState(agencySubmitCandidateAction, EMPTY);

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">Submit a candidate</h2>
        <p className="mt-0.5 text-sm text-zinc-600">Submit a candidate for one of your assigned open jobs.</p>
      </div>
      <form action={action} className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm sm:col-span-2">
          <span className="block font-medium text-zinc-700">Assigned job</span>
          <select name="job_id" required className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm">
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="block font-medium text-zinc-700">Candidate full name</span>
          <input name="full_name" required maxLength={200} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
        </label>
        <label className="block text-sm">
          <span className="block font-medium text-zinc-700">Candidate email</span>
          <input name="email" type="email" required maxLength={254} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
        </label>
        <label className="block text-sm">
          <span className="block font-medium text-zinc-700">Phone (optional)</span>
          <input name="phone" maxLength={40} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
        </label>
        <label className="block text-sm">
          <span className="block font-medium text-zinc-700">Location (optional)</span>
          <input name="location" maxLength={120} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className="block font-medium text-zinc-700">LinkedIn URL (optional)</span>
          <input name="linkedin_url" type="url" maxLength={500} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
        </label>
        <div className="sm:col-span-2">
          <button type="submit" className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800">
            Submit candidate
          </button>
        </div>
      </form>
      {state.error && (
        <p className="text-sm text-red-600" data-testid="agency-submit-error">
          {state.error}
        </p>
      )}
      {state.receipt && (
        <div
          className={`rounded border p-3 text-sm ${
            state.receipt.accepted
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-zinc-300 bg-zinc-50 text-zinc-800"
          }`}
          data-testid="agency-submit-receipt"
        >
          {state.receipt.accepted ? (
            <p>
              Submission accepted. Reference: <code>{state.receipt.submission_id}</code>
            </p>
          ) : (
            <p>{state.receipt.message}</p>
          )}
        </div>
      )}
    </section>
  );
}
