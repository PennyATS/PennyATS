/**
 * Row-level security (#119), straight against Postgres as the app's restricted role: each role's
 * flags try cross-job reads and writes and must be denied. Also times the main list queries
 * with and without RLS; the numbers are printed for docs/rls.md.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { agencies, agencyJobAssignments, agencyRecruiters, applicationAnswers, applicationNotes, applications, candidateAliases, candidateDocumentFingerprints, candidates, createRlsDb, hires, jobTeam, listAgencyJobs, notes, candidateEeoResponses, candidateTextFingerprints, candidateEmailVerifications, integrityCheckRuns, integrityFindingEvidence, integrityFindings, integrityReviews, integritySubmissionEvents, jobs, postgres, privacyRequests, rediscoveryDismissals, scorecards, stages, workflowRules } from "@pennyats/db";
import { expect, test } from "./fixtures";
import { db, seededUsers } from "./api-helpers";

test.describe.configure({ mode: "serial" });

const appUrl = process.env.APP_DATABASE_URL;
test.skip(!appUrl, "APP_DATABASE_URL is not set; scripts/run-integration.mjs sets it.");

type Settings = { actorId: string | null; flags: string[] };
const app = appUrl ? postgres(appUrl, { max: 2, onnotice: () => {} }) : (null as unknown as postgres.Sql);

/** Run `fn` as the app would: one transaction with the acting user set. */
function as<T>(s: Settings, fn: (sql: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return app.begin(async (sql) => {
    await sql`select set_config('pennyats.actor_id', ${s.actorId ?? ""}, true), set_config('pennyats.flags', ${s.flags.join(",")}, true)`;
    return fn(sql);
  }) as Promise<T>;
}

const INTERVIEWER: string[] = [];
const RECRUITER = ["view_all_jobs", "view_all_scorecards", "phone_screen_read"];
const COORDINATOR = ["view_all_jobs", "phone_screen_read"];
const ADMIN = ["view_all_jobs", "view_confidential", "view_all_scorecards", "phone_screen_read"];

let people: Awaited<ReturnType<typeof seededUsers>>;
let theirJob = "";
let otherJob = "";
let theirApp = "";
let otherApp = "";
let otherCandidate = "";
let eeoCandidate = "";
let confidentialJob = "";

test.beforeAll(async () => {
  people = await seededUsers();
  theirJob = people.interviewerJobIds[0];
  const recruiterJobs = (await db.select({ jobId: jobTeam.jobId }).from(jobTeam).where(eq(jobTeam.userId, people.recruiter.id))).map((r) => r.jobId);
  const [other] = await db.select({ id: jobs.id }).from(jobs)
    .innerJoin(applications, eq(applications.jobId, jobs.id))
    .where(and(notInArray(jobs.id, [...people.interviewerJobIds, ...recruiterJobs]), eq(jobs.confidential, false)))
    .groupBy(jobs.id)
    .having(sql`count(${applications.id}) >= 2`)
    .limit(1);
  otherJob = other.id;
  // An application on the interviewer's job with other people's scorecards and none of theirs.
  const withCards = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(scorecards, eq(scorecards.applicationId, applications.id))
    .where(and(eq(applications.jobId, theirJob), ne(scorecards.authorId, people.interviewer.id)))
    .limit(20);
  const mine = await db.select({ applicationId: scorecards.applicationId }).from(scorecards).where(eq(scorecards.authorId, people.interviewer.id));
  theirApp = withCards.map((r) => r.id).find((id) => !mine.some((m) => m.applicationId === id)) ?? withCards[0].id;
  const [o] = await db.select({ id: applications.id, candidateId: applications.candidateId }).from(applications).where(eq(applications.jobId, otherJob)).limit(1);
  otherApp = o.id;
  eeoCandidate = o.candidateId;
  // A candidate who only applied to the other job.
  const onlyOther = await db
    .select({ candidateId: applications.candidateId })
    .from(applications)
    .where(eq(applications.jobId, otherJob))
    .limit(50);
  for (const r of onlyOther) {
    const elsewhere = await db.select({ id: applications.id }).from(applications).where(and(eq(applications.candidateId, r.candidateId), inArray(applications.jobId, people.interviewerJobIds)));
    if (!elsewhere.length) {
      otherCandidate = r.candidateId;
      break;
    }
  }
  // A phone screen note on the other job, for the read rule.
  await db.delete(applicationNotes).where(and(eq(applicationNotes.applicationId, otherApp), eq(applicationNotes.kind, "phone_screen")));
  await db.insert(applicationNotes).values({ applicationId: otherApp, kind: "phone_screen", body: "RLS phone screen" });
  const [conf] = await db
    .insert(jobs)
    .values({ title: `RLS confidential ${randomUUID().slice(0, 6)}`, slug: `rls-confidential-${randomUUID()}`, confidential: true, status: "open" })
    .returning({ id: jobs.id });
  confidentialJob = conf.id;
  await db.insert(stages).values({ jobId: confidentialJob, name: "Applied", position: 0 });
});

test.afterAll(async () => {
  await db.delete(jobs).where(eq(jobs.id, confidentialJob));
  await app?.end();
});

test("with no acting user and no system flag, every protected table is empty", async () => {
  const rows = await as({ actorId: null, flags: [] }, (sql) => sql`
    select (select count(*) from candidates)::int as candidates, (select count(*) from applications)::int as applications,
           (select count(*) from scorecards)::int as scorecards, (select count(*) from jobs)::int as jobs`);
  expect(rows[0]).toEqual({ candidates: 0, applications: 0, scorecards: 0, jobs: 0 });
  const system = await as({ actorId: null, flags: ["system"] }, (sql) => sql`select count(*)::int as n from applications`);
  expect(system[0].n).toBeGreaterThan(0);
});

test("stored search vectors populate and refresh on write behind candidate RLS", async () => {
  const id = randomUUID();
  const term = `vector${randomUUID().replace(/-/g, "")}`;
  const [candidate] = await db.insert(candidates).values({ id, fullName: `Search ${term}` }).returning({ id: candidates.id });
  try {
    await db.insert(applications).values({ candidateId: candidate.id, jobId: theirJob });
    const visible = await as({ actorId: people.interviewer.id, flags: INTERVIEWER }, (query) => query`
      select id from candidates where id = ${id} and search_vector @@ plainto_tsquery('simple', ${term})`);
    expect(visible).toHaveLength(1);
    const hidden = await as({ actorId: null, flags: [] }, (query) => query`
      select id from candidates where id = ${id} and search_vector @@ plainto_tsquery('simple', ${term})`);
    expect(hidden).toHaveLength(0);
    await db.update(candidates).set({ fullName: "Search changed" }).where(eq(candidates.id, id));
    const refreshed = await db.select({ found: sql<boolean>`${candidates.searchVector} @@ plainto_tsquery('simple', ${term})` })
      .from(candidates).where(eq(candidates.id, id));
    expect(refreshed[0].found).toBe(false);
    const indexRows = await db.execute(sql`select indexname from pg_indexes where tablename = 'candidates' and indexname = 'candidates_search_vector_idx'`);
    expect(indexRows).toHaveLength(1);
    const activityIndex = await db.execute(sql`select indexname from pg_indexes where tablename = 'activity' and indexname = 'activity_search_grams_idx'`);
    expect(activityIndex).toHaveLength(1);
    const grams = await db.execute(sql`select pennyats_search_grams('Backend') @> pennyats_search_grams('END') as contains`);
    expect(grams[0].contains).toBe(true);
  } finally {
    await db.delete(candidates).where(eq(candidates.id, id));
  }
});

test("voluntary EEO is system-only; request ledger needs the privacy flag", async () => {
  const requestId = randomUUID();
  await db.insert(candidateEeoResponses).values({ candidateId: eeoCandidate, gender: "Woman" }).onConflictDoUpdate({ target: candidateEeoResponses.candidateId, set: { gender: "Woman" } });
  await db.insert(privacyRequests).values({ id: requestId, candidateId: eeoCandidate, kind: "access", dueAt: new Date(Date.now() + 86400000) });
  try {
    for (const actor of [
      { actorId: people.interviewer.id, flags: INTERVIEWER },
      { actorId: people.recruiter.id, flags: RECRUITER },
      { actorId: people.admin.id, flags: ADMIN },
    ]) {
      const rows = await as(actor, (sql) => sql`select count(*)::int as n from candidate_eeo_responses`);
      expect(rows[0].n).toBe(0);
      const requests = await as(actor, (sql) => sql`select count(*)::int as n from privacy_requests where id = ${requestId}`);
      expect(requests[0].n).toBe(0);
      await expect(as(actor, (sql) => sql`insert into candidate_eeo_responses (candidate_id, gender) values (${randomUUID()}, 'Man')`)).rejects.toThrow(/row-level security|foreign key/);
    }
    const authorized = await as({ actorId: people.admin.id, flags: [...ADMIN, "privacy_requests"] }, (sql) => sql`select count(*)::int as n from privacy_requests where id = ${requestId}`);
    expect(authorized[0].n).toBe(1);
    const system = await as({ actorId: null, flags: ["system"] }, (sql) => sql`select gender from candidate_eeo_responses where candidate_id = ${eeoCandidate}`);
    expect(system[0].gender).toBe("Woman");
  } finally {
    await db.delete(privacyRequests).where(eq(privacyRequests.id, requestId));
    await db.delete(candidateEeoResponses).where(eq(candidateEeoResponses.candidateId, eeoCandidate));
  }
});

test("merged-candidate aliases follow the surviving candidate's visibility; only the system writes them (#311)", async () => {
  const aliasId = randomUUID();
  await db.insert(candidateAliases).values({ id: aliasId, candidateId: otherCandidate, snapshot: { note: "synthetic" } });
  try {
    const interviewer = await as({ actorId: people.interviewer.id, flags: INTERVIEWER }, (sql) => sql`select count(*)::int as n from candidate_aliases where id = ${aliasId}`);
    expect(interviewer[0].n).toBe(0);
    for (const actor of [{ actorId: people.recruiter.id, flags: RECRUITER }, { actorId: people.admin.id, flags: ADMIN }]) {
      const rows = await as(actor, (sql) => sql`select count(*)::int as n from candidate_aliases where id = ${aliasId}`);
      expect(rows[0].n).toBe(1);
      await expect(as(actor, (sql) => sql`insert into candidate_aliases (id, candidate_id) values (${randomUUID()}, ${otherCandidate})`)).rejects.toThrow(/row-level security/);
      const del = await as(actor, (sql) => sql`delete from candidate_aliases where id = ${aliasId} returning id`);
      expect(del.length).toBe(0);
    }
  } finally {
    await db.delete(candidateAliases).where(eq(candidateAliases.id, aliasId));
  }
});

test("interviewer: only their jobs, for reads and writes", async () => {
  const me = { actorId: people.interviewer.id, flags: INTERVIEWER };
  await as(me, async (sql) => {
    expect((await sql`select count(*)::int as n from applications where job_id = ${otherJob}`)[0].n).toBe(0);
    expect((await sql`select count(*)::int as n from applications where job_id = ${theirJob}`)[0].n).toBeGreaterThan(0);
    expect((await sql`select count(*)::int as n from jobs where id = ${otherJob}`)[0].n).toBe(0);
    if (otherCandidate) expect((await sql`select count(*)::int as n from candidates where id = ${otherCandidate}`)[0].n).toBe(0);
    expect((await sql`select count(*)::int as n from interviews i join applications a on a.id = i.application_id where a.job_id = ${otherJob}`)[0].n).toBe(0);
    // Writes to another job's rows touch nothing.
    expect((await sql`update applications set rejection_reason = 'rls' where id = ${otherApp}`).count).toBe(0);
    expect((await sql`delete from applications where id = ${otherApp}`).count).toBe(0);
    // Phone screen notes are not theirs to read.
    expect((await sql`select count(*)::int as n from application_notes`)[0].n).toBe(0);
  });
  // Inserts into another job, or as someone else, are rejected outright.
  await expect(as(me, (sql) => sql`insert into notes (candidate_id, body, author_id) values (${otherCandidate || randomUUID()}, 'x', ${people.interviewer.id})`)).rejects.toThrow(/row-level security|foreign key/);
  await expect(as(me, (sql) => sql`insert into scorecards (application_id, author_id, stage_name, recommendation) values (${otherApp}, ${people.interviewer.id}, 'x', 'yes')`)).rejects.toThrow(/row-level security/);
  await expect(as(me, (sql) => sql`insert into scorecards (application_id, author_id, stage_name, recommendation) values (${theirApp}, ${people.recruiter.id}, 'x', 'yes')`)).rejects.toThrow(/row-level security/);
});

test("blind review: other people's scorecards stay hidden until you submit your own", async () => {
  const me = { actorId: people.interviewer.id, flags: INTERVIEWER };
  const [{ mine }] = await db.select({ mine: scorecards.id }).from(scorecards).where(and(eq(scorecards.applicationId, theirApp), eq(scorecards.authorId, people.interviewer.id))).then((r) => (r.length ? r : [{ mine: null }]));
  test.skip(mine !== null, "The interviewer already reviewed this application in the seed.");
  const others = await as(me, (sql) => sql`select count(*)::int as n from scorecards where application_id = ${theirApp} and author_id <> ${people.interviewer.id}`);
  expect(others[0].n).toBe(0);
  const facts = await as({ ...me, flags: ["scorecard_facts"] }, (sql) => sql`select count(*)::int as n from scorecards where application_id = ${theirApp}`);
  expect(facts[0].n).toBeGreaterThan(0);
  // After submitting their own, the rest appear (inside one transaction, then rolled back).
  await app
    .begin(async (sql) => {
      await sql`select set_config('pennyats.actor_id', ${people.interviewer.id}, true), set_config('pennyats.flags', '', true)`;
      await sql`insert into scorecards (application_id, author_id, stage_name, recommendation) values (${theirApp}, ${people.interviewer.id}, 'RLS check', 'yes')`;
      const after = await sql`select count(*)::int as n from scorecards where application_id = ${theirApp} and author_id <> ${people.interviewer.id}`;
      expect(after[0].n).toBeGreaterThan(0);
      throw new Error("rollback");
    })
    .catch((e: Error) => expect(e.message).toBe("rollback"));
});

test("recruiter and coordinator: every job except confidential ones; coordinator sees no scorecard content", async () => {
  const recruiter = { actorId: people.recruiter.id, flags: RECRUITER };
  await as(recruiter, async (sql) => {
    expect((await sql`select count(*)::int as n from applications where job_id = ${otherJob}`)[0].n).toBeGreaterThan(0);
    expect((await sql`select count(*)::int as n from jobs where id = ${confidentialJob}`)[0].n).toBe(0);
    expect((await sql`select count(*)::int as n from stages where job_id = ${confidentialJob}`)[0].n).toBe(0);
    expect((await sql`update jobs set title = 'rls' where id = ${confidentialJob}`).count).toBe(0);
  });
  const admin = { actorId: people.admin.id, flags: ADMIN };
  expect((await as(admin, (sql) => sql`select count(*)::int as n from jobs where id = ${confidentialJob}`))[0].n).toBe(1);
  const coordinator = { actorId: randomUUID(), flags: COORDINATOR };
  await as(coordinator, async (sql) => {
    expect((await sql`select count(*)::int as n from applications where job_id = ${otherJob}`)[0].n).toBeGreaterThan(0);
    expect((await sql`select count(*)::int as n from scorecards`)[0].n).toBe(0);
    const notes = (await sql`select count(*)::int as n from application_notes where application_id = ${otherApp}`)[0].n;
    expect(notes).toBeGreaterThan(0);
  });
});

test("performance: main list queries with and without RLS", async () => {
  const owner = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
  const queries: Record<string, string> = {
    "candidates list (50 newest with applications)": `select c.id, c.full_name from candidates c where exists (select 1 from applications a where a.candidate_id = c.id) order by c.created_at desc limit 50`,
    "candidate count": `select count(*) from candidates`,
    "job pipeline (applications on one job)": `select a.id from applications a where a.job_id = '${theirJob}'`,
    "jobs list with active counts": `select j.id, count(a.id) from jobs j left join applications a on a.job_id = j.id and a.status = 'active' group by j.id`,
  };
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const time = async (run: () => Promise<unknown>) => {
    const out: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      await run();
      out.push(performance.now() - t);
    }
    return Math.round(median(out) * 10) / 10;
  };
  const results: Record<string, { owner_ms: number; recruiter_ms: number; interviewer_ms: number }> = {};
  for (const [name, q] of Object.entries(queries)) {
    results[name] = {
      owner_ms: await time(() => owner.unsafe(q)),
      recruiter_ms: await time(() => as({ actorId: people.recruiter.id, flags: RECRUITER }, (sql) => sql.unsafe(q))),
      interviewer_ms: await time(() => as({ actorId: people.interviewer.id, flags: INTERVIEWER }, (sql) => sql.unsafe(q))),
    };
  }
  await owner.end();
  console.log(`RLS performance (median of 7, ms, seeded data):\n${JSON.stringify(results, null, 2)}`);
  for (const r of Object.values(results)) expect(r.recruiter_ms).toBeLessThan(5000);
});

