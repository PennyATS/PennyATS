import { and, asc, inArray, ne } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import type { SessionUser } from "@/lib/auth";
import { filterOptions } from "@/lib/candidate-search";
import { db } from "@/lib/db";
import { visibleJobIds } from "@/lib/hiring";
import { can } from "@/lib/permissions";
import { jobTerms } from "@/lib/rediscovery";
import { parseRediscoveryFilters, type RediscoverySearchParams } from "@/lib/rediscovery-actions-core";
import { findRediscoveryCandidates, type RediscoveryJob } from "@/lib/rediscovery-query";
import { RediscoveryPanel } from "./rediscovery-panel";

export function RediscoverySkeleton() {
  return (
    <section className="card min-w-0" aria-labelledby="rediscovery-loading-title">
      <div className="card-header">
        <h2 id="rediscovery-loading-title" className="card-title">Past candidates who may fit</h2>
        <p className="card-note">Checking past applicants…</p>
      </div>
    </section>
  );
}

/**
 * Server-rendered, Suspense-streamed rediscovery panel for the job detail page (#251, #257).
 * Hidden for viewers without candidate access.
 */
export async function RediscoverySection({
  user,
  job,
  searchParams,
}: {
  user: SessionUser;
  job: RediscoveryJob;
  searchParams: RediscoverySearchParams;
}) {
  if (!can(user, "candidates.view") || !can(user, "applications.view", { jobId: job.id })) {
    return null;
  }

  const filters = parseRediscoveryFilters(searchParams);
  const canManage = can(user, "applications.move", { jobId: job.id });
  const hasJobTerms = jobTerms(job).length > 0;

  const visible = await visibleJobIds(user);
  const [candidates, otherJobs, opts] = await Promise.all([
    findRediscoveryCandidates({ user, job, filters, limit: 25 }),
    visible !== null && visible.length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: jobs.id, title: jobs.title })
          .from(jobs)
          .where(and(ne(jobs.id, job.id), visible === null ? undefined : inArray(jobs.id, visible)))
          .orderBy(asc(jobs.title)),
    filterOptions(user),
  ]);

  return (
    <RediscoveryPanel
      jobId={job.id}
      initialCandidates={candidates}
      filters={filters}
      options={{
        jobs: otherJobs,
        stages: opts.stages,
        tags: opts.tags,
      }}
      canManage={canManage}
      hasJobTerms={hasJobTerms}
    />
  );
}
