import { ApiError, apiHandler, notFound } from "@/lib/api/handler";
import { keyLabel } from "@/lib/api/keys";
import { routes } from "@/lib/api/routes";
import { mergeCandidates, previewMerge, resolveCandidateId } from "@/lib/candidate-merge";
import type { FieldChoices } from "@/lib/candidate-merge-rules";

function fail(status: number, message: string): never {
  throw new ApiError(status === 404 ? "not_found" : status === 403 ? "forbidden" : status === 409 ? "conflict" : "invalid_request", message);
}

export const POST = apiHandler(routes.mergeCandidates, async ({ user, key, actorType, params, body }) => {
  const keepId = await resolveCandidateId(params.id);
  const mergeId = await resolveCandidateId(body.merge_candidate_id);
  const f = body.fields ?? {};
  const fields: FieldChoices = {
    fullName: f.full_name, email: f.email, phone: f.phone, linkedinUrl: f.linkedin_url, location: f.location, source: f.source,
  };
  const request = { keepId, mergeId, fields, winners: body.winners };

  if (body.dry_run) {
    const p = await previewMerge(user, request);
    if (!p.ok) return fail(p.status, p.error);
    return {
      candidate_id: keepId, merged_candidate_id: mergeId, moved_applications: p.plan.moves.length,
      combined_applications: p.plan.conflicts.length, dry_run: true, blockers: p.plan.blockers,
    };
  }
  const result = await mergeCandidates(user, request, { actorType, apiKeyId: key.id, keyLabel: keyLabel(key.prefix) });
  if (!result.ok) {
    if (result.status === 404) throw notFound("Candidate");
    return fail(result.status, result.error);
  }
  return {
    candidate_id: result.survivorId, merged_candidate_id: result.mergedId, moved_applications: result.movedApplications,
    combined_applications: result.combinedApplications, dry_run: false, blockers: [] as string[],
  };
});