/*
 * Candidate integrity (#215): findings follow candidate visibility, and on top of that need the
 * integrity_view flag. Writing runs, findings, evidence, and fingerprints is system-only; a reviewer
 * (integrity_review) may change a finding status and add a review under their own name.
 */
test.describe("candidate integrity tables", () => {
  const VIEW = ["integrity_view"];
  const REVIEW = ["integrity_view", "integrity_review"];
  const tables = [
    "integrity_check_runs",
    "integrity_findings",
    "integrity_finding_evidence",
    "integrity_reviews",
    "candidate_document_fingerprints",
    "integrity_submission_events",
    "candidate_text_fingerprints",
    "candidate_email_verifications",
  ];
  let mine = ""; // a candidate on the interviewer's job
  let theirs = ""; // a candidate only on another job
  let mineFinding = "";
  let theirFinding = "";

  test.beforeAll(async () => {
    const [onMine] = await db.select({ id: applications.candidateId }).from(applications).where(eq(applications.jobId, theirJob)).limit(1);
    mine = onMine.id;
    theirs = otherCandidate;
    if (!theirs) throw new Error("No candidate that only applied to another job was found in the seed.");
    for (const candidateId of [mine, theirs]) {
      const jobId = candidateId === mine ? theirJob : otherJob;
      const [finding] = await db.insert(integrityFindings).values({
        key: `rls-${randomUUID()}`, ruleId: "phone.shared", ruleVersion: 1, candidateId, severity: "info", title: "t", explanation: "e",
      }).returning({ id: integrityFindings.id });
      if (candidateId === mine) mineFinding = finding.id;
      else theirFinding = finding.id;
      await db.insert(integrityFindingEvidence).values({ findingId: finding.id, kind: "phone", valueHash: "0".repeat(16), relatedCandidateId: candidateId === mine ? theirs : mine });
      await db.insert(integrityReviews).values({ findingId: finding.id, action: "reviewed", note: "rls" });
      await db.insert(integrityCheckRuns).values({ candidateId, trigger: "manual", ruleSet: "phone.shared@1", status: "completed" });
      await db.insert(candidateDocumentFingerprints).values({ candidateId, sha256: randomUUID().replace(/-/g, "").padEnd(64, "0"), sizeBytes: 1 });
      await db.insert(integritySubmissionEvents).values({ candidateId, jobId });
      await db.insert(candidateTextFingerprints).values({ candidateId, kind: "text", value: randomUUID().slice(0, 16) });
      await db.insert(candidateEmailVerifications).values({
        candidateId, email: `rls-${randomUUID()}@example.com`, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
      });
    }
  });

  test.afterAll(async () => {
    for (const id of [mineFinding, theirFinding].filter(Boolean)) await db.delete(integrityFindings).where(eq(integrityFindings.id, id));
    for (const candidateId of [mine, theirs].filter(Boolean)) {
      await db.delete(integrityCheckRuns).where(eq(integrityCheckRuns.candidateId, candidateId));
      await db.delete(candidateDocumentFingerprints).where(eq(candidateDocumentFingerprints.candidateId, candidateId));
      await db.delete(integritySubmissionEvents).where(eq(integritySubmissionEvents.candidateId, candidateId));
      await db.delete(candidateTextFingerprints).where(eq(candidateTextFingerprints.candidateId, candidateId));
      await db.delete(candidateEmailVerifications).where(eq(candidateEmailVerifications.candidateId, candidateId));
    }
  });

  const counts = (sql: postgres.TransactionSql, where: string) =>
    Promise.all(tables.map((t) => sql.unsafe(`select count(*)::int as n from ${t} ${where}`).then((r) => [t, r[0].n as number] as const)));

  test("no actor and no flag sees nothing; the system sees everything it wrote", async () => {
    const none = await as({ actorId: null, flags: [] }, (sql) => counts(sql, ""));
    for (const [table, n] of none) expect(n, table).toBe(0);
    const system = await as({ actorId: null, flags: ["system"] }, (sql) => counts(sql, ""));
    for (const [table, n] of system) expect(n, table).toBeGreaterThanOrEqual(2);
  });

  test("seeing the candidate is not enough: integrity_view is required", async () => {
    // Everything an interviewer, recruiter, and admin may see about candidates, but without the flag.
    for (const actor of [
      { actorId: people.interviewer.id, flags: INTERVIEWER },
      { actorId: people.recruiter.id, flags: RECRUITER },
      { actorId: people.admin.id, flags: ADMIN },
    ]) {
      expect((await as(actor, (sql) => sql`select count(*)::int as n from candidates where id = ${mine}`))[0].n).toBe(1);
      for (const [table, n] of await as(actor, (sql) => counts(sql, ""))) expect(n, table).toBe(0);
    }
  });

  test("with integrity_view, rows follow the same job visibility as candidates", async () => {
    const interviewer = { actorId: people.interviewer.id, flags: [...INTERVIEWER, ...VIEW] };
    await as(interviewer, async (sql) => {
      for (const [table, n] of await counts(sql, "")) expect(n, `interviewer ${table}`).toBeGreaterThanOrEqual(1);
      expect((await sql`select count(*)::int as n from integrity_findings where id = ${mineFinding}`)[0].n).toBe(1);
      // The other job's candidate, and everything about them, stays invisible.
      expect((await sql`select count(*)::int as n from integrity_findings where id = ${theirFinding}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from integrity_finding_evidence where finding_id = ${theirFinding}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from integrity_reviews where finding_id = ${theirFinding}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from integrity_check_runs where candidate_id = ${theirs}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from candidate_document_fingerprints where candidate_id = ${theirs}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from integrity_submission_events where candidate_id = ${theirs}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from candidate_text_fingerprints where candidate_id = ${theirs}`)[0].n).toBe(0);
      expect((await sql`select count(*)::int as n from candidate_email_verifications where candidate_id = ${theirs}`)[0].n).toBe(0);
    });
    const recruiter = { actorId: people.recruiter.id, flags: [...RECRUITER, ...VIEW] };
    await as(recruiter, async (sql) => {
      expect((await sql`select count(*)::int as n from integrity_findings where id in (${mineFinding}, ${theirFinding})`)[0].n).toBe(2);
    });
  });

  test("viewers cannot write runs, findings, evidence, fingerprints, or events", async () => {
    const viewer = { actorId: people.recruiter.id, flags: [...RECRUITER, ...REVIEW] };
    const denied = /row-level security/;
    await expect(as(viewer, (sql) => sql`insert into integrity_findings (key, rule_id, rule_version, candidate_id, severity, title, explanation) values (${randomUUID()}, 'phone.shared', 1, ${mine}, 'info', 't', 'e')`)).rejects.toThrow(denied);
    await expect(as(viewer, (sql) => sql`insert into integrity_check_runs (candidate_id, trigger, rule_set, status) values (${mine}, 'manual', 'x', 'completed')`)).rejects.toThrow(denied);
    await expect(as(viewer, (sql) => sql`insert into integrity_finding_evidence (finding_id, kind, value_hash, related_candidate_id) values (${mineFinding}, 'phone', 'h', ${theirs})`)).rejects.toThrow(denied);
    await expect(as(viewer, (sql) => sql`insert into candidate_document_fingerprints (candidate_id, sha256, size_bytes) values (${mine}, ${randomUUID()}, 1)`)).rejects.toThrow(denied);
    await expect(as(viewer, (sql) => sql`insert into integrity_submission_events (candidate_id, job_id) values (${mine}, ${theirJob})`)).rejects.toThrow(denied);
    await expect(as(viewer, (sql) => sql`insert into candidate_text_fingerprints (candidate_id, kind, value) values (${mine}, 'text', 'x')`)).rejects.toThrow(denied);
    await expect(as(viewer, (sql) => sql`insert into candidate_email_verifications (candidate_id, email, token_hash, expires_at) values (${mine}, 'x@example.com', ${randomUUID()}, now())`)).rejects.toThrow(denied);
    expect((await as(viewer, (sql) => sql`update candidate_email_verifications set verified_at = now() where candidate_id = ${mine}`)).count).toBe(0);
    // Deleting touches nothing.
    expect((await as(viewer, (sql) => sql`delete from integrity_findings where id = ${mineFinding}`)).count).toBe(0);
    expect((await as(viewer, (sql) => sql`delete from integrity_check_runs where candidate_id = ${mine}`)).count).toBe(0);
    // The system can.
    await as({ actorId: null, flags: ["system"] }, async (sql) => {
      await sql`insert into integrity_check_runs (candidate_id, trigger, rule_set, status) values (${mine}, 'manual', 'x', 'completed')`;
      await sql`delete from integrity_check_runs where rule_set = 'x'`;
    });
  });

  test("reviewing needs integrity_review, a visible candidate, and your own name", async () => {
    const reader = { actorId: people.interviewer.id, flags: [...INTERVIEWER, ...VIEW] };
    const reviewer = { actorId: people.interviewer.id, flags: [...INTERVIEWER, ...REVIEW] };
    // View alone cannot change a finding or add a review.
    expect((await as(reader, (sql) => sql`update integrity_findings set status = 'dismissed' where id = ${mineFinding}`)).count).toBe(0);
    await expect(as(reader, (sql) => sql`insert into integrity_reviews (finding_id, reviewer_id, action) values (${mineFinding}, ${people.interviewer.id}, 'reviewed')`)).rejects.toThrow(/row-level security/);
    // A reviewer can, on a candidate they can see (rolled back so the row stays open)...
    await app
      .begin(async (sql) => {
        await sql`select set_config('pennyats.actor_id', ${reviewer.actorId}, true), set_config('pennyats.flags', ${reviewer.flags.join(",")}, true)`;
        expect((await sql`update integrity_findings set status = 'reviewed' where id = ${mineFinding}`).count).toBe(1);
        await sql`insert into integrity_reviews (finding_id, reviewer_id, action) values (${mineFinding}, ${people.interviewer.id}, 'reviewed')`;
        throw new Error("rollback");
      })
      .catch((e: Error) => expect(e.message).toBe("rollback"));
    // ...but not on one they cannot see, and not under someone else name.
    expect((await as(reviewer, (sql) => sql`update integrity_findings set status = 'reviewed' where id = ${theirFinding}`)).count).toBe(0);
    await expect(as(reviewer, (sql) => sql`insert into integrity_reviews (finding_id, reviewer_id, action) values (${theirFinding}, ${people.interviewer.id}, 'reviewed')`)).rejects.toThrow(/row-level security/);
    await expect(as(reviewer, (sql) => sql`insert into integrity_reviews (finding_id, reviewer_id, action) values (${mineFinding}, ${people.recruiter.id}, 'reviewed')`)).rejects.toThrow(/row-level security/);
    // The table's own checks still hold for a reviewer: no severity above needs_review.
    await expect(as(reviewer, (sql) => sql`update integrity_findings set severity = 'critical' where id = ${mineFinding}`)).rejects.toThrow(/check constraint/);
    expect((await db.select({ status: integrityFindings.status }).from(integrityFindings).where(eq(integrityFindings.id, mineFinding)))[0].status).toBe("open");
  });
});

