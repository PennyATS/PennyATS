import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { applications, jobs, stages } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { filtersQuery, readFilters, searchCandidates } from "./candidate-search";
import { CANDIDATE_QUERY_MIN, CANDIDATE_RESULT_LIMIT } from "./command-palette";
import { db } from "./db";
import { myJobIds, visibleJobIds } from "./hiring";
import { can } from "./permissions";

/*
 * Data for the command palette (#249). It adds no search or visibility rules of its own: jobs come
 * from `visibleJobIds` (which leaves out confidential jobs the person isn't on) and candidates from
 * `searchCandidates` with the same filters the Candidates page reads from `?q=`, so the palette
 * lists exactly the people that page would, in the same order.
 */

export type PaletteJob = { id: string; title: string; detail: string | null };

export type PaletteCandidate = {
  id: string;
  name: string;
  email: string | null;
  /** Their current application on a job this person can see. */
  job: string | null;
  stage: string | null;
  href: string;
};

/** Open jobs this person can see, by title. */
export async function paletteJobs(user: SessionUser): Promise<PaletteJob[]> {
  const ids = await visibleJobIds(user);
  if (ids !== null && ids.length === 0) return [];
  // When visibleJobIds returns null for someone without jobs.view_confidential, either every
  // confidential job is on their team or RLS hid the confidential inventory. Never list a
  // confidential job they are not on (#249), without changing visibleJobIds' null meaning for
  // orphan candidates elsewhere.
  let scope = ids ? inArray(jobs.id, ids) : undefined;
  if (!ids && !can(user, "jobs.view_confidential")) {
    const team = await myJobIds(user.id);
    scope = or(eq(jobs.confidential, false), team.length ? inArray(jobs.id, team) : sql`false`);
  }
  const rows = await db()
    .select({ id: jobs.id, title: jobs.title, department: jobs.department, location: jobs.location })
    .from(jobs)
    .where(and(eq(jobs.status, "open"), scope))
    .orderBy(asc(jobs.title))
    .limit(500);
  return rows.map((j) => ({ id: j.id, title: j.title, detail: [j.department, j.location].filter(Boolean).join(" · ") || null }));
}

/**
 * The first candidates the Candidates page lists for `?q=query`, or null when this person can't
 * search candidates at all (the route answers 403).
 */
export async function paletteCandidates(user: SessionUser, query: string): Promise<PaletteCandidate[] | null> {
  if (!can(user, "candidates.view")) return null;
  const filters = readFilters({ q: query });
  if (!filters.q || filters.q.length < CANDIDATE_QUERY_MIN) return [];

  const rows = await searchCandidates(user, filters, CANDIDATE_RESULT_LIMIT);
  if (rows.length === 0) return [];
  const context = filtersQuery(filters);

  const ids = await visibleJobIds(user);
  const apps = await db()
    .select({ candidateId: applications.candidateId, job: jobs.title, stage: stages.name })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(stages, eq(stages.id, applications.stageId))
    .where(and(inArray(applications.candidateId, rows.map((r) => r.id)), ids ? inArray(applications.jobId, ids) : undefined))
    // Active applications first, then the most recently moved.
    .orderBy(sql`${applications.status} = 'active' desc`, desc(applications.stageChangedAt));
  const current = new Map<string, { job: string; stage: string | null }>();
  for (const a of apps) if (!current.has(a.candidateId)) current.set(a.candidateId, { job: a.job, stage: a.stage });

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    job: current.get(r.id)?.job ?? null,
    stage: current.get(r.id)?.stage ?? null,
    // Links into a profile carry the list's query, so its next / previous arrows follow this search.
    href: `/candidates/${r.id}?${context}`,
  }));
}
