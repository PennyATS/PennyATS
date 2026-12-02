import { inArray } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { db } from "../db";
import { asSystem } from "../db-context";
import { scheduleIntegrityChecks } from "./run";

const CHUNK = 500;
/** An import is one 2 MB CSV at most; this keeps a single request from running checks without end. */
const MAX_CHECKED_PER_IMPORT = 2000;

/**
 * After a CSV import commits: check every imported candidate. The importer reports counts rather
 * than ids, so candidates are found by the (already lowercased) emails it was given. Never
 * throws; a failure for one candidate is recorded as a failed run and the rest continue.
 */
export async function scheduleIntegrityChecksForImport(emails: readonly string[], opts: { actorId: string | null }): Promise<void> {
  try {
    const unique = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, MAX_CHECKED_PER_IMPORT);
    const ids: string[] = [];
    for (let i = 0; i < unique.length; i += CHUNK) {
      const rows = await asSystem(() =>
        db().select({ id: candidates.id }).from(candidates).where(inArray(candidates.email, unique.slice(i, i + CHUNK))),
      );
      ids.push(...rows.map((r) => r.id));
    }
    await scheduleIntegrityChecks(ids, "import", { actorId: opts.actorId });
  } catch {
    // Import already succeeded; integrity checks are best effort and never surface an error here.
  }
}