/*
 * Hires (#268, docs/onboarding/architecture.md): a hire follows the job it is on (so confidential jobs
 * stay confidential), and its manager can see it too. The application layer decides who may *use* hires
 * (onboarding.view); the database only guarantees nobody sees a hire on a job they cannot see. Creating
 * one needs onboarding_manage, hire_applications (whoever may hire), or a recruiter team role; changing
 * one needs onboarding_manage or a recruiter team role. onboarding_events are readable with the hire and
 * written by the system path only, and nobody can change or delete history.
 */
test.describe("hires", () => {
  const VIEW = ["onboarding_view"];
  const MANAGE = ["onboarding_view", "onboarding_manage", "hire_applications"];
  const denied = /row-level security/;
  const created: string[] = [];
  let mineHire = ""; // on the interviewer's job
  let otherHire = ""; // on another open job
  let secretHire = ""; // on the confidential job
  let secretApp = "";
  let spareApp = ""; // an application on the other job with no hire, for insert checks
  let secretCandidate = "";
  let spareCandidate = "";
  const insertHire = (app: string) => (sql: Parameters<Parameters<typeof as>[1]>[0]) =>
    sql`insert into hires (application_id, candidate_id, job_id, full_name, job_title) select id, candidate_id, job_id, 'RLS Person', 'RLS Role' from applications where id = ${app} returning id`;

  test.beforeAll(async () => {
    const pick = async (jobId: string, n: number) => (await db.select({ id: applications.id, candidateId: applications.candidateId }).from(applications).where(eq(applications.jobId, jobId)).limit(n));
    const [m] = await pick(theirJob, 1);
    const [o] = await pick(otherJob, 1);
    const [sc] = await db.insert(candidates).values({ fullName: `RLS Spare Hire ${randomUUID().slice(0, 6)}` }).returning({ id: candidates.id });
    spareCandidate = sc.id;
    const [spare] = await db.insert(applications).values({ candidateId: sc.id, jobId: otherJob, status: "active" }).returning({ id: applications.id });
    spareApp = spare.id;
    const [c] = await db.insert(candidates).values({ fullName: `RLS Hire ${randomUUID().slice(0, 6)}` }).returning({ id: candidates.id });
    secretCandidate = c.id;
    const [sa] = await db.insert(applications).values({ candidateId: c.id, jobId: confidentialJob, status: "hired" }).returning({ id: applications.id });
    secretApp = sa.id;
    for (const [app, jobId, candidateId] of [[m.id, theirJob, m.candidateId], [o.id, otherJob, o.candidateId], [sa.id, confidentialJob, c.id]] as const) {
      await db.delete(hires).where(eq(hires.applicationId, app));
      const [h] = await db.insert(hires).values({ applicationId: app, candidateId, jobId, fullName: "RLS Person", jobTitle: "RLS Role" }).returning({ id: hires.id });
      created.push(h.id);
      if (jobId === theirJob) mineHire = h.id;
      else if (jobId === otherJob) otherHire = h.id;
      else secretHire = h.id;
    }
  });

  test.afterAll(async () => {
    if (created.length) await db.delete(hires).where(inArray(hires.id, created));
    if (spareApp) await db.delete(hires).where(eq(hires.applicationId, spareApp));
    await db.delete(jobTeam).where(and(eq(jobTeam.jobId, confidentialJob), eq(jobTeam.userId, people.interviewer.id)));
    const cleanupCandidates = [secretCandidate, spareCandidate].filter(Boolean);
    if (cleanupCandidates.length) await db.delete(candidates).where(inArray(candidates.id, cleanupCandidates));
  });

  const visible = async (actor: Settings) => {
    const rows = await as(actor, (sql) => sql`select id from hires where id in (${mineHire}, ${otherHire}, ${secretHire})`);
    return [mineHire, otherHire, secretHire].filter((id) => rows.some((r) => r.id === id));
  };

  test("no actor and no flag sees nothing; the system sees all", async () => {
    expect(await visible({ actorId: null, flags: [] })).toEqual([]);
    expect(await visible({ actorId: null, flags: ["system"] })).toEqual([mineHire, otherHire, secretHire]);
  });

  test("hires follow job visibility, and confidential jobs stay hidden", async () => {
    expect(await visible({ actorId: people.interviewer.id, flags: INTERVIEWER })).toEqual([mineHire]);
    expect(await visible({ actorId: people.recruiter.id, flags: RECRUITER })).toEqual([mineHire, otherHire]);
    expect(await visible({ actorId: people.admin.id, flags: ADMIN })).toEqual([mineHire, otherHire, secretHire]);
  });

  test("a hire's manager can see it even on a job they cannot see, and only while they are the manager", async () => {
    const actor = { actorId: people.interviewer.id, flags: INTERVIEWER };
    await db.update(hires).set({ managerUserId: people.interviewer.id }).where(inArray(hires.id, [otherHire, secretHire]));
    try {
      expect(await visible(actor)).toEqual([mineHire, otherHire, secretHire]);
      await as({ actorId: null, flags: ["system"] }, (sql) => sql`insert into onboarding_events (hire_id, type, actor_type) values (${secretHire}, 'hire.created', 'system')`);
      expect((await as(actor, (sql) => sql`select id from onboarding_events where hire_id = ${secretHire}`)).length).toBeGreaterThan(0);
    } finally {
      await db.update(hires).set({ managerUserId: null }).where(inArray(hires.id, [otherHire, secretHire]));
    }
    expect(await visible(actor)).toEqual([mineHire]);
  });

  test("a team role on a confidential job shows its hire, and leaving the team takes it away", async () => {
    const actor = { actorId: people.interviewer.id, flags: INTERVIEWER };
    for (const role of ["hiring_manager", "recruiter", "coordinator"] as const) {
      await db.delete(jobTeam).where(and(eq(jobTeam.jobId, confidentialJob), eq(jobTeam.userId, people.interviewer.id)));
      await db.insert(jobTeam).values({ jobId: confidentialJob, userId: people.interviewer.id, teamRole: role });
      expect(await visible(actor), role).toContain(secretHire);
    }
    await db.delete(jobTeam).where(and(eq(jobTeam.jobId, confidentialJob), eq(jobTeam.userId, people.interviewer.id)));
    expect(await visible(actor)).not.toContain(secretHire);
  });

  test("onboarding_events: readable with the hire, written by the system only, and history cannot change", async () => {
    const system = { actorId: null, flags: ["system"] };
    const [event] = await as(system, (sql) => sql`insert into onboarding_events (hire_id, type, actor_type, data) values (${otherHire}, 'hire.created', 'system', '{}') returning id`);
    const recruiter = { actorId: people.recruiter.id, flags: [...RECRUITER, ...MANAGE] };
    await expect(as(recruiter, (sql) => sql`insert into onboarding_events (hire_id, type, actor_type) values (${otherHire}, 'hire.updated', 'user')`)).rejects.toThrow(denied);
    expect((await as(recruiter, (sql) => sql`select id from onboarding_events where hire_id = ${otherHire}`)).map((r) => r.id)).toContain(event.id);
    // Not on a job the actor cannot see.
    await as(system, (sql) => sql`insert into onboarding_events (hire_id, type, actor_type) values (${secretHire}, 'hire.created', 'system')`);
    expect(await as(recruiter, (sql) => sql`select id from onboarding_events where hire_id = ${secretHire}`)).toHaveLength(0);
    expect(await as({ actorId: null, flags: [] }, (sql) => sql`select id from onboarding_events where hire_id = ${otherHire}`)).toHaveLength(0);
    // Nobody updates or deletes an event, not even the system path.
    for (const actor of [recruiter, system, { actorId: people.admin.id, flags: [...ADMIN, ...MANAGE] }]) {
      expect((await as(actor, (sql) => sql`update onboarding_events set type = 'x' where id = ${event.id}`)).count).toBe(0);
      expect((await as(actor, (sql) => sql`delete from onboarding_events where id = ${event.id}`)).count).toBe(0);
    }
  });

  test("writes: changing needs onboarding_manage or a recruiter team role, creating also allows whoever may hire, nothing deletes", async () => {
    const viewer = { actorId: people.recruiter.id, flags: [...RECRUITER, ...VIEW] };
    expect((await as(viewer, (sql) => sql`update hires set department = 'x' where id = ${otherHire}`)).count).toBe(0);
    await expect(as(viewer, insertHire(spareApp))).rejects.toThrow(denied);
    const manager = { actorId: people.recruiter.id, flags: [...RECRUITER, ...MANAGE] };
    expect((await as(manager, (sql) => sql`update hires set department = 'x' where id = ${otherHire}`)).count).toBe(1);
    // Not on a job the actor cannot see, even with the manage flag.
    expect((await as(manager, (sql) => sql`update hires set department = 'x' where id = ${secretHire}`)).count).toBe(0);
    // Whoever may hire can create the hire for a job they see (and read the row back), but not change it.
    const hirer = { actorId: people.recruiter.id, flags: [...RECRUITER, "hire_applications"] };
    const inserted = await as(hirer, insertHire(spareApp));
    expect(inserted).toHaveLength(1);
    expect((await as(hirer, (sql) => sql`update hires set department = 'y' where id = ${inserted[0].id}`)).count).toBe(0);
    await expect(as(hirer, (sql) => sql`insert into hires (application_id, candidate_id, job_id, full_name, job_title) values (${secretApp}, ${secretCandidate}, ${confidentialJob}, 'x', 'y')`)).rejects.toThrow(denied);
    // A recruiter on the job's team may change its hire; a hiring manager may not.
    const onTeam = { actorId: people.interviewer.id, flags: INTERVIEWER };
    for (const [role, expected] of [["hiring_manager", 0], ["recruiter", 1]] as const) {
      await db.delete(jobTeam).where(and(eq(jobTeam.jobId, confidentialJob), eq(jobTeam.userId, people.interviewer.id)));
      await db.insert(jobTeam).values({ jobId: confidentialJob, userId: people.interviewer.id, teamRole: role });
      expect((await as(onTeam, (sql) => sql`update hires set department = 'z' where id = ${secretHire}`)).count, role).toBe(expected);
    }
    await db.delete(jobTeam).where(and(eq(jobTeam.jobId, confidentialJob), eq(jobTeam.userId, people.interviewer.id)));
    // No delete policy: nobody but the owner removes a hire directly.
    expect((await as({ actorId: people.admin.id, flags: [...ADMIN, ...MANAGE] }, (sql) => sql`delete from hires where id = ${mineHire}`)).count).toBe(0);
    await as({ actorId: null, flags: ["system"] }, (sql) => sql`delete from hires where id = ${inserted[0].id}`);
  });
});


