"use client";

import { useActionState } from "react";
import type { AgencyAdminDetail } from "@/lib/agency-admin";
import {
  assignJobAction,
  createAgencyAction,
  createAgencyKeyAction,
  inviteRecruiterAction,
  revokeAgencyKeyAction,
  revokeInviteAction,
  revokeJobAction,
  saveOwnershipSettingsAction,
  toggleAgencyActiveAction,
  toggleRecruiterActiveAction,
  updateAgencyAction,
  type ActionState,
} from "./actions";

const EMPTY: ActionState = {};

export function AgencySettingsPanel({
  ownershipDays,
  agencies,
  allJobs,
}: {
  ownershipDays: number;
  agencies: AgencyAdminDetail[];
  allJobs: { id: string; title: string; status: string; confidential: boolean }[];
}) {
  const [settingsState, settingsFormAction] = useActionState(saveOwnershipSettingsAction, EMPTY);
  const [createState, createFormAction] = useActionState(createAgencyAction, EMPTY);

  return (
    <div className="space-y-8">
      <section className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3">
        <h2 className="text-base font-semibold text-zinc-900">Candidate ownership window</h2>
        <p className="text-sm text-zinc-600">
          How many days an agency retains attribution for a submitted candidate (default 90 days).
        </p>
        <form action={settingsFormAction} className="flex flex-wrap items-end gap-3">
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Ownership duration (days)</span>
            <input
              name="ownership_days"
              type="number"
              min={1}
              max={3650}
              defaultValue={ownershipDays}
              required
              className="mt-1 w-32 rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </label>
          <button type="submit" className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800">
            Save duration
          </button>
        </form>
        {settingsState.error && <p className="text-sm text-red-600">{settingsState.error}</p>}
        {settingsState.success && <p className="text-sm text-emerald-700">{settingsState.success}</p>}
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4">
        <h2 className="text-base font-semibold text-zinc-900">Add recruiting agency</h2>
        <form action={createFormAction} className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm sm:col-span-2">
            <span className="block font-medium text-zinc-700">Agency name</span>
            <input name="name" required maxLength={160} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Fee basis (admin-only)</span>
            <select name="fee_basis" defaultValue="" className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm">
              <option value="">None</option>
              <option value="percentage">Percentage (%)</option>
              <option value="flat">Flat amount</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Rate / amount</span>
            <input name="fee_rate" type="number" step="0.01" min="0" className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">ISO currency (flat fees only, e.g. USD)</span>
            <input name="fee_currency" maxLength={3} placeholder="USD" className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm uppercase" />
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Effective date</span>
            <input name="fee_effective_date" type="date" className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="block text-sm sm:col-span-2">
            <span className="block font-medium text-zinc-700">Terms notes (admin-only, never shown to agencies)</span>
            <textarea name="fee_terms" rows={2} maxLength={2000} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800">
              Create agency
            </button>
          </div>
        </form>
        {createState.error && <p className="text-sm text-red-600">{createState.error}</p>}
        {createState.success && <p className="text-sm text-emerald-700">{createState.success}</p>}
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-semibold text-zinc-900">Agencies ({agencies.length})</h2>
        {agencies.length === 0 ? (
          <p className="text-sm text-zinc-500">No recruiting agencies configured yet.</p>
        ) : (
          agencies.map((agency) => <AgencyCard key={agency.id} agency={agency} allJobs={allJobs} />)
        )}
      </section>
    </div>
  );
}

