import { candidateDocumentFingerprints } from "@pennyats/db";
import { db } from "../db";
import { asSystem } from "../db-context";

/**
 * Remember the SHA-256 of a resume that was just stored, so later checks can notice the same
 * bytes on another record. The digest and size are all that is kept; the file is not copied.
 *
 * Best effort and never throws: a failure here must not break an upload or an application, and the
 * worst outcome is that one file is not compared. Idempotent per (candidate, digest).
 */
export async function recordResumeFingerprint(
  candidateId: string,
  resume: { sha256: string; sizeBytes: number },
): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(resume.sha256)) return;
  try {
    await asSystem(() =>
      db()
        .insert(candidateDocumentFingerprints)
        .values({ candidateId, sha256: resume.sha256, sizeBytes: resume.sizeBytes })
        .onConflictDoNothing(),
    );
  } catch {
    // Intentionally silent: see above.
  }
}