test("custom application answers follow job visibility and cannot be rewritten by reviewers", async () => {
  const question = { id: randomUUID(), type: "short_text" as const, label: "Synthetic question", help_text: "", required: true, options: [] };
  const rows = await db.insert(applicationAnswers).values([
    { applicationId: theirApp, question, values: ["visible"] },
    { applicationId: otherApp, question, values: ["hidden"] },
  ]).returning();
  try {
    const read = await as({ actorId: people.interviewer.id, flags: INTERVIEWER }, (sql) => sql`select id from application_answers`);
    expect(read.some((r) => r.id === rows[0].id)).toBe(true);
    expect(read.some((r) => r.id === rows[1].id)).toBe(false);
    expect(await as({ actorId: null, flags: [] }, (sql) => sql`select id from application_answers`)).toHaveLength(0);
    const changed = await as({ actorId: people.interviewer.id, flags: INTERVIEWER }, (sql) => sql`update application_answers set "values" = ARRAY['tampered'] where id = ${rows[0].id} returning id`);
    expect(changed).toHaveLength(0);
    await expect(as({ actorId: people.interviewer.id, flags: INTERVIEWER }, (sql) => sql`insert into application_answers(application_id, question) values (${theirApp}, ${JSON.stringify(question)}::jsonb)`)).rejects.toThrow(/row-level security/);
  } finally { await db.delete(applicationAnswers).where(inArray(applicationAnswers.id, rows.map((r) => r.id))); }
});

