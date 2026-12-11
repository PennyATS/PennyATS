/**
 * Talent pool rediscovery (#251): the database side. Finds past applicants whose resume text and
 * tags match a job, and builds the plain reasons shown next to each one. The rules that do not
 * need a database (term extraction, silver medalist, reason wording) live in `rediscovery.ts`.
 *
 * Who can appear: someone with an application on a different job the viewer can see, no application
 * on this job, never hired, recorded consent, no dismissal for this job, and an application within
 * the window. Visibility is enforced by `visibleJobIds`, `can`, and row-level security (#119).
 * Nothing here reads EEO data, and no numeric score leaves this module.
 */
import { and, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { applications, jobs, rediscoveryDismissals, stages } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { canSeeCandidate, visibleJobIds } from "./hiring";
import { can } from "./permissions";
import { RECOMMENDATION_LABELS, type Recommendation } from "./scorecards";
import { likePattern } from "./search-query";
import { isUuid } from "./validation";
import {
  rediscoveryEligibility,
  rediscoveryPhoneScreenScope,
  rediscoveryReadScope,
  rediscoveryUuidList as uuidList,
} from "./rediscovery-eligibility";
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
  /** Substring match on candidate location. */
  location?: string;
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

const textArray = (items: readonly string[]) => sql`array[${sql.join(items.map((t) => sql`${t}`), sql`, `)}]::text[]`;

function clampWindow(months: number | undefined): number {
  if (!months || !Number.isFinite(months)) return DEFAULT_WINDOW_MONTHS;
  return Math.min(120, Math.max(1, Math.floor(months)));
}

function phoneScreenVisibility(jobIds: readonly string[] | null): SQL {
  if (jobIds === null) return sql`true`;
  if (jobIds.length === 0) return sql`false`;
  return sql`ana.job_id in (${uuidList(jobIds)})`;
}

type MatchRow = {
  id: string;
  full_name: string;
  email: string | null;
  source: string | null;
  tags: string[];
  /** Job terms found in the candidate's text and permitted notes. */
  matched: string[] | null;
  rank: number;
};
type SnippetRow = {
  id: string;
  resume_snippet: string | null;
  note_snippet: string | null;
  phone_screen_snippet: string | null;
};

/** How many full-text matches to re-order before cutting to a page. */
const POOL_SIZE = 300;

/**
 * Builds the ranked candidate-pool SQL using #250's stored GIN-indexed `search_vector` columns
 * (`candidates`, `notes`, and `application_notes`). Exported for SQL/plan tests.
 */
export function buildRediscoveryPoolQuery(opts: {
  jobId: string;
  query: string;
  terms: readonly string[];
  visible: readonly string[] | null;
  since: Date;
  filters: RediscoveryFilters;
  canReadNotes: boolean;
  phoneScreenJobs: readonly string[] | null;
}): SQL {
  const { jobId, query, terms, visible, since, filters, canReadNotes, phoneScreenJobs } = opts;
  const canReadPhoneScreens = phoneScreenJobs === null || phoneScreenJobs.length > 0;
  const psVisible = phoneScreenVisibility(phoneScreenJobs);

  if (!canReadNotes && !canReadPhoneScreens) {
    return sql`
      select c.id, c.full_name, c.email, c.source, c.tags,
        array(
          select t from unnest(${textArray(terms)}) t
          where c.search_vector @@ phraseto_tsquery('simple', t)
        ) as matched,
        ts_rank_cd(c.search_vector, websearch_to_tsquery('simple', ${query})) as rank
      from candidates c
      where c.search_vector @@ websearch_to_tsquery('simple', ${query})
        and ${rediscoveryEligibility({ jobId, visible, since, priorJobId: filters.priorJobId, stage: filters.stage })}
        ${filters.source ? sql`and lower(c.source) = ${filters.source.toLowerCase()}` : sql``}
        ${filters.tag ? sql`and exists (select 1 from unnest(c.tags) t(v) where lower(t.v) = ${filters.tag.toLowerCase()})` : sql``}
        ${filters.location ? sql`and c.location ilike ${likePattern(filters.location)}` : sql``}
      order by rank desc, c.id
      limit ${POOL_SIZE}
    `;
  }

  return sql`
    with matched_ids as (
      select c.id
      from candidates c
      where c.search_vector @@ websearch_to_tsquery('simple', ${query})
      ${canReadNotes ? sql`
        union
        select n.candidate_id as id
        from notes n
        where n.search_vector @@ websearch_to_tsquery('simple', ${query})
      ` : sql``}
      ${canReadPhoneScreens ? sql`
        union
        select ana.candidate_id as id
        from application_notes an
        join applications ana on ana.id = an.application_id
        where an.search_vector @@ websearch_to_tsquery('simple', ${query})
          and ana.job_id <> ${jobId}
          and ${psVisible}
      ` : sql``}
    )
    select c.id, c.full_name, c.email, c.source, c.tags,
      array(
        select t from unnest(${textArray(terms)}) t
        where c.search_vector @@ phraseto_tsquery('simple', t)
          ${canReadNotes ? sql`
            or exists (
              select 1 from notes n
              where n.candidate_id = c.id and n.search_vector @@ phraseto_tsquery('simple', t)
            )
          ` : sql``}
          ${canReadPhoneScreens ? sql`
            or exists (
              select 1 from application_notes an
              join applications ana on ana.id = an.application_id
              where ana.candidate_id = c.id
                and ana.job_id <> ${jobId}
                and ${psVisible}
                and an.search_vector @@ phraseto_tsquery('simple', t)
            )
          ` : sql``}
      ) as matched,
      (
        ts_rank_cd(c.search_vector, websearch_to_tsquery('simple', ${query}))
        ${canReadNotes ? sql`
          + coalesce((
            select max(ts_rank_cd(n.search_vector, websearch_to_tsquery('simple', ${query})))
            from notes n
            where n.candidate_id = c.id and n.search_vector @@ websearch_to_tsquery('simple', ${query})
          ), 0)
        ` : sql``}
        ${canReadPhoneScreens ? sql`
          + coalesce((
            select max(ts_rank_cd(an.search_vector, websearch_to_tsquery('simple', ${query})))
            from application_notes an
            join applications ana on ana.id = an.application_id
            where ana.candidate_id = c.id
              and ana.job_id <> ${jobId}
              and ${psVisible}
              and an.search_vector @@ websearch_to_tsquery('simple', ${query})
          ), 0)
        ` : sql``}
      ) as rank
    from matched_ids m
    join candidates c on c.id = m.id
    where ${rediscoveryEligibility({ jobId, visible, since, priorJobId: filters.priorJobId, stage: filters.stage })}
      ${filters.source ? sql`and lower(c.source) = ${filters.source.toLowerCase()}` : sql``}
      ${filters.tag ? sql`and exists (select 1 from unnest(c.tags) t(v) where lower(t.v) = ${filters.tag.toLowerCase()})` : sql``}
      ${filters.location ? sql`and c.location ilike ${likePattern(filters.location)}` : sql``}
    order by rank desc, c.id
    limit ${POOL_SIZE}
  `;
}

export async function findRediscoveryCandidates(opts: {
  user: SessionUser;
  job: RediscoveryJob;
  filters?: RediscoveryFilters;
  limit?: number;
  offset?: number;
  now?: Date;
  /** False when an API key lacks `notes:read`. */
  includeNotes?: boolean;
  /** False when an API key lacks `scorecards:read`. */
  includeScorecards?: boolean;
}): Promise<RediscoveryCandidate[]> {
  const { user, job } = opts;
  const filters = opts.filters ?? {};
  const now = opts.now ?? new Date();
  const includeNotes = opts.includeNotes ?? true;
  const includeScorecards = opts.includeScorecards ?? true;
  if (!isUuid(job.id)) return [];
  if (filters.priorJobId && !isUuid(filters.priorJobId)) return [];
  const rawLimit = opts.limit !== undefined && Number.isFinite(opts.limit) ? opts.limit : 25;
  const rawOffset = opts.offset !== undefined && Number.isFinite(opts.offset) ? opts.offset : 0;
  const limit = Math.min(Math.max(1, Math.floor(rawLimit)), MAX_REDISCOVERY_LIMIT);
  const offset = Math.max(0, Math.floor(rawOffset));

  const terms = jobTerms(job);
  const query = toWebSearchQuery(terms);
  if (!query) return [];

  const visible = rediscoveryReadScope(user, job.id, await visibleJobIds(user));
  if (visible === false || visible?.length === 0) return [];

  const canReadNotes = includeNotes && can(user, "notes.view");
  const phoneScreenJobs = includeNotes ? rediscoveryPhoneScreenScope(user, visible) : [];
  const canReadPhoneScreens = phoneScreenJobs === null || phoneScreenJobs.length > 0;
  const psVisible = phoneScreenVisibility(phoneScreenJobs);

  // Mirror #250's probe pattern: skip note/phone-screen branches and correlated subplans when
  // no authorized note matches the job's terms, avoiding extra scans under RLS.
  const [hasNoteHits, hasPhoneScreenHits] = await Promise.all([
    canReadNotes
      ? db()
          .execute<{ x: number }>(sql`
            select 1 as x from notes n
            where n.search_vector @@ websearch_to_tsquery('simple', ${query})
            limit 1
          `)
          .then((r) => r.length > 0)
      : Promise.resolve(false),
    canReadPhoneScreens
      ? db()
          .execute<{ x: number }>(sql`
            select 1 as x from application_notes an
            join applications ana on ana.id = an.application_id
            where an.search_vector @@ websearch_to_tsquery('simple', ${query})
              and ana.job_id <> ${job.id}
              and ${psVisible}
            limit 1
          `)
          .then((r) => r.length > 0)
      : Promise.resolve(false),
  ]);

  const months = clampWindow(filters.windowMonths);
  const since = new Date(now.getTime() - months * 30 * 24 * 60 * 60 * 1000);

  const pool = await db().execute<MatchRow>(buildRediscoveryPoolQuery({
    jobId: job.id,
    query,
    terms,
    visible,
    since,
    filters,
    canReadNotes: hasNoteHits,
    phoneScreenJobs: hasPhoneScreenHits ? phoneScreenJobs : [],
  }));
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
    prior = await loadPriorApplications(user, ordered.map((r) => r.id), job.id, visible, {
      since,
      priorJobId: filters.priorJobId,
      includeScorecards,
    });
    ordered = ordered.filter((r) => (prior.get(r.id) ?? []).some((a) => isSilverMedalist(a.app)));
    page = ordered.slice(offset, offset + limit);
  } else {
    page = ordered.slice(offset, offset + limit);
    prior = await loadPriorApplications(user, page.map((r) => r.id), job.id, visible, {
      since,
      priorJobId: filters.priorJobId,
      includeScorecards,
    });
  }
  if (page.length === 0) return [];

  // Snippets only for the rows we are going to show, limited to fields the viewer may read.
  const snippets = await db().execute<SnippetRow>(sql`
    select c.id,
      case
        when to_tsvector('simple', coalesce(c.resume_text, '')) @@ websearch_to_tsquery('simple', ${query})
        then ts_headline('simple', coalesce(c.resume_text, ''), websearch_to_tsquery('simple', ${query}),
          'MaxFragments=2, MinWords=6, MaxWords=16, StartSel="", StopSel=""')
        else null
      end as resume_snippet,
      ${hasNoteHits ? sql`(
        select ts_headline('simple', n.body, websearch_to_tsquery('simple', ${query}),
          'MaxFragments=1, MinWords=6, MaxWords=16, StartSel="", StopSel=""')
        from notes n
        where n.candidate_id = c.id and n.search_vector @@ websearch_to_tsquery('simple', ${query})
        order by ts_rank_cd(n.search_vector, websearch_to_tsquery('simple', ${query})) desc, n.id
        limit 1
      )` : sql`null::text`} as note_snippet,
      ${hasPhoneScreenHits ? sql`(
        select ts_headline('simple', an.body, websearch_to_tsquery('simple', ${query}),
          'MaxFragments=1, MinWords=6, MaxWords=16, StartSel="", StopSel=""')
        from application_notes an
        join applications ana on ana.id = an.application_id
        where ana.candidate_id = c.id
          and ana.job_id <> ${job.id}
          and ${psVisible}
          and an.search_vector @@ websearch_to_tsquery('simple', ${query})
        order by ts_rank_cd(an.search_vector, websearch_to_tsquery('simple', ${query})) desc, an.id
        limit 1
      )` : sql`null::text`} as phone_screen_snippet
    from candidates c
    where c.id in (${uuidList(page.map((r) => r.id))})
  `);
  const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const snippetsById = new Map(snippets.map((d) => [
    d.id,
    [d.resume_snippet, d.note_snippet, d.phone_screen_snippet].map(clean).filter(Boolean).slice(0, 2),
  ]));
  const termSet = new Set(terms);

  return page.map((m) => {
    const apps = prior.get(m.id) ?? [];
    const reasons = buildReasons(
      {
        snippets: snippetsById.get(m.id) ?? [],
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
  visible: readonly string[] | null,
  scope: { since?: Date; priorJobId?: string; includeScorecards?: boolean } = {},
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
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(stages, eq(stages.id, applications.stageId))
    .where(
      and(
        inArray(applications.candidateId, candidateIds),
        ne(applications.jobId, thisJobId),
        visible === null ? undefined : inArray(applications.jobId, visible),
        scope.priorJobId ? eq(applications.jobId, scope.priorJobId) : undefined,
        scope.since ? sql`${applications.appliedAt} >= ${scope.since.toISOString()}::timestamptz` : undefined,
      ),
    )
    .orderBy(desc(applications.appliedAt), applications.id);

  // Latest scorecard recommendation per application, only where the viewer (and API key) may read all scorecards.
  const readable = (scope.includeScorecards ?? true)
    ? rows.filter((r) => can(user, "scorecards.view_all", { jobId: r.jobId })).map((r) => r.applicationId)
    : [];
  const recs = new Map<string, string>();
  if (readable.length > 0) {
    const latest = await db().execute<{ application_id: string; recommendation: string }>(sql`
      select distinct on (application_id) application_id, recommendation::text as recommendation
      from scorecards where application_id in (${uuidList(readable)})
      order by application_id, updated_at desc, id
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
        hasScorecard: recs.has(r.applicationId),
        appliedAt: r.appliedAt,
      },
    });
    byCandidate.set(r.candidateId, list);
  }
  return byCandidate;
}

async function canChangeDismissal(user: SessionUser, jobId: string, candidateId: string): Promise<boolean> {
  if (!isUuid(jobId) || !isUuid(candidateId)) return false;
  if (!can(user, "applications.move", { jobId })) return false;
  const visible = await visibleJobIds(user);
  if (rediscoveryReadScope(user, jobId, visible) === false) return false;
  return canSeeCandidate(user, candidateId);
}

/** Hide a past applicant from this job's suggestions. Safe to repeat. */
export async function dismissCandidate(user: SessionUser, jobId: string, candidateId: string): Promise<boolean> {
  if (!(await canChangeDismissal(user, jobId, candidateId))) return false;
  await db().insert(rediscoveryDismissals).values({ jobId, candidateId, dismissedBy: user.id })
    .onConflictDoNothing({ target: [rediscoveryDismissals.jobId, rediscoveryDismissals.candidateId] });
  return true;
}

/** Bring a dismissed applicant back. Safe to repeat. */
export async function undismissCandidate(user: SessionUser, jobId: string, candidateId: string): Promise<boolean> {
  if (!(await canChangeDismissal(user, jobId, candidateId))) return false;
  await db()
    .delete(rediscoveryDismissals)
    .where(and(eq(rediscoveryDismissals.jobId, jobId), eq(rediscoveryDismissals.candidateId, candidateId)));
  return true;
}
