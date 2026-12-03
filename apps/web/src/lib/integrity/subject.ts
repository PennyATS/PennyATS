import { eq } from "drizzle-orm";
import { candidateDocumentFingerprints, candidates } from "@pennyats/db";
import type { IntegritySubject } from "@pennyats/integrity";
import { db } from "../db";

/** A normalized snapshot of one candidate for the rules, or null when the candidate no longer exists. */
export async function loadSubject(candidateId: string, applicationId?: string | null): Promise<IntegritySubject | null> {
  const [row] = await db()
    .select({
      id: candidates.id,
      fullName: candidates.fullName,
      email: candidates.email,
      phone: candidates.phone,
      linkedinUrl: candidates.linkedinUrl,
      resumeText: candidates.resumeText,
    })
    .from(candidates)
    .where(eq(candidates.id, candidateId));
  if (!row) return null;
  const fingerprints = await db()
    .select({ sha256: candidateDocumentFingerprints.sha256 })
    .from(candidateDocumentFingerprints)
    .where(eq(candidateDocumentFingerprints.candidateId, candidateId));
  return {
    candidateId: row.id,
    applicationId: applicationId ?? null,
    fullName: row.fullName,
    email: row.email,
    phone: row.phone,
    profileUrl: row.linkedinUrl,
    documentHashes: fingerprints.map((f) => f.sha256),
    resumeText: row.resumeText,
  };
}