test.describe("agency portal database isolation (#358)", () => {
  const tag = randomUUID().slice(0, 8);
  let agencyA = "";
  let agencyB = "";
  let agencyEmpty = "";
  let recruiterA = "";
  let recruiterB = "";
  let recruiterEmpty = "";
  let recruiterAEmail = "";
  let sharedJob = "";
  let privateJobA = "";
  let privateJobB = "";
  let unassignedJob = "";
  let confidentialAssignedJob = "";
  let canaryCandidate = "";
  let canaryApp = "";
  let canaryHire = "";
  const createdJobs: string[] = [];
  const createdAgencies: string[] = [];
  let rlsDb: ReturnType<typeof createRlsDb>;

  function asAgency<T>(recruiterId: string, fn: (sql: postgres.TransactionSql) => Promise<T>): Promise<T> {
    return app.begin(async (sql) => {
      await sql`select set_config('pennyats.actor_id', '', true), set_config('pennyats.flags', 'agency_recruiter', true), set_config('pennyats.agency_recruiter_id', ${recruiterId}, true)`;
      return fn(sql);
    }) as Promise<T>;
  }

  test.beforeAll(async () => {
    rlsDb = createRlsDb(appUrl!, () => ({ actorId: null, flags: [] }));
    const [a, b, empty] = await db
      .insert(agencies)
      .values([
        { name: `Agency Alpha ${tag}`, active: true },
        { name: `Agency Beta ${tag}`, active: true },
        { name: `Agency Empty ${tag}`, active: true },
      ])
      .returning({ id: agencies.id });
    agencyA = a.id;
    agencyB = b.id;
    agencyEmpty = empty.id;
    createdAgencies.push(agencyA, agencyB, agencyEmpty);

    recruiterAEmail = `recruiter-a-${tag}@agency-alpha.example.test`;
    const [ra, rb, re] = await db
      .insert(agencyRecruiters)
      .values([
        { agencyId: agencyA, email: recruiterAEmail, active: true },
        { agencyId: agencyB, email: `recruiter-b-${tag}@agency-beta.example.test`, active: true },
        { agencyId: agencyEmpty, email: `recruiter-empty-${tag}@agency-empty.example.test`, active: true },
      ])
      .returning({ id: agencyRecruiters.id });
    recruiterA = ra.id;
    recruiterB = rb.id;
    recruiterEmpty = re.id;

    const insertedJobs = await db
      .insert(jobs)
      .values([
        {
          title: `Agency Shared ${tag}`,
          slug: `agency-shared-${tag}`,
          status: "open" as const,
          confidential: false,
          compCurrency: "USD",
          compMin: 180000,
          compMax: 220000,
          internalNotes: `CANARY_SHARED_NOTE_${tag}`,
        },
        {
          title: `Agency Private A ${tag}`,
          slug: `agency-private-a-${tag}`,
          status: "open" as const,
          confidential: false,
          compCurrency: "USD",
          compMin: 190000,
          compMax: 240000,
          internalNotes: `CANARY_PRIVATE_A_${tag}`,
        },
        {
          title: `Agency Private B ${tag}`,
          slug: `agency-private-b-${tag}`,
          status: "open" as const,
          confidential: false,
          compCurrency: "USD",
          compMin: 170000,
          compMax: 210000,
          internalNotes: `CANARY_PRIVATE_B_${tag}`,
        },
        {
          title: `Agency Unassigned ${tag}`,
          slug: `agency-unassigned-${tag}`,
          status: "open" as const,
          confidential: false,
          compCurrency: "USD",
          compMin: 200000,
          compMax: 250000,
          internalNotes: `CANARY_UNASSIGNED_${tag}`,
        },
        {
          title: `Agency Confidential A ${tag}`,
          slug: `agency-confidential-a-${tag}`,
          status: "open" as const,
          confidential: true,
          compCurrency: "USD",
          compMin: 300000,
          compMax: 400000,
          internalNotes: `CANARY_CONFIDENTIAL_${tag}`,
        },
      ])
      .returning({ id: jobs.id, title: jobs.title });
    sharedJob = insertedJobs[0].id;
    privateJobA = insertedJobs[1].id;
    privateJobB = insertedJobs[2].id;
    unassignedJob = insertedJobs[3].id;
    confidentialAssignedJob = insertedJobs[4].id;
    createdJobs.push(...insertedJobs.map((j) => j.id));

    await db.insert(agencyJobAssignments).values([
      { agencyId: agencyA, jobId: sharedJob },
      { agencyId: agencyA, jobId: privateJobA },
      { agencyId: agencyA, jobId: confidentialAssignedJob },
      { agencyId: agencyB, jobId: sharedJob },
      { agencyId: agencyB, jobId: privateJobB },
    ]);

    const [cand] = await db
      .insert(candidates)
      .values({
        fullName: `Canary Candidate ${tag}`,
        email: `canary-${tag}@example.test`,
      })
      .returning({ id: candidates.id });
    canaryCandidate = cand.id;
    const [appRow] = await db
      .insert(applications)
      .values({ candidateId: canaryCandidate, jobId: sharedJob, status: "active" })
      .returning({ id: applications.id });
    canaryApp = appRow.id;
    await db.insert(notes).values({
      candidateId: canaryCandidate,
      authorId: people.recruiter.id,
      body: `CANARY_CANDIDATE_NOTE_${tag}`,
    });
    await db.insert(applicationNotes).values({
      applicationId: canaryApp,
      kind: "phone_screen",
      body: `CANARY_PHONE_SCREEN_${tag}`,
    });
    await db.insert(scorecards).values({
      applicationId: canaryApp,
      authorId: people.recruiter.id,
      stageName: "Screen",
      recommendation: "strong_yes",
      summary: `CANARY_SCORECARD_${tag}`,
    });
    const [hireRow] = await db
      .insert(hires)
      .values({
        applicationId: canaryApp,
        candidateId: canaryCandidate,
        jobId: sharedJob,
        fullName: `Canary Candidate ${tag}`,
        jobTitle: `Agency Shared ${tag}`,
      })
      .returning({ id: hires.id });
    canaryHire = hireRow.id;
  });

  test.afterAll(async () => {
    await (rlsDb?.$client as { end?: () => Promise<void> } | undefined)?.end?.();
    if (canaryHire) await db.delete(hires).where(eq(hires.id, canaryHire));
    if (canaryCandidate) await db.delete(candidates).where(eq(candidates.id, canaryCandidate));
    if (createdAgencies.length) await db.delete(agencies).where(inArray(agencies.id, createdAgencies));
    if (createdJobs.length) await db.delete(jobs).where(inArray(jobs.id, createdJobs));
  });

  test("enforces unique normalized recruiter emails and unique agency-job grants", async () => {
    const pgCode = async (p: Promise<unknown>) => {
      try {
        await p;
        return null;
      } catch (e) {
        const err = e as { code?: string; cause?: { code?: string } };
        return err.cause?.code ?? err.code ?? null;
      }
    };
    expect(
      await pgCode(
        db.insert(agencyRecruiters).values({
          agencyId: agencyB,
          email: `  ${recruiterAEmail.toUpperCase()}  `,
        }),
      ),
    ).toBe("23505");
    expect(
      await pgCode(db.insert(agencyJobAssignments).values({ agencyId: agencyA, jobId: sharedJob })),
    ).toBe("23505");
    expect(
      await pgCode(db.insert(agencies).values({ name: "   " })),
    ).toBe("23514");
    expect(
      await pgCode(db.insert(agencyRecruiters).values({ agencyId: agencyA, email: "   " })),
    ).toBe("23514");
  });

  test("returns exact assigned job IDs and titles only, defaulting to zero jobs", async () => {
    const emptyRows = await listAgencyJobs(rlsDb, recruiterEmpty);
    expect(emptyRows).toEqual([]);

    const rowsA = await listAgencyJobs(rlsDb, recruiterA);
    expect(rowsA).toEqual([
      { id: confidentialAssignedJob, title: `Agency Confidential A ${tag}` },
      { id: privateJobA, title: `Agency Private A ${tag}` },
      { id: sharedJob, title: `Agency Shared ${tag}` },
    ]);
    for (const row of rowsA) {
      expect(Object.keys(row).sort()).toEqual(["id", "title"]);
    }

    const rowsB = await listAgencyJobs(rlsDb, recruiterB);
    expect(rowsB).toEqual([
      { id: privateJobB, title: `Agency Private B ${tag}` },
      { id: sharedJob, title: `Agency Shared ${tag}` },
    ]);
    for (const row of rowsB) {
      expect(Object.keys(row).sort()).toEqual(["id", "title"]);
    }

    expect(await listAgencyJobs(rlsDb, "not-a-uuid")).toEqual([]);
  });

  test("denies direct reads and writes to raw jobs, candidates, notes, scorecards, hires, and agency directory tables", async () => {
    const protectedTables = [
      "jobs",
      "stages",
      "candidates",
      "applications",
      "notes",
      "application_notes",
      "scorecards",
      "hires",
      "interviews",
      "emails",
      "activity",
      "application_answers",
      "agencies",
      "agency_recruiters",
      "agency_invites",
      "agency_sessions",
      "agency_api_keys",
      "agency_job_assignments",
      "agency_candidate_ownership",
      "agency_submissions",
    ];
    await asAgency(recruiterA, async (sql) => {
      for (const table of protectedTables) {
        const [{ n }] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table}`);
        expect(n, `agency_recruiter direct SELECT on ${table}`).toBe(0);
      }
      expect((await sql`update jobs set title = 'tampered' where id = ${sharedJob}`).count).toBe(0);
      expect((await sql`delete from agency_job_assignments where agency_id = ${agencyA}`).count).toBe(0);
    });
    const denied = /row-level security/;
    await expect(
      asAgency(recruiterA, (sql) => sql`insert into notes (candidate_id, body, author_id) values (${canaryCandidate}, 'tampered', ${people.recruiter.id})`),
    ).rejects.toThrow(denied);
    await expect(
      asAgency(recruiterA, (sql) => sql`insert into agency_job_assignments (agency_id, job_id) values (${agencyA}, ${unassignedJob})`),
    ).rejects.toThrow(denied);
    await expect(
      asAgency(recruiterA, (sql) => sql`insert into agencies (name) values ('Rogue Agency')`),
    ).rejects.toThrow(denied);
  });

  test("rejects spoofed or mismatched contexts on pennyats_agency_jobs and keeps agency tables system-only", async () => {
    // No context
    expect(await as({ actorId: null, flags: [] }, (sql) => sql`select * from public.pennyats_agency_jobs()`)).toEqual([]);
    // Employee actor set alongside agency_recruiter_id and flag -> denied
    const spoofed = await app.begin(async (sql) => {
      await sql`select set_config('pennyats.actor_id', ${people.admin.id}, true), set_config('pennyats.flags', 'agency_recruiter', true), set_config('pennyats.agency_recruiter_id', ${recruiterA}, true)`;
      return sql`select * from public.pennyats_agency_jobs()`;
    });
    expect(Array.from(spoofed)).toEqual([]);
    // Extra flags mixed in -> denied (strict equality on 'agency_recruiter')
    const extraFlags = await app.begin(async (sql) => {
      await sql`select set_config('pennyats.actor_id', '', true), set_config('pennyats.flags', 'agency_recruiter,view_all_jobs', true), set_config('pennyats.agency_recruiter_id', ${recruiterA}, true)`;
      return sql`select * from public.pennyats_agency_jobs()`;
    });
    expect(Array.from(extraFlags)).toEqual([]);
    // System flag alongside agency_recruiter_id -> denied
    const sysFlags = await app.begin(async (sql) => {
      await sql`select set_config('pennyats.actor_id', '', true), set_config('pennyats.flags', 'system', true), set_config('pennyats.agency_recruiter_id', ${recruiterA}, true)`;
      return sql`select * from public.pennyats_agency_jobs()`;
    });
    expect(Array.from(sysFlags)).toEqual([]);
    // listAgencyJobs safely overrides both system-primed and employee-primed createRlsDb instances
    for (const primed of [
      { actorId: null, flags: ["system"] as const },
      { actorId: people.admin.id, flags: ADMIN },
    ]) {
      const primedDb = createRlsDb(appUrl!, () => primed);
      try {
        expect(await listAgencyJobs(primedDb, recruiterB)).toEqual([
          { id: privateJobB, title: `Agency Private B ${tag}` },
          { id: sharedJob, title: `Agency Shared ${tag}` },
        ]);
      } finally {
        await (primedDb.$client as { end?: () => Promise<void> }).end?.();
      }
    }
    // Employees cannot read or mutate agency directory tables directly; system can
    for (const actor of [
      { actorId: people.interviewer.id, flags: INTERVIEWER },
      { actorId: people.recruiter.id, flags: RECRUITER },
      { actorId: people.admin.id, flags: ADMIN },
    ]) {
      for (const table of ["agencies", "agency_recruiters", "agency_job_assignments"]) {
        const [{ n }] = await as(actor, (sql) => sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table}`));
        expect(n, `employee SELECT on ${table}`).toBe(0);
      }
      await expect(as(actor, (sql) => sql`insert into agencies (name) values ('Nope')`)).rejects.toThrow(/row-level security/);
    }
    const sysCount = await as({ actorId: null, flags: ["system"] }, (sql) => sql`select count(*)::int as n from agencies where id = ${agencyA}`);
    expect(sysCount[0].n).toBe(1);
    // Confidential job assigned to agencyA remains hidden from employees without view_confidential
    const recruiterConf = await as({ actorId: people.recruiter.id, flags: RECRUITER }, (sql) => sql`select count(*)::int as n from jobs where id = ${confidentialAssignedJob}`);
    expect(recruiterConf[0].n).toBe(0);
  });

  test("unassignment and disablement take effect on the next query", async () => {
    try {
      // Unassign privateJobA and confidentialAssignedJob -> immediately gone
      await db.delete(agencyJobAssignments).where(and(eq(agencyJobAssignments.agencyId, agencyA), inArray(agencyJobAssignments.jobId, [privateJobA, confidentialAssignedJob])));
      expect(await listAgencyJobs(rlsDb, recruiterA)).toEqual([{ id: sharedJob, title: `Agency Shared ${tag}` }]);

      // Disable recruiter -> immediately empty
      await db.update(agencyRecruiters).set({ active: false }).where(eq(agencyRecruiters.id, recruiterA));
      expect(await listAgencyJobs(rlsDb, recruiterA)).toEqual([]);

      // Re-enable recruiter, disable agency -> immediately empty
      await db.update(agencyRecruiters).set({ active: true }).where(eq(agencyRecruiters.id, recruiterA));
      expect(await listAgencyJobs(rlsDb, recruiterA)).toEqual([{ id: sharedJob, title: `Agency Shared ${tag}` }]);
      await db.update(agencies).set({ active: false }).where(eq(agencies.id, agencyA));
      expect(await listAgencyJobs(rlsDb, recruiterA)).toEqual([]);
    } finally {
      await db.update(agencies).set({ active: true }).where(eq(agencies.id, agencyA));
      await db.update(agencyRecruiters).set({ active: true }).where(eq(agencyRecruiters.id, recruiterA));
      await db
        .insert(agencyJobAssignments)
        .values([
          { agencyId: agencyA, jobId: privateJobA },
          { agencyId: agencyA, jobId: confidentialAssignedJob },
        ])
        .onConflictDoNothing();
    }
  });

  test("pooled connection reuse never leaks agency or employee context across transactions", async () => {
    const single = postgres(appUrl!, { max: 1, onnotice: () => {} });
    try {
      const a1 = await single.begin(async (sql) => {
        await sql`select set_config('pennyats.actor_id', '', true), set_config('pennyats.flags', 'agency_recruiter', true), set_config('pennyats.agency_recruiter_id', ${recruiterA}, true)`;
        return sql`select id, title from public.pennyats_agency_jobs()`;
      });
      expect(a1.map((r) => r.id)).toContain(privateJobA);

      // Next query on the exact same connection with no settings sees nothing
      const bare = await single`select id from public.pennyats_agency_jobs()`;
      expect(Array.from(bare)).toEqual([]);
      const bareJobs = await single`select count(*)::int as n from jobs`;
      expect(bareJobs[0].n).toBe(0);

      // Rolled-back agency transaction also leaves no state on the connection
      await single
        .begin(async (sql) => {
          await sql`select set_config('pennyats.actor_id', '', true), set_config('pennyats.flags', 'agency_recruiter', true), set_config('pennyats.agency_recruiter_id', ${recruiterA}, true)`;
          throw new Error("rollback-agency");
        })
        .catch((e: Error) => expect(e.message).toBe("rollback-agency"));
      expect(Array.from(await single`select id from public.pennyats_agency_jobs()`)).toEqual([]);

      // Agency B on the same connection never sees Agency A's private job
      const b1 = await single.begin(async (sql) => {
        await sql`select set_config('pennyats.actor_id', '', true), set_config('pennyats.flags', 'agency_recruiter', true), set_config('pennyats.agency_recruiter_id', ${recruiterB}, true)`;
        return sql`select id from public.pennyats_agency_jobs()`;
      });
      expect(b1.map((r) => r.id)).toEqual([privateJobB, sharedJob]);

      // Employee on the same connection sees zero agency jobs and cannot see confidentialAssignedJob
      const emp = await single.begin(async (sql) => {
        await sql`select set_config('pennyats.actor_id', ${people.interviewer.id}, true), set_config('pennyats.flags', '', true), set_config('pennyats.agency_recruiter_id', '', true)`;
        const ag = await sql`select id from public.pennyats_agency_jobs()`;
        const conf = await sql`select id from jobs where id = ${confidentialAssignedJob}`;
        return { ag: Array.from(ag), conf: Array.from(conf) };
      });
      expect(emp).toEqual({ ag: [], conf: [] });
    } finally {
      await single.end();
    }
  });
});

