/**
 * Talent pool rediscovery (#251, #257): URL filter parsing and permission-checked actions
 * for adding or dismissing suggested past applicants. Kept separate from Next.js `"use server"`
 * wrappers so these rules can be tested directly.
 */
import type { SessionUser } from "./auth";
import { db } from "./db";
import { canSeeCandidate, startApplication, visibleJobIds } from "./hiring";
import { can } from "./permissions";
import { rediscoveryReadScope } from "./rediscovery-eligibility";
import {
  MAX_BULK_REDISCOVERY,
  WINDOW_OPTIONS,
  hasRediscoveryFilters,
  normalizeBulkCandidateIds,
  parseRediscoveryFilters,
  rediscoveryQueryString,
  type RediscoverySearchParams,
} from "./rediscovery-filters";
import { dismissCandidate, undismissCandidate } from "./rediscovery-query";
import { isUuid } from "./validation";

export {
  MAX_BULK_REDISCOVERY,
  WINDOW_OPTIONS,
  hasRediscoveryFilters,
  normalizeBulkCandidateIds,
  parseRediscoveryFilters,
  rediscoveryQueryString,
  type RediscoverySearchParams,
};

export type AddRediscoveryResult =
  | { ok: true; created: boolean; applicationId: string | null }
  | { ok: false; error: string };

/**
 * Add a suggested past applicant to a job's first stage with `source: "rediscovery"`.
 * Writes an activity entry via `startApplication`, sends no email, and is idempotent.
 */
export async function addRediscoveryCandidate(
  user: SessionUser,
  jobId: string,
  candidateId: string,
): Promise<AddRediscoveryResult> {
  if (!isUuid(jobId) || !isUuid(candidateId)) {
    return { ok: false, error: "Invalid job or candidate." };
  }
  if (!can(user, "applications.move", { jobId })) {
    return { ok: false, error: "You do not have permission to add candidates to this job." };
  }
  const visible = await visibleJobIds(user);
  if (rediscoveryReadScope(user, jobId, visible) === false) {
    return { ok: false, error: "You do not have access to this job." };
  }
  if (!(await canSeeCandidate(user, candidateId))) {
    return { ok: false, error: "You do not have access to this candidate." };
  }

  const started = await db().transaction((tx) =>
    startApplication(tx, {
      candidateId,
      jobId,
      actorId: user.id,
      source: "rediscovery",
    }),
  );
  return { ok: true, created: started.created, applicationId: started.applicationId };
}

export async function bulkAddRediscoveryCandidates(
  user: SessionUser,
  jobId: string,
  candidateIds: readonly string[],
): Promise<{ ok: true; added: number; skipped: number } | { ok: false; error: string }> {
  if (!isUuid(jobId)) return { ok: false, error: "Invalid job." };
  if (!can(user, "applications.move", { jobId })) {
    return { ok: false, error: "You do not have permission to add candidates to this job." };
  }
  const ids = normalizeBulkCandidateIds(candidateIds);
  if (ids.length === 0) return { ok: true, added: 0, skipped: 0 };

  let added = 0;
  let skipped = 0;
  for (const candidateId of ids) {
    const res = await addRediscoveryCandidate(user, jobId, candidateId);
    if (res.ok && res.created) added += 1;
    else skipped += 1;
  }
  return { ok: true, added, skipped };
}

export async function bulkDismissRediscoveryCandidates(
  user: SessionUser,
  jobId: string,
  candidateIds: readonly string[],
): Promise<{ ok: true; dismissed: number; skipped: number } | { ok: false; error: string }> {
  if (!isUuid(jobId)) return { ok: false, error: "Invalid job." };
  if (!can(user, "applications.move", { jobId })) {
    return { ok: false, error: "You do not have permission to dismiss candidates on this job." };
  }
  const ids = normalizeBulkCandidateIds(candidateIds);
  if (ids.length === 0) return { ok: true, dismissed: 0, skipped: 0 };

  let dismissed = 0;
  let skipped = 0;
  for (const candidateId of ids) {
    const ok = await dismissCandidate(user, jobId, candidateId);
    if (ok) dismissed += 1;
    else skipped += 1;
  }
  return { ok: true, dismissed, skipped };
}

export { dismissCandidate, undismissCandidate };
