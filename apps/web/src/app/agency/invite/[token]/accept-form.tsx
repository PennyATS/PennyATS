"use client";

import { useActionState } from "react";
import { agencyAcceptInviteAction, type AgencyAuthState } from "../../actions";

const EMPTY: AgencyAuthState = {};

export function AgencyAcceptInviteForm({
  token,
  defaultName,
}: {
  token: string;
  defaultName: string | null;
}) {
  const [state, action] = useActionState(agencyAcceptInviteAction, EMPTY);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      <label className="block text-sm">
        <span className="block font-medium text-zinc-700">Your name</span>
        <input
          name="name"
          defaultValue={defaultName ?? ""}
          maxLength={120}
          className="mt-1 w-full rounded border border-zinc-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="block text-sm">
        <span className="block font-medium text-zinc-700">Choose a password</span>
        <input
          name="password"
          type="password"
          required
          minLength={10}
          autoComplete="new-password"
          className="mt-1 w-full rounded border border-zinc-300 px-3 py-2 text-sm"
        />
      </label>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button type="submit" className="w-full rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
        Activate agency account
      </button>
    </form>
  );
}
