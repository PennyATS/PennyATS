/**
 * Row-level security (#119), straight against Postgres as the app's restricted role: each role's
 * flags try cross-job reads and writes and must be denied. Also times the main list queries
 * with and without RLS; the numbers are printed for docs/rls.md.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne, notInArray, sql as dsql } from "drizzle-orm";
import { applicationNotes, applications, candidateDocumentFingerprints, candidateEeoResponses, candidateTextFingerprints, candidateEmailVerifications, integrityCheckRuns, integrityFindingEvidence, integrityFindings, integrityReviews, integritySubmissionEvents, jobs, postgres, privacyRequests, rediscoveryDismissals, scorecards, stages } from "@pennyats/db";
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
  const [other] = await db.select({ id: jobs.id }).from(jobs).where(and(notInArray(jobs.id, people.interviewerJobIds), eq(jobs.confidential, false))).limit(1);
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

test("rediscovery dismissals follow the job's visibility (#251)", async () => {
  const mine = { actorId: people.interviewer.id, flags: INTERVIEWER };
  await db.execute(dsql`delete from rediscovery_dismissals where job_id in (${theirJob}, ${otherJob})`);
  await db.insert(rediscoveryDismissals).values({ jobId: otherJob, candidateId: otherCandidate });
  try {
    // Another job's dismissals are invisible, and cannot be written or removed.
    expect((await as(mine, (sql) => sql`select 1 from rediscovery_dismissals where job_id = ${otherJob}`)).length).toBe(0);
    await expect(as(mine, (sql) => sql`insert into rediscovery_dismissals (job_id, candidate_id) values (${otherJob}, ${otherCandidate})`)).rejects.toThrow(/row-level security/);
    expect((await as(mine, (sql) => sql`delete from rediscovery_dismissals where job_id = ${otherJob}`)).count).toBe(0);
    // Their own job works, and repeating a dismissal does not duplicate it.
    await app
      .begin(async (sql) => {
        await sql`select set_config('pennyats.actor_id', ${mine.actorId}, true), set_config('pennyats.flags', '', true)`;
        await sql`insert into rediscovery_dismissals (job_id, candidate_id) values (${theirJob}, ${otherCandidate}) on conflict do nothing`;
        await sql`insert into rediscovery_dismissals (job_id, candidate_id) values (${theirJob}, ${otherCandidate}) on conflict do nothing`;
        expect((await sql`select 1 from rediscovery_dismissals where job_id = ${theirJob}`).length).toBe(1);
        throw new Error("rollback");
      })
      .catch((e: Error) => expect(e.message).toBe("rollback"));
  } finally {
    await db.execute(dsql`delete from rediscovery_dismissals where job_id in (${theirJob}, ${otherJob})`);
  }
});
