"use client";

import { useActionState } from "react";
import { agencyLoginAction, type AgencyAuthState } from "../actions";

const EMPTY: AgencyAuthState = {};

export function AgencyLoginForm() {
  const [state, action] = useActionState(agencyLoginAction, EMPTY);
  return (
    <form action={action} className="space-y-4">
      <label className="block text-sm">
        <span className="block font-medium text-zinc-700">Email</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="username"
          className="mt-1 w-full rounded border border-zinc-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="block text-sm">
        <span className="block font-medium text-zinc-700">Password</span>
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className="mt-1 w-full rounded border border-zinc-300 px-3 py-2 text-sm"
        />
      </label>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button type="submit" className="w-full rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
        Sign in to agency portal
      </button>
    </form>
  );
}
