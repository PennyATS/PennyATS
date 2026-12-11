import { sql } from "drizzle-orm";
import type { Db } from "./index";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only pass the external recruiter ID resolved from an authenticated credential. */
export async function listAgencyJobs(db: Db, recruiterId: string) {
  if (!UUID_RE.test(recruiterId)) return [];
  return db.transaction(async (tx) => {
    // Employee policies see neither an employee actor nor a system request. These
    // settings expire on commit or rollback, including on a pooled connection.
    await tx.execute(sql`select
      set_config('pennyats.actor_id', '', true),
      set_config('pennyats.flags', 'agency_recruiter', true),
      set_config('pennyats.agency_recruiter_id', ${recruiterId}, true)`);
    const rows = await tx.execute<{ id: string; title: string }>(
      sql`select id, title from public.pennyats_agency_jobs() order by title, id`,
    );
    return Array.from(rows);
  });
}
