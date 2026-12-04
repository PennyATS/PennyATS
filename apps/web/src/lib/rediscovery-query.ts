/**
 * Talent pool rediscovery (#251): the database side. Finds past applicants whose resume text and
 * tags match a job, and builds the plain reasons shown next to each one. The rules that do not
 * need a database (term extraction, silver medalist, reason wording) live in `rediscovery.ts`.
 *
 * Who can appear: someone with an application on a different job the viewer can see, no application
 * on this job, never hired, consent recorded when the workspace requires it, not dismissed for this job, and applied within the
 * window. Visibility is enforced here (`visibleJobIds`) and again by row-level security (#119).
 * Nothing here reads EEO data, and no numeric score leaves this module.
 */
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { applications, jobs, rediscoveryDismissals, scorecards, stages } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { visibleJobIds } from "./hiring";
import { can } from "./permissions";
import { RECOMMENDATION_LABELS, type Recommendation } from "./scorecards";
import { getPrivacySettings } from "./privacy";
import {
  DEFAULT_WINDOW_MONTHS,
  buildReasons,
  isSilverMedalist,
  jobTerms,
  orderByDistinctiveTerms,
  toWebSearchQuery,
  type PriorApplication,
  type Reason,
} from "./rediscovery";

export const MAX_REDISCOVERY_LIMIT = 50;

export type RediscoveryFilters = {
  /** Only people who applied to this job before. */
  priorJobId?: string;
  /** Stage name the person reached on a prior job, matched case-insensitively. */
  stage?: string;
  silverMedalistsOnly?: boolean;
  source?: string;
  tag?: string;
  /** Look-back window in months, 1 to 120. */
  windowMonths?: number;
};

export type RediscoveryJob = { id: string; title: string; description: string | null };

export type RediscoveryCandidate = {
  candidateId: string;
  fullName: string;
  email: string | null;
  source: string | null;
  tags: string[];
  silverMedalist: boolean;
  priorJobId: string | null;
  priorJobTitle: string | null;
  reasons: Reason[];
};

/** The exact expression the GIN index (migration 0036) is built on. Keep the two in step. */
const searchVector = sql`to_tsvector('english', pennyats_candidate_search_text(c.resume_text, c.tags))`;

/** `a, b, c` as separately bound uuid params; arrays do not bind reliably inside raw sql templates. */
const uuidList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
const textArray = (items: readonly string[]) => sql`array[${sql.join(items.map((t) => sql`${t}`), sql`, `)}]::text[]`;

function clampWindow(months: number | undefined): number {
  if (!months || !Number.isFinite(months)) return DEFAULT_WINDOW_MONTHS;
  return Math.min(120, Math.max(1, Math.floor(months)));
}

type MatchRow = {
  id: string;
  full_name: string;
  email: string | null;
  source: string | null;
  tags: string[];
  /** Job terms found in the candidate's text. */
  matched: string[] | null;
  rank: number;
};
type SnippetRow = { id: string; snippet: string | null };

/** How many full-text matches to re-order before cutting to a page. */
const POOL_SIZE = 300;

