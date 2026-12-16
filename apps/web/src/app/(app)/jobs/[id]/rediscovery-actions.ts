"use server";

import { revalidatePath } from "next/cache";
import { requireJobAccess } from "@/lib/auth";
import {
  addRediscoveryCandidate,
  bulkAddRediscoveryCandidates,
  bulkDismissRediscoveryCandidates,
  dismissCandidate,
  undismissCandidate,
  type AddRediscoveryResult,
} from "@/lib/rediscovery-actions-core";
import { withRequestScope } from "@/lib/db-context";

export async function addFromRediscoveryAction(
  jobId: string,
  candidateId: string,
): Promise<AddRediscoveryResult> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("applications.move", jobId);
    const result = await addRediscoveryCandidate(user, jobId, candidateId);
    if (result.ok) revalidatePath(`/jobs/${jobId}`);
    return result;
  });
}

export async function dismissFromRediscoveryAction(
  jobId: string,
  candidateId: string,
): Promise<{ ok: boolean; error?: string }> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("applications.move", jobId);
    const ok = await dismissCandidate(user, jobId, candidateId);
    if (!ok) return { ok: false, error: "Could not dismiss this candidate." };
    revalidatePath(`/jobs/${jobId}`);
    return { ok: true };
  });
}

export async function undismissFromRediscoveryAction(
  jobId: string,
  candidateId: string,
): Promise<{ ok: boolean; error?: string }> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("applications.move", jobId);
    const ok = await undismissCandidate(user, jobId, candidateId);
    if (!ok) return { ok: false, error: "Could not restore this candidate." };
    revalidatePath(`/jobs/${jobId}`);
    return { ok: true };
  });
}

export async function bulkAddFromRediscoveryAction(
  jobId: string,
  candidateIds: string[],
): Promise<{ ok: true; added: number; skipped: number } | { ok: false; error: string }> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("applications.move", jobId);
    const result = await bulkAddRediscoveryCandidates(user, jobId, candidateIds);
    if (result.ok) revalidatePath(`/jobs/${jobId}`);
    return result;
  });
}

export async function bulkDismissFromRediscoveryAction(
  jobId: string,
  candidateIds: string[],
): Promise<{ ok: true; dismissed: number; skipped: number } | { ok: false; error: string }> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("applications.move", jobId);
    const result = await bulkDismissRediscoveryCandidates(user, jobId, candidateIds);
    if (result.ok) revalidatePath(`/jobs/${jobId}`);
    return result;
  });
}
