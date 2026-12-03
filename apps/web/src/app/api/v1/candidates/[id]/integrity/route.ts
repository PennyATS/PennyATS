import { apiHandler, notFound } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { loadCandidateIntegrity } from "@/lib/integrity";

export const GET = apiHandler(routes.getCandidateIntegrity, async ({ user, params }) => {
  // The same reader as the app, with the key's user, so permission and visibility rules match.
  const view = await loadCandidateIntegrity(user, params.id);
  if (!view.ok) throw notFound("Candidate");
  const ev = view.emailVerification;
  return {
    candidate_id: params.id,
    never_checked: view.neverChecked,
    last_run_incomplete: view.lastRunIncomplete,
    email_verification: { status: ev.status, verified_at: ev.status === "verified" ? ev.at.toISOString() : null },
    findings: view.findings.map((f) => ({
      id: f.id,
      rule_id: f.ruleId,
      rule_version: f.ruleVersion,
      severity: f.severity,
      status: f.status,
      title: f.title,
      explanation: f.explanation,
      first_seen_at: f.firstSeenAt.toISOString(),
      last_seen_at: f.lastSeenAt.toISOString(),
      related_candidate_ids: [...new Set(f.related.flatMap((r) => (r.visible ? [r.candidateId] : [])))],
      hidden_related_count: f.related.filter((r) => !r.visible).length,
      reviews: f.reviews.map((r) => ({ action: r.action, note: r.note, created_at: r.createdAt.toISOString() })),
    })),
    runs: view.runs.map((r) => ({
      trigger: r.trigger,
      status: r.status,
      error_code: r.errorCode,
      findings_observed: r.findingsObserved,
      started_at: r.startedAt.toISOString(),
    })),
  };
});