export async function findRediscoveryCandidates(opts: {
  user: SessionUser;
  job: RediscoveryJob;
  filters?: RediscoveryFilters;
  limit?: number;
  offset?: number;
  now?: Date;
}): Promise<RediscoveryCandidate[]> {
  const { user, job } = opts;
  const filters = opts.filters ?? {};
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 25)), MAX_REDISCOVERY_LIMIT);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));

  const terms = jobTerms(job);
  const query = toWebSearchQuery(terms);
  if (!query) return [];

  const visible = await visibleJobIds(user);
  if (visible !== null && visible.length === 0) return [];

  // Consent is only recorded when the workspace's privacy notice requires it; then it is required here too.
  const { requireConsent } = await getPrivacySettings();
  const months = clampWindow(filters.windowMonths);
  const since = new Date(now.getTime() - months * 30 * 24 * 60 * 60 * 1000);
  const visibleSql = visible === null ? sql`true` : sql`pa.job_id in (${uuidList(visible)})`;

  const pool = await db().execute<MatchRow>(sql`
    select c.id, c.full_name, c.email, c.source, c.tags,
      array(select t from unnest(${textArray(terms)}) t where ${searchVector} @@ phraseto_tsquery('english', t)) as matched,
      ts_rank_cd(${searchVector}, websearch_to_tsquery('english', ${query})) as rank
    from candidates c
    where ${searchVector} @@ websearch_to_tsquery('english', ${query})
      ${requireConsent ? sql`and c.consented_at is not null` : sql``}
      ${filters.source ? sql`and lower(c.source) = ${filters.source.toLowerCase()}` : sql``}
      ${filters.tag ? sql`and exists (select 1 from unnest(c.tags) t(v) where lower(t.v) = ${filters.tag.toLowerCase()})` : sql``}
      and exists (
        select 1 from applications pa
        left join stages ps on ps.id = pa.stage_id
        where pa.candidate_id = c.id
          and pa.job_id <> ${job.id}
          and pa.applied_at >= ${since.toISOString()}::timestamptz
          and ${visibleSql}
          ${filters.priorJobId ? sql`and pa.job_id = ${filters.priorJobId}` : sql``}
          ${filters.stage ? sql`and lower(ps.name) = ${filters.stage.toLowerCase()}` : sql``}
      )
      and not exists (select 1 from applications a where a.candidate_id = c.id and (a.job_id = ${job.id} or a.status = 'hired'))
      and not exists (select 1 from rediscovery_dismissals d where d.candidate_id = c.id and d.job_id = ${job.id})
    order by rank desc, c.id
    limit ${POOL_SIZE}
  `);
  if (pool.length === 0) return [];

  const titleTerms = new Set(jobTerms({ title: job.title }));
  let ordered = orderByDistinctiveTerms(
    pool.map((r) => ({ ...r, matched: r.matched ?? [], rank: Number(r.rank) })),
    titleTerms,
  );

  // Silver medalists need the prior applications, so look at the whole pool; otherwise only the page.
  let prior: Map<string, PriorRow[]>;
  let page: typeof ordered;
  if (filters.silverMedalistsOnly) {
    prior = await loadPriorApplications(user, ordered.map((r) => r.id), job.id, visible);
    ordered = ordered.filter((r) => (prior.get(r.id) ?? []).some((a) => isSilverMedalist(a.app)));
    page = ordered.slice(offset, offset + limit);
  } else {
    page = ordered.slice(offset, offset + limit);
    prior = await loadPriorApplications(user, page.map((r) => r.id), job.id, visible);
  }
  if (page.length === 0) return [];

  // Snippets only for the rows we are going to show.
  const snippets = await db().execute<SnippetRow>(sql`
    select c.id,
      ts_headline('english', coalesce(c.resume_text, ''), websearch_to_tsquery('english', ${query}),
        'MaxFragments=2, MinWords=6, MaxWords=16, StartSel="", StopSel=""') as snippet
    from candidates c
    where c.id in (${uuidList(page.map((r) => r.id))})
  `);
  const snippetById = new Map(snippets.map((d) => [d.id, d.snippet]));
  const termSet = new Set(terms);

  return page.map((m) => {
    const apps = prior.get(m.id) ?? [];
    const snippet = (snippetById.get(m.id) ?? "").replace(/\s+/g, " ").trim();
    const reasons = buildReasons(
      {
        snippets: snippet ? [snippet] : [],
        matchedTerms: m.matched,
        priorApplications: apps.map((a) => a.app),
        sharedTags: (m.tags ?? []).filter((t) => termSet.has(t.toLowerCase())),
        latestRecommendation: apps.find((a) => a.recommendation)?.recommendation ?? null,
        now,
      },
      // Recommendations were only loaded for jobs where the viewer may read all scorecards.
      { canSeeScorecards: apps.some((a) => a.recommendation !== null) },
    );
    return {
      candidateId: m.id,
      fullName: m.full_name,
      email: m.email,
      source: m.source,
      tags: m.tags ?? [],
      silverMedalist: apps.some((a) => isSilverMedalist(a.app)),
      priorJobId: apps[0]?.jobId ?? null,
      priorJobTitle: apps[0]?.app.jobTitle ?? null,
      reasons,
    };
  });
}

type PriorRow = { app: PriorApplication; jobId: string; recommendation: string | null };

/** Each candidate's applications on other jobs the viewer can see, newest first. */
async function loadPriorApplications(
  user: SessionUser,
  candidateIds: string[],
  thisJobId: string,
  visible: string[] | null,
): Promise<Map<string, PriorRow[]>> {
  const rows = await db()
    .select({
      applicationId: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
      status: applications.status,
      stageName: stages.name,
      rejectionReason: applications.rejectionReason,
      appliedAt: applications.appliedAt,
      hasScorecard: sql<boolean>`exists (select 1 from ${scorecards} s where s.application_id = ${applications.id})`,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(stages, eq(stages.id, applications.stageId))
    .where(
      and(
        inArray(applications.candidateId, candidateIds),
        ne(applications.jobId, thisJobId),
        visible === null ? undefined : inArray(applications.jobId, visible),
      ),
    )
    .orderBy(desc(applications.appliedAt));

  // Latest scorecard recommendation per application, only where the viewer may read all scorecards.
  const readable = rows.filter((r) => can(user, "scorecards.view_all", { jobId: r.jobId })).map((r) => r.applicationId);
  const recs = new Map<string, string>();
  if (readable.length > 0) {
    const latest = await db().execute<{ application_id: string; recommendation: string }>(sql`
      select distinct on (application_id) application_id, recommendation::text as recommendation
      from scorecards where application_id in (${uuidList(readable)})
      order by application_id, updated_at desc
    `);
    for (const r of latest) recs.set(r.application_id, RECOMMENDATION_LABELS[r.recommendation as Recommendation] ?? r.recommendation);
  }

  const byCandidate = new Map<string, PriorRow[]>();
  for (const r of rows) {
    const list = byCandidate.get(r.candidateId) ?? [];
    list.push({
      jobId: r.jobId,
      recommendation: recs.get(r.applicationId) ?? null,
      app: {
        jobTitle: r.jobTitle,
        status: r.status,
        stageName: r.stageName,
        rejectionReason: r.rejectionReason,
        hasScorecard: r.hasScorecard,
        appliedAt: r.appliedAt,
      },
    });
    byCandidate.set(r.candidateId, list);
  }
  return byCandidate;
}

/** Hide a past applicant from this job's suggestions. Safe to repeat. */
export async function dismissCandidate(jobId: string, candidateId: string, userId: string): Promise<void> {
  await db().insert(rediscoveryDismissals).values({ jobId, candidateId, dismissedBy: userId }).onConflictDoNothing();
}

/** Bring a dismissed applicant back. Safe to repeat. */
export async function undismissCandidate(jobId: string, candidateId: string): Promise<void> {
  await db()
    .delete(rediscoveryDismissals)
    .where(and(eq(rediscoveryDismissals.jobId, jobId), eq(rediscoveryDismissals.candidateId, candidateId)));
}
