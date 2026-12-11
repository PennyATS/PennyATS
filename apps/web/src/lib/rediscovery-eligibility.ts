import { sql } from "drizzle-orm";
import { can, type Actor } from "./permissions";

/** Job and candidate visibility are separate from the per-job permission to read applications. */
export function rediscoveryReadScope(user: Actor, jobId: string, visible: readonly string[] | null) {
  if (!can(user, "candidates.view") || !can(user, "applications.view", { jobId })) return false;
  if (visible !== null && !visible.includes(jobId)) return false;
  if (can(user, "applications.view")) return visible;
  return (visible ?? Object.keys(user.jobPermissions ?? {}))
    .filter((id) => can(user, "applications.view", { jobId: id }));
}

/** Jobs on which the viewer may read phone screen notes (#97), intersected with their visible scope. */
export function rediscoveryPhoneScreenScope(
  user: Actor,
  visible: readonly string[] | null,
): readonly string[] | null {
  if (can(user, "notes.phone_screen.read")) return visible;
  const candidateJobs = visible ?? Object.keys(user.jobPermissions ?? {});
  return candidateJobs.filter((id) => can(user, "notes.phone_screen.read", { jobId: id }));
}

export const rediscoveryUuidList = (ids: readonly string[]) =>
  sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/**
 * Filters the candidate alias in the ranked query. Purges physically delete candidates, and
 * starting from that table keeps their application history out of rediscovery as well.
 */
export function rediscoveryEligibility({
  jobId, visible, since, priorJobId, stage,
}: {
  jobId: string;
  visible: readonly string[] | null;
  since: Date;
  priorJobId?: string;
  stage?: string;
}) {
  const priorVisibility = visible === null
    ? sql`true`
    : visible.length > 0
      ? sql`pa.job_id in (${rediscoveryUuidList(visible)})`
      : sql`false`;
  return sql`
    c.consented_at is not null
    and exists (
      select 1 from applications pa
      ${stage ? sql`join stages ps on ps.id = pa.stage_id and ps.job_id = pa.job_id` : sql``}
      where pa.candidate_id = c.id
        and pa.job_id <> ${jobId}
        and pa.applied_at >= ${since.toISOString()}::timestamptz
        and ${priorVisibility}
        ${priorJobId ? sql`and pa.job_id = ${priorJobId}` : sql``}
        ${stage ? sql`and lower(ps.name) = ${stage.toLowerCase()}` : sql``}
    )
    and not exists (
      select 1 from applications a where a.candidate_id = c.id and a.job_id = ${jobId}
    )
    -- The migration's boolean check also sees hires on jobs hidden by application RLS.
    and pennyats_rediscovery_is_unhired(c.id, ${jobId})
    and not exists (
      select 1 from rediscovery_dismissals d where d.candidate_id = c.id and d.job_id = ${jobId}
    )
  `;
}
