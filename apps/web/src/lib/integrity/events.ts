import { createHash, createHmac } from "node:crypto";
import { integritySubmissionEvents } from "@pennyats/db";
import { db } from "../db";
import { asSystem } from "../db-context";

/**
 * A keyed hash of a network address, so volume from one address can be counted without storing
 * the address. Returns null, and nothing is stored, when the address is unknown or the instance
 * has no secret to key the hash with: an unkeyed hash of an IPv4 address can be reversed by
 * trying every address, so it is never used.
 *
 * The key is `INTEGRITY_HASH_SECRET`, falling back to `AUTH_SECRET`. The two sources are
 * domain-separated, so the same string set in both places still yields different hashes.
 * Changing it only means older events stop matching newer ones, which is harmless given
 * the short retention.
 */
export function hashClientIp(ip: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const value = (ip ?? "").trim().toLowerCase();
  // "unknown" is what the request helper returns when no proxy header is present. Hashing it would
  // put every such applicant in one bucket and make a busy day look like abuse.
  if (!value || value === "unknown" || value.length > 64) return null;
  const dedicated = env.INTEGRITY_HASH_SECRET;
  const secret = dedicated || env.AUTH_SECRET;
  if (!secret) return null;
  const key = createHash("sha256")
    .update(dedicated ? "pennyats-integrity-hash-secret-v1\0" : "pennyats-integrity-auth-fallback-v1\0")
    .update(secret)
    .digest();
  return createHmac("sha256", key).update(`integrity-ip:v1:${value}`).digest("hex").slice(0, 32);
}

/**
 * Log that someone submitted an application, for volume checks. Every submission counts,
 * including a reapplication, and none of them is a finding on its own. Kept for
 * `SUBMISSION_EVENT_RETENTION_DAYS` and then purged.
 *
 * Best effort and never throws: it must not block or fail an application.
 */
export async function recordSubmissionEvent(input: { candidateId: string; jobId: string; ip: string | null | undefined }): Promise<void> {
  try {
    const ipHash = hashClientIp(input.ip);
    await asSystem(() =>
      db().insert(integritySubmissionEvents).values({ candidateId: input.candidateId, jobId: input.jobId, ipHash }),
    );
  } catch {
    // Intentionally silent: see above.
  }
}