test("rediscovery dismissals enforce job and candidate visibility and write permission", async () => {
  const reader = { actorId: people.interviewer.id, flags: INTERVIEWER };
  const writer = { ...reader, flags: ["move_applications"] };
  const [own] = await db.select({ candidateId: applications.candidateId }).from(applications).where(eq(applications.id, theirApp));
  const [hidden] = await db.insert(rediscoveryDismissals)
    .values({ jobId: otherJob, candidateId: otherCandidate }).returning({ id: rediscoveryDismissals.id });
  const [ownJobHiddenCandidate] = await db.insert(rediscoveryDismissals)
    .values({ jobId: theirJob, candidateId: otherCandidate }).returning({ id: rediscoveryDismissals.id });
  const insert = (sql: postgres.TransactionSql) => sql`
    insert into rediscovery_dismissals (job_id, candidate_id, dismissed_by)
    values (${theirJob}, ${own.candidateId}, ${writer.actorId})
    on conflict (job_id, candidate_id) do nothing
  `;
  try {
    expect(await as(writer, (sql) => sql`select id from rediscovery_dismissals where id in (${hidden.id}, ${ownJobHiddenCandidate.id})`)).toHaveLength(0);
    expect((await as(writer, (sql) => sql`delete from rediscovery_dismissals where id in (${hidden.id}, ${ownJobHiddenCandidate.id})`)).count).toBe(0);
    await expect(as(reader, insert)).rejects.toThrow(/row-level security/);
    await expect(as(writer, (sql) => sql`
      insert into rediscovery_dismissals (job_id, candidate_id, dismissed_by)
      values (${theirJob}, ${own.candidateId}, ${people.admin.id})
    `)).rejects.toThrow(/row-level security/);
    expect((await as(writer, insert)).count).toBe(1);
    expect((await as(writer, insert)).count).toBe(0);
    expect(await as(reader, (sql) => sql`select id from rediscovery_dismissals where job_id = ${theirJob} and candidate_id = ${own.candidateId}`)).toHaveLength(1);
    expect((await as(reader, (sql) => sql`delete from rediscovery_dismissals where job_id = ${theirJob} and candidate_id = ${own.candidateId}`)).count).toBe(0);
    expect((await as(writer, (sql) => sql`delete from rediscovery_dismissals where job_id = ${theirJob} and candidate_id = ${own.candidateId}`)).count).toBe(1);
  } finally {
    await db.delete(rediscoveryDismissals).where(inArray(rediscoveryDismissals.id, [hidden.id, ownJobHiddenCandidate.id]));
    await db.delete(rediscoveryDismissals).where(and(eq(rediscoveryDismissals.jobId, theirJob), eq(rediscoveryDismissals.candidateId, own.candidateId)));
  }
});

