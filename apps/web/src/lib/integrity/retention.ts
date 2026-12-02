import { lt } from "drizzle-orm";
import { auditLog, integritySubmissionEvents } from "@pennyats/db";
import { db } from "../db";
import { asSystem } from "../db-context";

/** How long submission events are kept. Short on purpose: they exist for volume checks only. */
export const SUBMISSION_EVENT_RETENTION_DAYS = 90;

export function submissionEventCutoff(now: Date = new Date(), days: number = SUBMISSION_EVENT_RETENTION_DAYS): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** Delete submission events past retention. Safe to run daily next to `pnpm privacy:purge`. */
export async function purgeExpiredSubmissionEvents(
  now: Date = new Date(),
  days: number = SUBMISSION_EVENT_RETENTION_DAYS,
): Promise<number> {
  const cutoff = submissionEventCutoff(now, days);
  return asSystem(() =>
    db().transaction(async (tx) => {
      const removed = await tx
        .delete(integritySubmissionEvents)
        .where(lt(integritySubmissionEvents.createdAt, cutoff))
        .returning({ id: integritySubmissionEvents.id });
      if (removed.length > 0) {
        await tx.insert(auditLog).values({
          action: "integrity_events_purged",
          actorId: null,
          actorType: "system",
          data: { count: removed.length, retentionDays: days },
        });
      }
      return removed.length;
    }),
  );
}
