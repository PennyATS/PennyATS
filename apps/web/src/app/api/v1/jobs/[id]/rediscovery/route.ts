import { eq } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { db } from "@/lib/db";
import { apiHandler, notFound } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { canSeeJob } from "@/lib/hiring";
import { can } from "@/lib/permissions";
import { findRediscoveryCandidates } from "@/lib/rediscovery-query";

export const GET = apiHandler(routes.listJobRediscovery, async ({ user, key, params, query }) => {
  if (!(await canSeeJob(user, params.id))) throw notFound("Job");
  const [job] = await db()
    .select({ id: jobs.id, title: jobs.title, description: jobs.description })
    .from(jobs)
    .where(eq(jobs.id, params.id));
  if (!job) throw notFound("Job");
  if (!can(user, "applications.view", { jobId: job.id })) throw notFound("Job");

  const silverOnly =
    query.silver_medalists_only === "true" || query.silver_medalists_only === "1" ? true : undefined;

  const rows = await findRediscoveryCandidates({
    user,
    job,
    filters: {
      priorJobId: query.prior_job_id,
      stage: query.stage,
      silverMedalistsOnly: silverOnly,
      source: query.source,
      tag: query.tag,
      location: query.location,
      windowMonths: query.window_months,
    },
    limit: query.limit,
    offset: query.offset,
    includeNotes: key.scopes.includes("notes:read"),
    includeScorecards: key.scopes.includes("scorecards:read"),
  });

  return {
    data: rows.map((r) => ({
      candidate_id: r.candidateId,
      full_name: r.fullName,
      email: r.email,
      source: r.source,
      tags: r.tags,
      silver_medalist: r.silverMedalist,
      prior_job_id: r.priorJobId,
      prior_job_title: r.priorJobTitle,
      reasons: r.reasons,
    })),
  };
});