test("pennyats_rediscovery_is_unhired suppresses hidden confidential hires and denies unauthorized probes", async () => {
  const [unhired] = await db.insert(candidates).values({ fullName: `RLS Unhired ${randomUUID().slice(0, 6)}` }).returning({ id: candidates.id });
  const [secretlyHired] = await db.insert(candidates).values({ fullName: `RLS SecretHire ${randomUUID().slice(0, 6)}` }).returning({ id: candidates.id });
  try {
    await db.insert(applications).values([
      { candidateId: unhired.id, jobId: otherJob, status: "rejected" },
      { candidateId: secretlyHired.id, jobId: otherJob, status: "rejected" },
      { candidateId: secretlyHired.id, jobId: confidentialJob, status: "hired" },
    ]);
    const recruiter = { actorId: people.recruiter.id, flags: RECRUITER };
    const check = (actor: Settings, candidateId: string, targetJobId: string) =>
      as(actor, (q) => q`select pennyats_rediscovery_is_unhired(${candidateId}::uuid, ${targetJobId}::uuid) as ok`).then((r) => r[0].ok);
    // Visible prior app + visible target job: unhired returns true, confidentially hired returns false.
    expect(await check(recruiter, unhired.id, theirJob)).toBe(true);
    expect(await check(recruiter, secretlyHired.id, theirJob)).toBe(false);
    // Unauthorized actor, invisible target job, or invisible candidate all return false.
    expect(await check({ actorId: null, flags: [] }, unhired.id, theirJob)).toBe(false);
    expect(await check(recruiter, unhired.id, confidentialJob)).toBe(false);
    expect(await check({ actorId: people.interviewer.id, flags: INTERVIEWER }, unhired.id, theirJob)).toBe(false);
  } finally {
    await db.delete(candidates).where(inArray(candidates.id, [unhired.id, secretlyHired.id]));
  }
});

