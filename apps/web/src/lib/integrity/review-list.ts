import { and, desc, eq, exists, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { applications, candidates, integrityFindings } from "@pennyats/db";
import type { Severity } from "@pennyats/integrity";
import type { SessionUser } from "../auth";
import { db } from "../db";
import { visibleJobIds } from "../hiring";
import { can } from "../permissions";
import { reviewDateRange, type ReviewFilters, type ReviewStatus } from "./review-filters";

export const REVIEW_PAGE_SIZE = 200;

export type ReviewRow = {
  findingId: string;
  candidateId: string;
  candidateName: string;
  ruleId: string;
  title: string;
  severity: Severity;
  status: ReviewStatus;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

type Viewer = Pick<SessionUser, "id" | "role" | "permissions" | "jobPermissions">;

/**
 * Observations across every candidate the viewer can see (#217), for the Integrity review list.
 * Needs `integrity.view`; returns null without it. Candidate visibility is the same as the
 * candidates list (`visibleJobIds`), and row-level security applies on top. Ordered with
 * "needs review" first, then most recently seen. There is no score to sort by.
 */
export async function listFindingsForReview(viewer: Viewer, filters: ReviewFilters): Promise<ReviewRow[] | null> {
  if (!can(viewer, "integrity.view")) return null;
  const ids = await visibleJobIds(viewer as SessionUser);
  if (ids !== null && ids.length === 0) return [];
  if (filters.job && ids !== null && !ids.includes(filters.job)) return [];

  const onJobs = (jobIds: string[]) =>
    exists(
      db()
        .select({ one: sql`1` })
        .from(applications)
        .where(and(eq(applications.candidateId, integrityFindings.candidateId), inArray(applications.jobId, jobIds))),
    );
  const { from, until } = reviewDateRange(filters);
  const where: (SQL | undefined)[] = [
    ids === null ? undefined : onJobs(ids),
    filters.job ? onJobs([filters.job]) : undefined,
    filters.rule ? eq(integrityFindings.ruleId, filters.rule) : undefined,
    filters.status === "all" ? undefined : eq(integrityFindings.status, filters.status),
    filters.severity ? eq(integrityFindings.severity, filters.severity) : undefined,
    from ? gte(integrityFindings.firstSeenAt, from) : undefined,
    until ? lt(integrityFindings.firstSeenAt, until) : undefined,
  ];

  const rows = await db()
    .select({
      findingId: integrityFindings.id,
      candidateId: integrityFindings.candidateId,
      candidateName: candidates.fullName,
      ruleId: integrityFindings.ruleId,
      title: integrityFindings.title,
      severity: integrityFindings.severity,
      status: integrityFindings.status,
      firstSeenAt: integrityFindings.firstSeenAt,
      lastSeenAt: integrityFindings.lastSeenAt,
    })
    .from(integrityFindings)
    .innerJoin(candidates, eq(candidates.id, integrityFindings.candidateId))
    .where(and(...where))
    .orderBy(
      sql`case when ${integrityFindings.severity} = 'needs_review' then 0 else 1 end`,
      desc(integrityFindings.lastSeenAt),
      desc(integrityFindings.id),
    )
    .limit(REVIEW_PAGE_SIZE);
  return rows.map((r) => ({ ...r, severity: r.severity as Severity, status: r.status as ReviewStatus }));
}

/** Open observations for one candidate, for the badge on their profile. Zero without `integrity.view`. */
export async function openFindingCount(viewer: Viewer, candidateId: string): Promise<{ open: number; needsReview: number }> {
  if (!can(viewer, "integrity.view")) return { open: 0, needsReview: 0 };
  const [row] = await db()
    .select({
      open: sql<number>`count(*)::int`,
      needsReview: sql<number>`count(*) filter (where ${integrityFindings.severity} = 'needs_review')::int`,
    })
    .from(integrityFindings)
    .where(and(eq(integrityFindings.candidateId, candidateId), eq(integrityFindings.status, "open")));
  return { open: row?.open ?? 0, needsReview: row?.needsReview ?? 0 };
}
