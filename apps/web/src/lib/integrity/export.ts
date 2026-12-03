import { asc, eq, inArray } from "drizzle-orm";
import {
  candidateDocumentFingerprints,
  candidateTextFingerprints,
  candidateEmailVerifications,
  integrityCheckRuns,
  integrityFindingEvidence,
  integrityFindings,
  integrityReviews,
  integritySubmissionEvents,
  jobs,
  users,
} from "@pennyats/db";
import { db } from "../db";
import { asSystem } from "../db-context";

/**
 * Everything the integrity checks stored about one candidate, for their data access export.
 * Read as the system, like the other sensitive tables in `exportCandidate`: callers have already
 * checked `privacy.export`, and an access request must be complete.
 *
 * Other people are not exposed: evidence is reduced to a count of related records, never their
 * ids or names, and matched values appear only as the short hash that is stored.
 */
export async function exportIntegrity(candidateId: string) {
  return asSystem(async () => {
    const [runs, findings, fingerprints, events, verifications, textPrints] = await Promise.all([
      db().select().from(integrityCheckRuns).where(eq(integrityCheckRuns.candidateId, candidateId)).orderBy(asc(integrityCheckRuns.startedAt)),
      db().select().from(integrityFindings).where(eq(integrityFindings.candidateId, candidateId)).orderBy(asc(integrityFindings.firstSeenAt)),
      db().select().from(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, candidateId)),
      db()
        .select({ job: jobs.title, ipHash: integritySubmissionEvents.ipHash, createdAt: integritySubmissionEvents.createdAt })
        .from(integritySubmissionEvents)
        .innerJoin(jobs, eq(jobs.id, integritySubmissionEvents.jobId))
        .where(eq(integritySubmissionEvents.candidateId, candidateId))
        .orderBy(asc(integritySubmissionEvents.createdAt)),
      // The token hash is left out: it is a credential, not information about the person.
      db()
        .select({
          email: candidateEmailVerifications.email,
          createdAt: candidateEmailVerifications.createdAt,
          expiresAt: candidateEmailVerifications.expiresAt,
          verifiedAt: candidateEmailVerifications.verifiedAt,
        })
        .from(candidateEmailVerifications)
        .where(eq(candidateEmailVerifications.candidateId, candidateId))
        .orderBy(asc(candidateEmailVerifications.createdAt)),
      db()
        .select({ kind: candidateTextFingerprints.kind, value: candidateTextFingerprints.value, createdAt: candidateTextFingerprints.createdAt })
        .from(candidateTextFingerprints)
        .where(eq(candidateTextFingerprints.candidateId, candidateId))
        .orderBy(asc(candidateTextFingerprints.kind), asc(candidateTextFingerprints.value)),
    ]);
    const ids = findings.map((f) => f.id);
    const [evidence, reviews] = ids.length
      ? await Promise.all([
          db().select().from(integrityFindingEvidence).where(inArray(integrityFindingEvidence.findingId, ids)),
          db()
            .select({
              findingId: integrityReviews.findingId,
              action: integrityReviews.action,
              note: integrityReviews.note,
              reviewer: users.name,
              createdAt: integrityReviews.createdAt,
            })
            .from(integrityReviews)
            .leftJoin(users, eq(users.id, integrityReviews.reviewerId))
            .where(inArray(integrityReviews.findingId, ids))
            .orderBy(asc(integrityReviews.createdAt)),
        ])
      : [[], []];

    return {
      note: "Integrity observations are prompts for a person to look, not conclusions about you.",
      checkRuns: runs.map(({ id: _id, candidateId: _c, applicationId: _a, ...r }) => r),
      findings: findings.map(({ id, key: _key, candidateId: _c, applicationId: _a, ...f }) => ({
        ...f,
        relatedRecords: evidence.filter((e) => e.findingId === id).length,
        matchedValueHashes: [...new Set(evidence.filter((e) => e.findingId === id).map((e) => `${e.kind}:${e.valueHash}`))],
        reviews: reviews.filter((r) => r.findingId === id).map(({ findingId: _f, ...r }) => r),
      })),
      documentFingerprints: fingerprints.map(({ id: _id, candidateId: _c, ...f }) => f),
      submissionEvents: events,
      emailVerifications: verifications,
      // Short hashes of the resume text, used to find the same or similar text on other records.
      resumeTextFingerprints: textPrints,
    };
  });
}