test.describe("workflow_rules (#345, #377)", () => {
  const denied = /row-level security/;
  const def = JSON.stringify({ trigger: "stage.entered", conditions: {}, actions: [{ type: "tag", tag: "rls-tag" }] });
  const createdIds: string[] = [];

  const insertRule = (name: string, jobId: string | null, enabled = false) =>
    (q: Parameters<Parameters<typeof as>[1]>[0]) =>
      q`insert into workflow_rules (name, job_id, enabled, definition) values (${name}, ${jobId}, ${enabled}, ${def}::jsonb) returning id, approved_by, generation`;

  test.afterAll(async () => {
    if (createdIds.length) await db.delete(workflowRules).where(inArray(workflowRules.id, createdIds));
  });

  test("admin can insert, update, and delete org-wide and job-scoped rules; unpermitted roles are refused", async () => {
    const suffix = randomUUID().slice(0, 6);
    const admin = { actorId: people.admin.id, flags: [...ADMIN, "workflow_manage"] };
    const limitedManager = { actorId: people.recruiter.id, flags: [...RECRUITER, "workflow_manage"] };
    const teamManager = { actorId: people.interviewer.id, flags: [...INTERVIEWER, "workflow_manage"] };
    const recruiter = { actorId: people.recruiter.id, flags: RECRUITER };
    const interviewer = { actorId: people.interviewer.id, flags: INTERVIEWER };
    const noActor = { actorId: null, flags: [] };
    const systemOnly = { actorId: null, flags: ["system"] };

    // Admin inserts org-wide, open job-scoped, and confidential job-scoped rules.
    const [orgRule] = await as(admin, insertRule(`RLS Org ${suffix}`, null));
    createdIds.push(orgRule.id);
    const [jobRule] = await as(admin, insertRule(`RLS Job ${suffix}`, otherJob));
    createdIds.push(jobRule.id);
    const [confRule] = await as(admin, insertRule(`RLS Conf ${suffix}`, confidentialJob));
    createdIds.push(confRule.id);

    expect(orgRule.approved_by).toBe(people.admin.id);
    expect(jobRule.approved_by).toBe(people.admin.id);
    expect(confRule.approved_by).toBe(people.admin.id);

    // Admin can update (generation advances) and read all three.
    const [updated] = await as(admin, (q) =>
      q`update workflow_rules set name = ${`RLS Org Edited ${suffix}`} where id = ${orgRule.id} returning generation, approved_by`,
    );
    expect(updated.generation).toBe(2);
    expect(updated.approved_by).toBe(people.admin.id);

    const adminVisible = await as(admin, (q) =>
      q`select id from workflow_rules where id in (${orgRule.id}, ${jobRule.id}, ${confRule.id})`,
    );
    expect(adminVisible).toHaveLength(3);

    // A settings manager without view_confidential can manage org-wide and open-job rules,
    // but cannot read, insert, update, delete, or re-scope a rule onto a confidential job.
    const limitedVisible = await as(limitedManager, (q) =>
      q`select id from workflow_rules where id in (${orgRule.id}, ${jobRule.id}, ${confRule.id})`,
    );
    expect(limitedVisible.map((r) => r.id).sort()).toEqual([orgRule.id, jobRule.id].sort());
    const [limitedOwn] = await as(limitedManager, insertRule(`RLS Limited Open ${suffix}`, otherJob));
    createdIds.push(limitedOwn.id);
    expect((await as(limitedManager, (q) => q`delete from workflow_rules where id = ${limitedOwn.id}`)).count).toBe(1);
    await expect(as(limitedManager, insertRule(`RLS Conf Denied ${suffix}`, confidentialJob))).rejects.toThrow(denied);
    await expect(
      as(limitedManager, (q) => q`update workflow_rules set job_id = ${confidentialJob} where id = ${orgRule.id}`),
    ).rejects.toThrow(denied);
    expect((await as(limitedManager, (q) => q`update workflow_rules set name = 'x' where id = ${confRule.id}`)).count).toBe(0);
    expect((await as(limitedManager, (q) => q`delete from workflow_rules where id = ${confRule.id}`)).count).toBe(0);

    // A team-scoped workflow manager (without view_all_jobs) can manage their own job's rules, not other jobs.
    const [teamRule] = await as(teamManager, insertRule(`RLS Team Job ${suffix}`, theirJob));
    createdIds.push(teamRule.id);
    expect((await as(teamManager, (q) => q`delete from workflow_rules where id = ${teamRule.id}`)).count).toBe(1);
    await expect(as(teamManager, insertRule(`RLS Other Job Denied ${suffix}`, otherJob))).rejects.toThrow(denied);

    // Interviewer, recruiter without workflow_manage, bare no-actor, and system cannot read, insert, update, or delete.
    for (const actor of [interviewer, recruiter, noActor, systemOnly]) {
      await expect(as(actor, insertRule(`RLS Denied Org ${suffix}`, null))).rejects.toThrow(denied);
      await expect(as(actor, insertRule(`RLS Denied Job ${suffix}`, theirJob))).rejects.toThrow(denied);
      expect(await as(actor, (q) => q`select id from workflow_rules where id in (${orgRule.id}, ${jobRule.id}, ${confRule.id})`)).toHaveLength(0);
      expect((await as(actor, (q) => q`update workflow_rules set name = 'x' where id = ${orgRule.id}`)).count).toBe(0);
      expect((await as(actor, (q) => q`delete from workflow_rules where id = ${orgRule.id}`)).count).toBe(0);
    }

    // Enabling a rule without an approving user fails the trigger even with workflow_manage.
    await expect(
      as({ actorId: null, flags: ["workflow_manage"] }, insertRule(`RLS No Approver ${suffix}`, null, true)),
    ).rejects.toThrow(/Rule activation needs an approving user/);

    // Admin can archive (delete) all three rules.
    expect((await as(admin, (q) => q`delete from workflow_rules where id in (${orgRule.id}, ${jobRule.id}, ${confRule.id})`)).count).toBe(3);
  });
});
