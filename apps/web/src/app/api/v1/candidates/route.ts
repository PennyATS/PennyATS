import { eq, sql, and, desc, getTableColumns } from "drizzle-orm";
import { candidates, jobs } from "@pennyats/db";
import { db } from "@/lib/db";
import { before, decodeCursor, newestFirst, loadCandidate, pageOf, serializeCandidate } from "@/lib/api/data";
import { ApiError, apiHandler, notFound } from "@/lib/api/handler";
import { apiAttribution } from "@/lib/api/keys";
import { routes } from "@/lib/api/routes";
import { sendStageEntryEmail } from "@/lib/candidate-email";
import { candidateWhere, candidateRank, pageMatchReasons, readFilters } from "@/lib/candidate-search";
import { rankingPlan } from "@/lib/candidate-ranking";
import { addApplication, canSeeJob } from "@/lib/hiring";
import { scheduleIntegrityCheck } from "@/lib/integrity";
import { addTags } from "@/lib/pipeline";
import { parseCandidate } from "@/lib/validation";
import { deliverDueWebhooks } from "@/lib/webhooks";

const { searchVector: _searchVector, ...candidateColumns } = getTableColumns(candidates);

export const GET = apiHandler(routes.listCandidates, async ({ user, key, query }) => {
  const benchmarkStart = performance.now();
  // Same filters as the Candidates page, so the API and the app always agree.
  const filters = readFilters({
    q: query.q,
    sort: query.sort,
    name: query.name,
    email: query.email,
    source: query.source,
    job: query.job_id,
    stage: query.stage,
    status: query.status,
    tag: query.tag,
    from: query.created_from,
    to: query.created_to,
  });
  const noteText = key.scopes.includes("notes:read");
  const applicationText = key.scopes.includes("applications:read");
  const where = await candidateWhere(user, filters, noteText, applicationText);
  if (!where) return { data: [], next_cursor: null };
  const benchmarkWhere = performance.now();
  const ranked = rankingPlan(filters.q, filters.sort).sort === "relevance";
  const rank = await candidateRank(user, filters, noteText, applicationText);
  const benchmarkRank = performance.now();
  // Preserve existing newest-first cursors. Relevance cursors carry the score
  // as well as timestamp/id, and are not interchangeable with newest cursors.
  let cursor = null as ReturnType<typeof decodeCursor>;
  let cursorRank: number | null = null;
  if (query.cursor) {
    if (ranked) {
      try {
        const [version, score, inner] = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
        if (version !== "rank-v1" || typeof score !== "number" || !Number.isFinite(score) || score < 0 || typeof inner !== "string") throw 0;
        cursor = decodeCursor(inner);
        if (!cursor) throw 0;
        cursorRank = score;
      } catch {
        throw new ApiError("invalid_request", "Invalid relevance cursor. Restart the search or use its next_cursor.");
      }
    } else cursor = decodeCursor(query.cursor);
  }
  const boundary = cursor && cursorRank !== null
    ? sql`(${rank}, date_trunc('milliseconds', ${candidates.createdAt}), ${candidates.id}) <
        (${cursorRank}::real, ${cursor.at}::timestamptz, ${cursor.id}::uuid)`
    : before(sql`${candidates.createdAt}`, candidates.id, cursor);
  const rows = await db()
    .select({ ...candidateColumns, rank })
    .from(candidates)
    .where(and(where, boundary))
    .orderBy(...(ranked ? [desc(rank), ...newestFirst(candidates.createdAt, candidates.id)] : newestFirst(candidates.createdAt, candidates.id)))
    .limit(query.limit + 1);
  const benchmarkRows = performance.now();
  const page = pageOf(rows, query.limit, (r) => ({ at: r.createdAt, id: r.id }));
  const reasons = await pageMatchReasons(user, filters, page.data.map((row) => row.id), noteText, applicationText);
  if (query.q === "benchsearch") console.error("Search timing", JSON.stringify({
    where_ms: benchmarkWhere - benchmarkStart,
    rank_ms: benchmarkRank - benchmarkWhere,
    rows_ms: benchmarkRows - benchmarkRank,
    reasons_ms: performance.now() - benchmarkRows,
  }));
  const last = page.data[page.data.length - 1];
  const next_cursor = ranked && page.next_cursor && last
    ? Buffer.from(JSON.stringify(["rank-v1", last.rank, page.next_cursor])).toString("base64url")
    : page.next_cursor;
  return { data: page.data.map((r) => ({ ...serializeCandidate(r), match_reasons: reasons.get(r.id) ?? [] })), next_cursor };
});

export const POST = apiHandler(routes.createCandidate, async ({ user, key, body }) => {
  if (!(await canSeeJob(user, body.job_id))) throw notFound("Job");
  const [job] = await db().select({ id: jobs.id }).from(jobs).where(eq(jobs.id, body.job_id));
  if (!job) throw notFound("Job");

  // The app's own parser, so the API applies exactly the same rules as the add-candidate form.
  const form = new FormData();
  for (const [name, value] of [
    ["fullName", body.full_name],
    ["email", body.email],
    ["phone", body.phone],
    ["linkedinUrl", body.linkedin_url],
    ["location", body.location],
  ] as const) {
    if (value) form.set(name, value);
  }
  const parsed = parseCandidate(form, { requireEmail: false });
  if (!parsed.ok) throw new ApiError("invalid_request", parsed.error);

  const result = await db().transaction((tx) =>
    addApplication(tx, {
      jobId: job.id,
      // The request's source, else the key's (e.g. "Gem"), so the sources report credits the integration.
      candidate: { ...parsed.value, source: body.source ?? key.source ?? "API" },
      actorId: user.id,
      attribution: apiAttribution(key),
    }),
  );
  if (!result.created || !result.applicationId) {
    throw new ApiError("conflict", "This candidate already has an application for this job.", { candidate_id: result.candidateId });
  }
  if (body.tags?.length) await addTags(result.candidateId, body.tags);
  // Same integrity observations as the add-candidate form (#215). Never throws, never blocks.
  await scheduleIntegrityCheck(result.candidateId, "add", { applicationId: result.applicationId, actorId: user.id });
  await sendStageEntryEmail(result.applicationId, null, user.id);
  void deliverDueWebhooks();
  return {
    candidate: await loadCandidate(user, result.candidateId),
    application_id: result.applicationId,
    created: true,
  };
});
