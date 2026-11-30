export type Readiness = { ok: boolean; checks: { database: boolean; storage: boolean } };

/** Return only component availability, never errors, URLs, paths, or credentials. */
export async function checkReadiness(deps: {
  database: () => Promise<unknown>;
  storage: () => Promise<unknown>;
}): Promise<Readiness> {
  const [database, storage] = await Promise.allSettled([deps.database(), deps.storage()]);
  const checks = { database: database.status === "fulfilled", storage: storage.status === "fulfilled" };
  return { ok: checks.database && checks.storage, checks };
}
