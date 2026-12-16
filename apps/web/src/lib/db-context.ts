/**
 * Who the database should treat as the acting user (#119). Read by the RLS client in
 * `lib/db.ts` before every statement.
 *
 * - Pages (Server Components): `getCurrentUser()` binds the signed-in user to the request
 *   (React's per-request cache).
 * - Server actions: wrap the body in `withRequestScope(...)`; `requireUser()` then binds the user into
 *   it (`React.cache` does not persist across calls outside a Server Component render, #379).
 *   `withActor(user, ...)` also works when the user is already known.
 * - API routes: `apiHandler` opens a request scope and binds the key's user.
 * - Anything without a user (careers page, booking links, background jobs) runs as "system".
 * - `withScorecardFacts` and `asSystem` widen access for one block of code, on purpose.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";
import type { RlsSettings } from "@pennyats/db";
import { can, type Actor } from "./permissions";

type Ctx = { actor: { id: string; flags: string[] } | null; extra: string[]; system: boolean };

// Kept on globalThis because a production build can load this module more than once (instrumentation,
// route handlers, server components, and shared chunks each get their own copy). `lib/db.ts` caches
// one client for the process, so every copy has to read and write the same AsyncLocalStorage and
// React.cache key, or a user bound in one copy is invisible to the client built by another.
// Keying the holder map by `cache` ensures chunks sharing Next's vendored `react-rsc` share one
// holder while a non-RSC React runtime's no-op `cache` cannot poison the RSC entry.
type RequestHolder = () => { actor: Ctx["actor"] };
const globalForStorage = globalThis as unknown as {
  pennyatsRlsStorage?: AsyncLocalStorage<Ctx>;
  pennyatsRlsRequestHolders?: WeakMap<typeof cache, RequestHolder>;
};
const storage = (globalForStorage.pennyatsRlsStorage ??= new AsyncLocalStorage<Ctx>());
const requestHolders = (globalForStorage.pennyatsRlsRequestHolders ??= new WeakMap());

/** One mutable holder per request in server components; a fresh one elsewhere. */
let cachedRequestHolder = requestHolders.get(cache);
if (!cachedRequestHolder) {
  cachedRequestHolder = cache((): { actor: Ctx["actor"] } => ({ actor: null }));
  requestHolders.set(cache, cachedRequestHolder);
}
const requestHolder = cachedRequestHolder;

function holder(): { actor: Ctx["actor"] } | null {
  try {
    return requestHolder();
  } catch {
    return null;
  }
}

/** The role-based flags the policies read. Team roles are looked up in the database. */
export function actorFlags(user: Actor & { id: string }): Ctx["actor"] {
  const flags: string[] = [];
  if (can(user, "settings.manage")) flags.push("workflow_manage");
  if (can(user, "jobs.view_all")) flags.push("view_all_jobs");
  if (can(user, "jobs.view_confidential")) flags.push("view_confidential");
  if (can(user, "scorecards.view_all")) flags.push("view_all_scorecards");
  if (can(user, "notes.phone_screen.read")) flags.push("phone_screen_read");
  if (can(user, "privacy.export") || can(user, "privacy.delete")) flags.push("privacy_requests");
  // Candidate integrity (#215): the integrity_* policies read these on top of candidate visibility.
  if (can(user, "integrity.view")) flags.push("integrity_view");
  if (can(user, "integrity.review")) flags.push("integrity_review");
  // Hires (#268): the hires policies read these on top of job visibility.
  if (can(user, "onboarding.view")) flags.push("onboarding_view");
  if (can(user, "onboarding.manage_hires")) flags.push("onboarding_manage");
  if (can(user, "applications.hire")) flags.push("hire_applications");
  if (can(user, "applications.move")) flags.push("move_applications");
  return { id: user.id, flags };
}

/** Called once the request's user is known. */
export function bindActor(user: Actor & { id: string }): void {
  const actor = actorFlags(user);
  const store = storage.getStore();
  if (store) store.actor = actor;
  const h = holder();
  if (h) h.actor = actor;
}

/** Run `fn` as this user, for code paths outside React's request scope (API routes). */
export function withActor<T>(user: Actor & { id: string }, fn: () => Promise<T>): Promise<T> {
  return storage.run({ actor: actorFlags(user), extra: [], system: false }, async () => await fn());
}

function current(): Ctx {
  const store = storage.getStore();
  const actor = store ? store.actor : (holder()?.actor ?? null);
  return { actor, extra: store?.extra ?? [], system: store?.system ?? false };
}

/**
 * Let the queries in `fn` count other people's scorecards (who submitted, recommendations)
 * without changing who may read them elsewhere. Only for counts and aggregates, never to
 * show content.
 */
export function withScorecardFacts<T>(fn: () => Promise<T>): Promise<T> {
  const c = current();
  // Await inside the scope: callers often return an unexecuted drizzle query (a thenable), which
  // would otherwise run after the scope has closed and lose the flag.
  return storage.run({ ...c, extra: [...c.extra, "scorecard_facts"] }, async () => await fn());
}

/** Run `fn` with no acting user, after the caller has checked permissions (workspace import). */
export function asSystem<T>(fn: () => Promise<T>): Promise<T> {
  return storage.run({ actor: null, extra: [], system: true }, async () => await fn());
}

export function rlsSettings(): RlsSettings {
  const c = current();
  if (!c.actor || c.system) return { actorId: null, flags: ["system", ...c.extra] };
  return { actorId: c.actor.id, flags: [...c.actor.flags, ...c.extra] };
}

/** A fresh scope for one request outside React's (API route handlers); `bindActor` fills it in. */
export function withRequestScope<T>(fn: () => Promise<T>): Promise<T> {
  return storage.run({ actor: null, extra: [], system: false }, async () => await fn());
}