function AgencyCard({
  agency,
  allJobs,
}: {
  agency: AgencyAdminDetail;
  allJobs: { id: string; title: string; status: string; confidential: boolean }[];
}) {
  const [editState, editAction] = useActionState(updateAgencyAction, EMPTY);
  const [inviteState, inviteAction] = useActionState(inviteRecruiterAction, EMPTY);
  const [keyState, keyAction] = useActionState(createAgencyKeyAction, EMPTY);

  const assignedIds = new Set(agency.assigned_jobs.map((j) => j.id));
  const assignableJobs = allJobs.filter((j) => !assignedIds.has(j.id));

  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-5 space-y-5" data-agency-id={agency.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-zinc-900">
            {agency.name}{" "}
            <span className={`ml-2 rounded px-2 py-0.5 text-xs font-medium ${agency.active ? "bg-emerald-100 text-emerald-800" : "bg-zinc-200 text-zinc-700"}`}>
              {agency.active ? "Active" : "Disabled"}
            </span>
          </h3>
          {agency.fee_basis && (
            <p className="text-xs text-zinc-600 mt-0.5">
              Fee: {agency.fee_basis === "percentage" ? `${agency.fee_rate}%` : `${agency.fee_currency} ${agency.fee_rate}`}
              {agency.fee_effective_date ? ` (effective ${agency.fee_effective_date})` : ""}
            </p>
          )}
        </div>
        <form action={toggleAgencyActiveAction}>
          <input type="hidden" name="agency_id" value={agency.id} />
          <input type="hidden" name="active" value={agency.active ? "false" : "true"} />
          <button
            type="submit"
            className="rounded border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            {agency.active ? "Disable agency" : "Re-enable agency"}
          </button>
        </form>
      </div>

      <details className="rounded border border-zinc-200 p-3">
        <summary className="cursor-pointer text-sm font-medium text-zinc-800">Edit agency &amp; fee terms</summary>
        <form action={editAction} className="mt-3 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="agency_id" value={agency.id} />
          <label className="block text-sm sm:col-span-2">
            <span className="block font-medium text-zinc-700">Agency name</span>
            <input name="name" defaultValue={agency.name} required maxLength={160} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Fee basis</span>
            <select name="fee_basis" defaultValue={agency.fee_basis ?? ""} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm">
              <option value="">None</option>
              <option value="percentage">Percentage (%)</option>
              <option value="flat">Flat amount</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Rate / amount</span>
            <input name="fee_rate" type="number" step="0.01" defaultValue={agency.fee_rate ?? ""} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">ISO currency</span>
            <input name="fee_currency" maxLength={3} defaultValue={agency.fee_currency ?? ""} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm uppercase" />
          </label>
          <label className="block text-sm">
            <span className="block font-medium text-zinc-700">Effective date</span>
            <input name="fee_effective_date" type="date" defaultValue={agency.fee_effective_date ?? ""} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <label className="block text-sm sm:col-span-2">
            <span className="block font-medium text-zinc-700">Terms notes (admin-only)</span>
            <textarea name="fee_terms" rows={2} defaultValue={agency.fee_terms ?? ""} maxLength={2000} className="mt-1 w-full rounded border border-zinc-300 px-3 py-1.5 text-sm" />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="rounded bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800">
              Save changes
            </button>
          </div>
        </form>
        {editState.error && <p className="mt-2 text-sm text-red-600">{editState.error}</p>}
        {editState.success && <p className="mt-2 text-sm text-emerald-700">{editState.success}</p>}
      </details>

      <div className="space-y-2">
        <h4 className="text-sm font-medium text-zinc-800">Assigned jobs ({agency.assigned_jobs.length})</h4>
        {agency.assigned_jobs.length > 0 && (
          <ul className="divide-y divide-zinc-100 rounded border border-zinc-200">
            {agency.assigned_jobs.map((j) => (
              <li key={j.id} className="flex items-center justify-between px-3 py-2 text-sm">
                <span>
                  {j.title} <span className="text-xs text-zinc-500">({j.status}{j.confidential ? ", confidential" : ""})</span>
                </span>
                <form action={revokeJobAction}>
                  <input type="hidden" name="agency_id" value={agency.id} />
                  <input type="hidden" name="job_id" value={j.id} />
                  <button type="submit" className="text-xs font-medium text-red-600 hover:underline">
                    Revoke
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
        {assignableJobs.length > 0 && (
          <form action={assignJobAction} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="agency_id" value={agency.id} />
            <select name="job_id" className="rounded border border-zinc-300 px-2.5 py-1 text-sm">
              {assignableJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} ({j.status}{j.confidential ? ", confidential" : ""})
                </option>
              ))}
            </select>
            <button type="submit" className="rounded bg-zinc-900 px-3 py-1 text-xs font-medium text-white hover:bg-zinc-800">
              Assign job
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-zinc-800">Recruiters ({agency.recruiters.length})</h4>
        {agency.recruiters.length > 0 && (
          <ul className="divide-y divide-zinc-100 rounded border border-zinc-200">
            {agency.recruiters.map((r) => (
              <li key={r.id} className="space-y-2 px-3 py-2.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-medium text-zinc-900">{r.name || r.email}</span>{" "}
                    <span className="text-xs text-zinc-500">{r.email}</span>{" "}
                    <span className={`rounded px-1.5 py-0.5 text-xs ${r.active ? "bg-emerald-100 text-emerald-800" : "bg-zinc-200 text-zinc-700"}`}>
                      {r.active ? "Active" : "Deactivated"}
                    </span>
                  </div>
                  <form action={toggleRecruiterActiveAction}>
                    <input type="hidden" name="agency_id" value={agency.id} />
                    <input type="hidden" name="recruiter_id" value={r.id} />
                    <input type="hidden" name="active" value={r.active ? "false" : "true"} />
                    <button type="submit" className="text-xs font-medium text-zinc-700 hover:underline">
                      {r.active ? "Deactivate" : "Reactivate"}
                    </button>
                  </form>
                </div>
                <div className="pl-2 space-y-1">
                  {r.keys.map((k) => (
                    <div key={k.id} className="flex items-center justify-between text-xs text-zinc-600">
                      <span>
                        Key <code>pata_{k.prefix}_…</code> ({k.name}) {k.revoked_at ? "— revoked" : ""}
                      </span>
                      {!k.revoked_at && (
                        <form action={revokeAgencyKeyAction}>
                          <input type="hidden" name="agency_id" value={agency.id} />
                          <input type="hidden" name="recruiter_id" value={r.id} />
                          <input type="hidden" name="key_id" value={k.id} />
                          <button type="submit" className="text-red-600 hover:underline">
                            Revoke key
                          </button>
                        </form>
                      )}
                    </div>
                  ))}
                  <form action={keyAction} className="flex flex-wrap items-center gap-2 pt-1">
                    <input type="hidden" name="agency_id" value={agency.id} />
                    <input type="hidden" name="recruiter_id" value={r.id} />
                    <input name="name" placeholder="New API key name" required maxLength={100} className="rounded border border-zinc-300 px-2 py-1 text-xs" />
                    <input name="expires_in_days" type="number" min={1} max={365} placeholder="Days (optional)" className="w-32 rounded border border-zinc-300 px-2 py-1 text-xs" />
                    <button type="submit" className="rounded border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-50">
                      Issue agency key
                    </button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}
        {keyState.error && <p className="text-sm text-red-600">{keyState.error}</p>}
        {keyState.apiKey && (
          <div className="rounded border border-amber-300 bg-amber-50 p-3 text-xs">
            <p className="font-medium text-amber-900">{keyState.success}</p>
            <code className="mt-1 block break-all font-mono text-zinc-900" data-testid="new-agency-api-key">
              {keyState.apiKey}
            </code>
          </div>
        )}

        {agency.pending_invites.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-zinc-600">Pending invites</p>
            <ul className="divide-y divide-zinc-100 rounded border border-zinc-200 text-xs">
              {agency.pending_invites.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between px-3 py-1.5">
                  <span>
                    {inv.email} (expires {inv.expires_at.slice(0, 10)})
                  </span>
                  <form action={revokeInviteAction}>
                    <input type="hidden" name="agency_id" value={agency.id} />
                    <input type="hidden" name="invite_id" value={inv.id} />
                    <button type="submit" className="text-red-600 hover:underline">
                      Revoke invite
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        )}

        <form action={inviteAction} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="agency_id" value={agency.id} />
          <label className="text-xs">
            <span className="block font-medium text-zinc-700">Invite recruiter email</span>
            <input name="email" type="email" required className="mt-1 rounded border border-zinc-300 px-2.5 py-1 text-sm" />
          </label>
          <label className="text-xs">
            <span className="block font-medium text-zinc-700">Name (optional)</span>
            <input name="name" maxLength={120} className="mt-1 rounded border border-zinc-300 px-2.5 py-1 text-sm" />
          </label>
          <button type="submit" className="rounded bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800">
            Create invite link
          </button>
        </form>
        {inviteState.error && <p className="text-sm text-red-600">{inviteState.error}</p>}
        {inviteState.invitePath && (
          <div className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs">
            <p className="font-medium text-emerald-900">{inviteState.success}</p>
            <code className="mt-1 block break-all font-mono text-zinc-900" data-testid="new-agency-invite-path">
              {inviteState.invitePath}
            </code>
          </div>
        )}
      </div>
    </div>
  );
}
