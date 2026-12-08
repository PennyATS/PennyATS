import { and, desc, eq, exists, gte, ilike, inArray, isNotNull, lt, not, or, sql, type SQL } from "drizzle-orm";
import { activity, applicationNotes, applications, candidates, notes, stages } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { visibleJobIds } from "./hiring";
import { can } from "./permissions";
import { likePattern, parseQuery, type QueryNode } from "./search-query";
import { isUuid } from "./validation";
import { rankingPlan, SEARCH_FIELD_WEIGHTS, type CandidateSearchSort } from "./candidate-ranking";

/** Candidate list filters. All optional; they combine with AND. Kept in the URL. */
export type CandidateFilters = {
  /** Boolean search over profile, tags, resume, notes, and activity. */
  q?: string;
  sort?: CandidateSearchSort;
  name?: string;
  email?: string;
  source?: string;
  job?: string;
  /** Stage name, matched case-insensitively so it works across jobs. */
  stage?: string;
  status?: "active" | "hired" | "rejected" | "withdrawn";
  tag?: string;
  /** Added on or after / before, as YYYY-MM-DD. */
  from?: string;
  to?: string;
};

const KEYS = ["q", "name", "email", "source", "job", "stage", "status", "tag", "from", "to", "sort"] as const;
const STATUSES = ["active", "hired", "rejected", "withdrawn"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function readFilters(params: Record<string, string | string[] | undefined> | URLSearchParams): CandidateFilters {
  const get = (k: string) => {
    const v = params instanceof URLSearchParams ? params.get(k) : params[k];
    const s = (Array.isArray(v) ? v[0] : v)?.trim();
    return s ? s.slice(0, 200) : undefined;
  };
  const status = get("status");
  const from = get("from");
  const to = get("to");
  const job = get("job");
  return {
    q: get("q"),
    sort: get("sort") === "newest" ? "newest" : get("sort") === "relevance" ? "relevance" : undefined,
    name: get("name"),
    email: get("email"),
    source: get("source"),
    job: job && isUuid(job) ? job : undefined,
    stage: get("stage"),
    status: (STATUSES as readonly string[]).includes(status ?? "") ? (status as CandidateFilters["status"]) : undefined,
    tag: get("tag")?.replace(/^#/, "").toLowerCase(),
    from: from && DATE.test(from) ? from : undefined,
    to: to && DATE.test(to) ? to : undefined,
  };
}

/** The filters as a query string (no leading "?"), for links that keep the list context. */
export function filtersQuery(filters: CandidateFilters): string {
  const params = new URLSearchParams();
  for (const k of KEYS) {
    const v = filters[k];
    if (v) params.set(k, v);
  }
  return params.toString();
}

export function hasFilters(filters: CandidateFilters): boolean {
  return KEYS.some((k) => k !== "sort" && Boolean(filters[k]));
}

/** SQL for one search term: anywhere in the profile, resume, notes, or application history. */
function termMatches(term: string, jobIds: string[] | null, phoneScreens: boolean, noteText: boolean, applicationText: boolean): SQL {
  const p = likePattern(term);
  // The GIN path handles complete lexical terms. ILIKE remains authoritative for
  // phrases, punctuation, and partial words, preserving the existing candidate set.
  const lexical = /^[\p{L}\p{N}]+$/u.test(term) ? sql`plainto_tsquery('simple', ${term})` : null;
  const visibleApps = jobIds ? inArray(applications.jobId, jobIds) : undefined;
  return sql`coalesce(${or(
    lexical ? sql`${candidates.searchVector} @@ ${lexical}` : undefined,
    ilike(candidates.fullName, p),
    ilike(candidates.email, p),
    ilike(candidates.phone, p),
    ilike(candidates.location, p),
    ilike(candidates.source, p),
    sql`array_to_string(${candidates.tags}, ' ') ilike ${p}`,
    ilike(candidates.resumeText, p),
    noteText ? exists(
      db()
        .select({ x: sql`1` })
        .from(notes)
        .where(and(eq(notes.candidateId, candidates.id), or(
          lexical ? sql`${notes.searchVector} @@ ${lexical}` : undefined,
          ilike(notes.body, p),
        ))),
    ) : undefined,
    // Rejection reasons and other application history, on jobs the user can see.
    applicationText ? exists(
      db()
        .select({ x: sql`1` })
        .from(applications)
        .where(
          and(
            eq(applications.candidateId, candidates.id),
            visibleApps,
            or(
              lexical ? sql`${applications.searchVector} @@ ${lexical}` : undefined,
              ilike(applications.rejectionReason, p),
              // Phone screen notes, kept even after a rejection. Only for people who may read
              // them (#97), so a search can't reveal what they say.
              phoneScreens
                ? exists(
                    db()
                      .select({ x: sql`1` })
                      .from(applicationNotes)
                      .where(and(eq(applicationNotes.applicationId, applications.id), or(
                        lexical ? sql`${applicationNotes.searchVector} @@ ${lexical}` : undefined,
                        ilike(applicationNotes.body, p),
                      ))),
                  )
                : undefined,
              exists(
                db()
                  .select({ x: sql`1` })
                  .from(activity)
                  .where(and(eq(activity.applicationId, applications.id), sql`${activity.data}::text ilike ${p}`)),
              ),
            ),
          ),
        ),
    ) : undefined,
  )!}, false)`;
}

function compile(node: QueryNode, jobIds: string[] | null, phoneScreens: boolean, noteText: boolean, applicationText: boolean): SQL {
  switch (node.type) {
    case "term":
      return termMatches(node.value, jobIds, phoneScreens, noteText, applicationText);
    case "not":
      return not(compile(node.node, jobIds, phoneScreens, noteText, applicationText));
    case "and":
      return and(...node.nodes.map((n) => compile(n, jobIds, phoneScreens, noteText, applicationText)))!;
    case "or":
      return or(...node.nodes.map((n) => compile(n, jobIds, phoneScreens, noteText, applicationText)))!;
  }
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

/** WHERE clause for the filters, limited to what the user may see. Null when they see nothing. Shared with the API. */
export async function candidateWhere(user: SessionUser, filters: CandidateFilters, includeNoteText = true, includeApplicationText = true): Promise<SQL | null> {
  const ids = await visibleJobIds(user);
  if (ids !== null && ids.length === 0) return null;
  const query = filters.q ? parseQuery(filters.q) : null;
  const canReadNotes = includeNoteText && can(user, "notes.view");
  const canReadApplications = includeApplicationText && can(user, "applications.view");
  const canReadPhoneScreens = includeNoteText && canReadApplications && can(user, "notes.phone_screen.read");
  let noteEvidence = canReadNotes;
  let applicationEvidence = canReadApplications;
  let phoneEvidence = canReadPhoneScreens;
  if (query?.type === "term") {
    const term = query.value;
    const pattern = likePattern(term);
    const lexical = /^[\p{L}\p{N}]+$/u.test(term) ? sql`plainto_tsquery('simple', ${term})` : null;
    const visibleApps = ids === null ? undefined : inArray(applications.jobId, ids);
    const noteVisible = ids === null ? undefined : exists(db().select({ x: sql`1` }).from(applications).where(and(
      eq(applications.candidateId, notes.candidateId), visibleApps,
    )));
    const [noteHit, rejectionHit, screenHit, activityHit] = await Promise.all([
      canReadNotes ? db().select({ x: sql`1` }).from(notes).where(and(noteVisible, or(
        lexical ? sql`${notes.searchVector} @@ ${lexical}` : undefined, ilike(notes.body, pattern),
      ))).limit(1).then((rows) => rows.length > 0) : Promise.resolve(false),
      canReadApplications ? db().select({ x: sql`1` }).from(applications).where(and(visibleApps, or(
        lexical ? sql`${applications.searchVector} @@ ${lexical}` : undefined, ilike(applications.rejectionReason, pattern),
      ))).limit(1).then((rows) => rows.length > 0) : Promise.resolve(false),
      canReadPhoneScreens ? db().select({ x: sql`1` }).from(applicationNotes)
        .innerJoin(applications, eq(applications.id, applicationNotes.applicationId))
        .where(and(visibleApps, or(
          lexical ? sql`${applicationNotes.searchVector} @@ ${lexical}` : undefined, ilike(applicationNotes.body, pattern),
        ))).limit(1).then((rows) => rows.length > 0) : Promise.resolve(false),
      // A global miss proves there can be no visible match. A global hit only
      // retains the normal scoped EXISTS branch below; it never widens results.
      canReadApplications ? db().select({ x: sql`1` }).from(activity)
        .where(and(
          /^[a-z0-9]{3,}$/i.test(term)
            ? sql`pennyats_search_grams(${activity.data}::text) @> pennyats_search_grams(${term})`
            : undefined,
          sql`${activity.data}::text ilike ${pattern}`,
        ))
        .limit(1).then((rows) => rows.length > 0) : Promise.resolve(false),
    ]);
    noteEvidence = noteHit;
    phoneEvidence = screenHit;
    applicationEvidence = rejectionHit || screenHit || activityHit;
  }

  // Application-level filters apply to one application, so "job X in stage Y" means the same one.
  const appConditions = [
    filters.job ? eq(applications.jobId, filters.job) : undefined,
    filters.status ? eq(applications.status, filters.status) : undefined,
    filters.stage ? sql`lower(${stages.name}) = ${filters.stage.toLowerCase()}` : undefined,
  ].filter(Boolean);
  const visible = ids ? inArray(applications.jobId, ids) : undefined;
  const needsApp = appConditions.length > 0 || ids !== null;

  return and(
    filters.name ? ilike(candidates.fullName, likePattern(filters.name)) : undefined,
    filters.email ? ilike(candidates.email, likePattern(filters.email)) : undefined,
    filters.source ? sql`lower(${candidates.source}) = ${filters.source.toLowerCase()}` : undefined,
    filters.tag ? sql`exists (select 1 from unnest(${candidates.tags}) as t(v) where lower(t.v) = ${filters.tag})` : undefined,
    filters.from ? gte(candidates.createdAt, sql`${addDays(filters.from, 0)}::timestamptz`) : undefined,
    filters.to ? lt(candidates.createdAt, sql`${addDays(filters.to, 1)}::timestamptz`) : undefined,
    query ? compile(query, ids, phoneEvidence, noteEvidence, applicationEvidence) : undefined,
    // Interviewers only see candidates with an application on one of their jobs.
    needsApp
      ? exists(
          db()
            .select({ x: sql`1` })
            .from(applications)
            .leftJoin(stages, eq(stages.id, applications.stageId))
            .where(and(eq(applications.candidateId, candidates.id), visible, ...appConditions)),
        )
      : undefined,
  ) ?? sql`true`;
}

export type CandidateListRow = {
  id: string;
  name: string;
  email: string | null;
  source: string | null;
  tags: string[];
  createdAt: Date;
  matchReasons: CandidateMatchReason[];
};

/**
 * Rank only already-authorized candidates. The Boolean WHERE clause remains
 * unchanged. Each positive term contributes separately, avoiding an AND
 * requirement inside an individual field when terms occur across fields.
 * Application evidence is scoped to visible jobs and phone-screen permission.
 * No activity JSON, EEO, or hidden evidence contributes to this score.
 */
export async function candidateRank(user: SessionUser, filters: CandidateFilters, includeNoteText = true, includeApplicationText = true): Promise<SQL<number>> {
  const plan = rankingPlan(filters.q, filters.sort);
  if (plan.sort === "newest") return sql<number>`0::real`;
  const ids = await visibleJobIds(user);
  if (ids !== null && ids.length === 0) return sql<number>`0::real`;
  const visible = ids === null ? sql`true` : inArray(applications.jobId, ids);
  const phoneScreens = includeNoteText && includeApplicationText && can(user, "applications.view") && can(user, "notes.phone_screen.read");
  const field = (vector: SQL, value: SQL, weight: string, term: string) => sql`(
    ts_rank_cd(${vector}, phraseto_tsquery('simple', ${term}))
    + case when coalesce(${value}, '') ilike ${likePattern(term)} then
        case ${weight} when 'A' then 0.1 when 'B' then 0.04 else 0.02 end
      else 0 end
  )`;
  // For a single positive term, one small probe per permitted evidence table
  // avoids thousands of empty correlated rank lookups on profile-only searches.
  // Multi-term queries retain the full SQL rank so no term is missed.
  let noteAvailable = true;
  let rejectionAvailable = true;
  let screenAvailable = true;
  if (plan.terms.length === 1) {
    const term = plan.terms[0];
    const pattern = likePattern(term);
    const noteVisible = ids === null ? undefined : exists(db().select({ x: sql`1` }).from(applications).where(and(
      eq(applications.candidateId, notes.candidateId), inArray(applications.jobId, ids),
    )));
    const [noteHit, rejectionHit, screenHit] = await Promise.all([
      includeNoteText && can(user, "notes.view")
        ? db().select({ id: notes.id }).from(notes).where(and(noteVisible, or(
          sql`${notes.searchVector} @@ phraseto_tsquery('simple', ${term})`, ilike(notes.body, pattern),
        ))).limit(1).then((rows) => rows.length > 0)
        : Promise.resolve(false),
      includeApplicationText && can(user, "applications.view")
        ? db().select({ id: applications.id }).from(applications).where(and(visible, or(
          sql`${applications.searchVector} @@ phraseto_tsquery('simple', ${term})`, ilike(applications.rejectionReason, pattern),
        ))).limit(1).then((rows) => rows.length > 0)
        : Promise.resolve(false),
      phoneScreens
        ? db().select({ id: applicationNotes.id }).from(applicationNotes)
          .innerJoin(applications, eq(applications.id, applicationNotes.applicationId))
          .where(and(visible, or(
            sql`${applicationNotes.searchVector} @@ phraseto_tsquery('simple', ${term})`, ilike(applicationNotes.body, pattern),
          ))).limit(1).then((rows) => rows.length > 0)
        : Promise.resolve(false),
    ]);
    noteAvailable = noteHit;
    rejectionAvailable = rejectionHit;
    screenAvailable = screenHit;
  }
  const scores = plan.terms.map((term) => {
    const name = field(sql`${candidates.searchVector}`, sql`${candidates.fullName}`, SEARCH_FIELD_WEIGHTS.name, term);
    const tags = sql`case when array_to_string(${candidates.tags}, ' ') ilike ${likePattern(term)} then 0.1 else 0 end`;
    const resume = sql`case when ${candidates.resumeText} ilike ${likePattern(term)} then 0.04 else 0 end`;
    const note = field(sql`${notes.searchVector}`, sql`${notes.body}`, SEARCH_FIELD_WEIGHTS.note, term);
    const rejection = field(sql`${applications.searchVector}`, sql`${applications.rejectionReason}`, SEARCH_FIELD_WEIGHTS.rejection, term);
    const screen = field(sql`${applicationNotes.searchVector}`, sql`${applicationNotes.body}`, SEARCH_FIELD_WEIGHTS.note, term);
    return sql`(${name} + ${tags} + ${resume}
      + ${includeNoteText && can(user, "notes.view") && noteAvailable ? sql`coalesce((select max(${note}) from ${notes} where ${notes.candidateId} = ${candidates.id}), 0)` : sql`0`}
      + ${includeApplicationText && can(user, "applications.view") && rejectionAvailable ? sql`coalesce((select max(${rejection}) from ${applications}
          where ${applications.candidateId} = ${candidates.id} and ${visible}), 0)` : sql`0`}
      + ${phoneScreens && screenAvailable ? sql`coalesce((select max(${screen}) from ${applicationNotes}
          join ${applications} on ${applications.id} = ${applicationNotes.applicationId}
          where ${applications.candidateId} = ${candidates.id} and ${visible}), 0)` : sql`0`})`;
  });
  return sql<number>`(${sql.join(scores, sql` + `)})::real`.mapWith(Number);
}

export type CandidateMatchReason = { field: string; snippet: string };

function matchSnippet(value: SQL, term: string): SQL {
  // Plain text only. A caller must render this as text, never HTML.
  return sql`case when coalesce(${value}, '') ilike ${likePattern(term)}
    then case when to_tsvector('simple', coalesce(${value}, '')) @@ phraseto_tsquery('simple', ${term})
      then left(ts_headline('simple', ${value}, phraseto_tsquery('simple', ${term}),
        'StartSel=, StopSel=, MaxWords=24, MinWords=6, MaxFragments=1'), 180)
      else substring(${value} from greatest(strpos(lower(${value}), lower(${term})) - 40, 1) for 180) end
    else null end`;
}

/** Reasons reuse the same visibility rules as Boolean search and ranking. */
export async function candidateMatchReasons(user: SessionUser, filters: CandidateFilters, includeNoteText = true, includeApplicationText = true): Promise<SQL<CandidateMatchReason[]>> {
  const terms = rankingPlan(filters.q, filters.sort).terms;
  if (!terms.length) return sql<CandidateMatchReason[]>`'[]'::jsonb`;
  const ids = await visibleJobIds(user);
  if (ids !== null && ids.length === 0) return sql<CandidateMatchReason[]>`'[]'::jsonb`;
  const visible = ids === null ? sql`true` : inArray(applications.jobId, ids);
  const phoneScreens = includeNoteText && includeApplicationText && can(user, "applications.view") && can(user, "notes.phone_screen.read");
  const entries: SQL[] = [];
  for (const term of terms) {
    const add = (field: string, value: SQL) => entries.push(sql`jsonb_build_object('field', ${field}::text, 'snippet', ${value})`);
    add("Name", matchSnippet(sql`${candidates.fullName}`, term));
    add("Tags", matchSnippet(sql`array_to_string(${candidates.tags}, ' ')`, term));
    add("Resume", matchSnippet(sql`${candidates.resumeText}`, term));
    if (includeNoteText && can(user, "notes.view")) add("Note", sql`(select ${matchSnippet(sql`${notes.body}`, term)} from ${notes}
      where ${notes.candidateId} = ${candidates.id} and ${notes.body} ilike ${likePattern(term)}
      order by ${notes.id} limit 1)`);
    if (includeApplicationText && can(user, "applications.view")) add("Rejection reason", sql`(select ${matchSnippet(sql`${applications.rejectionReason}`, term)} from ${applications}
      where ${applications.candidateId} = ${candidates.id} and ${visible}
      and ${applications.rejectionReason} ilike ${likePattern(term)} order by ${applications.id} limit 1)`);
    if (phoneScreens && includeNoteText) add("Phone screen", sql`(select ${matchSnippet(sql`${applicationNotes.body}`, term)}
      from ${applicationNotes} join ${applications} on ${applications.id} = ${applicationNotes.applicationId}
      where ${applications.candidateId} = ${candidates.id} and ${visible}
      and ${applicationNotes.body} ilike ${likePattern(term)} order by ${applicationNotes.id} limit 1)`);
    // Other profile fields are searchable, but do not expose raw contact or activity values in reasons.
    for (const [label, value] of [["Email", candidates.email], ["Phone", candidates.phone],
      ["Location", candidates.location], ["Source", candidates.source]] as const) {
      add(label, sql`case when ${value} ilike ${likePattern(term)} then 'Matched profile field' else null end`);
    }
    if (includeApplicationText && can(user, "applications.view")) add("Application history", sql`case when exists (select 1 from ${activity}
      join ${applications} on ${applications.id} = ${activity.applicationId}
      where ${applications.candidateId} = ${candidates.id} and ${visible}
      and ${activity.data}::text ilike ${likePattern(term)}) then 'Matched application history' else null end`);
  }
  const arrays: SQL[] = [];
  for (let i = 0; i < entries.length; i += 50) {
    arrays.push(sql`jsonb_build_array(${sql.join(entries.slice(i, i + 50), sql`, `)})`);
  }
  return sql<CandidateMatchReason[]>`coalesce((select jsonb_agg(item order by position) from (
    select item, min(position) as position
    from jsonb_array_elements(${sql.join(arrays, sql` || `)}) with ordinality as evidence(item, position)
    where item->>'snippet' is not null group by item order by min(position) limit 8
  ) as matched), '[]'::jsonb)`;
}

/** Evaluate expensive snippets only for candidates on the returned page. */
export async function pageMatchReasons(
  user: SessionUser,
  filters: CandidateFilters,
  candidateIds: string[],
  includeNoteText = true,
  includeApplicationText = true,
): Promise<Map<string, CandidateMatchReason[]>> {
  if (!candidateIds.length || !rankingPlan(filters.q, filters.sort).terms.length) return new Map();
  // The first page query already selected these IDs by q. Recheck current
  // visibility here without running the full Boolean search a second time.
  const where = await candidateWhere(user, { ...filters, q: undefined }, includeNoteText, includeApplicationText);
  if (!where) return new Map();
  const reasons = await candidateMatchReasons(user, filters, includeNoteText, includeApplicationText);
  const rows = await db().select({ id: candidates.id, matchReasons: reasons })
    .from(candidates).where(and(inArray(candidates.id, candidateIds), where));
  return new Map(rows.map((row) => [row.id, row.matchReasons]));
}

/** Candidates matching the filters, relevance first when requested. */
export async function searchCandidates(
  user: SessionUser,
  filters: CandidateFilters,
  limit: number,
): Promise<CandidateListRow[]> {
  const where = await candidateWhere(user, filters);
  if (!where) return [];
  const rank = await candidateRank(user, filters);
  const rows = await db()
    .select({
      id: candidates.id,
      name: candidates.fullName,
      email: candidates.email,
      source: candidates.source,
      tags: candidates.tags,
      createdAt: candidates.createdAt,
    })
    .from(candidates)
    .where(where)
    .orderBy(desc(rank), desc(sql`date_trunc('milliseconds', ${candidates.createdAt})`), desc(candidates.id))
    .limit(limit);
  const reasons = await pageMatchReasons(user, filters, rows.map((row) => row.id));
  return rows.map((row) => ({ ...row, matchReasons: reasons.get(row.id) ?? [] }));
}

/**
 * Previous and next candidate around `current` in the filtered list, for fast review.
 * If the current candidate has dropped out of the list (say, just rejected while
 * reviewing active candidates), neighbors are where they would sort.
 */
export async function reviewNeighbors(
  user: SessionUser,
  filters: CandidateFilters,
  current: { id: string; createdAt: Date },
): Promise<{ prev: string | null; next: string | null; position: number | null; total: number }> {
  const where = await candidateWhere(user, filters);
  if (!where) return { prev: null, next: null, position: null, total: 0 };
  const rank = await candidateRank(user, filters);
  const rows = await db()
    .select({ id: candidates.id, createdAt: candidates.createdAt, rank })
    .from(candidates)
    .where(where)
    .orderBy(desc(rank), desc(sql`date_trunc('milliseconds', ${candidates.createdAt})`), desc(candidates.id));
  const index = rows.findIndex((r) => r.id === current.id);
  if (index >= 0) {
    return { prev: rows[index - 1]?.id ?? null, next: rows[index + 1]?.id ?? null, position: index + 1, total: rows.length };
  }
  // If relevance is active, a dropped-out candidate has no reliable position.
  // Do not invent a date-based position in a differently sorted list.
  if (rankingPlan(filters.q, filters.sort).sort === "relevance") {
    return { prev: null, next: null, position: null, total: rows.length };
  }
  // Sorted newest first, ties by id descending.
  const after = rows.findIndex(
    (r) => r.createdAt < current.createdAt || (r.createdAt.getTime() === current.createdAt.getTime() && r.id < current.id),
  );
  const insert = after === -1 ? rows.length : after;
  return { prev: rows[insert - 1]?.id ?? null, next: rows[insert]?.id ?? null, position: null, total: rows.length };
}

/** Distinct values for the filter dropdowns, limited to what the user can see. */
export async function filterOptions(user: SessionUser) {
  const ids = await visibleJobIds(user);
  if (ids !== null && ids.length === 0) return { sources: [], stages: [], tags: [] };
  const visible = ids ? inArray(applications.jobId, ids) : undefined;
  const seen = ids
    ? exists(db().select({ x: sql`1` }).from(applications).where(and(eq(applications.candidateId, candidates.id), visible)))
    : undefined;
  const [sources, stageNames, tags] = await Promise.all([
    db().selectDistinct({ v: candidates.source }).from(candidates).where(and(isNotNull(candidates.source), seen)),
    db().selectDistinct({ v: stages.name }).from(stages).where(ids ? inArray(stages.jobId, ids) : undefined),
    db()
      .selectDistinct({ v: sql<string>`unnest(${candidates.tags})` })
      .from(candidates)
      .where(seen),
  ]);
  const sorted = (rows: { v: string | null }[]) =>
    [...new Set(rows.map((r) => r.v).filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b));
  // Stage names repeat per job; collapse case variants.
  const stageList = [...new Map(stageNames.map((r) => [r.v.toLowerCase(), r.v])).values()].sort((a, b) => a.localeCompare(b));
  return { sources: sorted(sources), stages: stageList, tags: sorted(tags) };
}
