/**
 * Reproducible Phase 1 talent pool rediscovery benchmark and deletion/anonymization check (#251, #258).
 * Seeds 10,000 synthetic consented candidates with realistic resumes and prior applications,
 * captures EXPLAIN showing GIN index usage, measures end-to-end latency (target < 500 ms),
 * and proves deleted or consent-cleared (anonymized) candidates disappear immediately.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { applications, candidates, jobs, stages } from "@pennyats/db";
import { expect, test } from "./fixtures";
import { db, seededUsers } from "./api-helpers";
import type { SessionUser } from "../../src/lib/auth";
import { withActor } from "../../src/lib/db-context";
import { permissionsForRole } from "../../src/lib/permissions";
import { jobTerms, toWebSearchQuery } from "../../src/lib/rediscovery";
import { buildRediscoveryPoolQuery, findRediscoveryCandidates } from "../../src/lib/rediscovery-query";

test("rediscovery across 10,000 synthetic candidates stays under 500 ms and excludes deleted/anonymized candidates", async () => {
  test.setTimeout(180_000);
  const tag = randomUUID().slice(0, 8);
  const source = `rediscovery-bench-${tag}`;
  const token = `rdbench${tag}`;
  const seeded = (await seededUsers()).admin;
  const admin: SessionUser = {
    ...seeded,
    roleName: "Admin",
    avatarColor: "",
    timeZone: null,
    permissions: permissionsForRole("admin"),
    jobPermissions: {},
  };

  const [targetJob] = await db
    .insert(jobs)
    .values({
      slug: `rd-bench-target-${tag}`,
      title: `Kubernetes Postgres Architect`,
      description: `${token} kubernetes postgres`,
      status: "open",
    })
    .returning({ id: jobs.id, title: jobs.title, description: jobs.description });
  const [priorJob] = await db
    .insert(jobs)
    .values({
      slug: `rd-bench-prior-${tag}`,
      title: `Backend Engineer`,
      description: "Production backend systems.",
      status: "open",
    })
    .returning({ id: jobs.id });
  const [priorStage] = await db
    .insert(stages)
    .values({ jobId: priorJob.id, name: "Technical interview", position: 1 })
    .returning({ id: stages.id });

  try {
    // Seed 10,000 consented candidates with realistic resume text (~5% match the target job's rare token).
    await db.execute(sql`
      with inserted as (
        insert into candidates (full_name, email, source, location, tags, resume_text, consented_at)
        select
          'Bench Candidate ' || n,
          'rdbench-' || ${tag} || '-' || n || '@example.com',
          ${source},
          case when n % 3 = 0 then 'Portland, OR' when n % 3 = 1 then 'Austin, TX' else 'New York, NY' end,
          case when n % 50 = 0 then array['kubernetes', 'postgres']::text[] else array['operations', 'support']::text[] end,
          case when n % 50 = 0
            then 'Experienced backend engineer working with ' || ${token} || ', kubernetes, postgres, and distributed services in production.'
            else 'Customer operations coordinator managing onboarding workflows, documentation, and quarterly account reviews.'
          end,
          now() - ((n % 365) || ' days')::interval
        from generate_series(1, 10000) as n
        returning id
      )
      insert into applications (candidate_id, job_id, stage_id, status, rejection_reason, applied_at)
      select id, ${priorJob.id}::uuid, ${priorStage.id}::uuid, 'rejected', 'Position filled', now() - interval '60 days'
      from inserted
    `);
    await db.execute(sql`analyze candidates`);
    await db.execute(sql`analyze applications`);

    const terms = jobTerms({ title: targetJob.title, description: targetJob.description });
    const query = toWebSearchQuery(terms);
    const poolQuery = buildRediscoveryPoolQuery({
      jobId: targetJob.id,
      query,
      terms,
      visible: null,
      since: new Date(Date.now() - 24 * 30 * 24 * 60 * 60 * 1000),
      filters: {},
      canReadNotes: false,
      phoneScreenJobs: [],
    });
    const planRows = await db.execute<{ "QUERY PLAN": unknown }>(sql`explain (analyze, format text) ${poolQuery}`);
    const plan = planRows.map((r) => String(r["QUERY PLAN"])).join("\n");
    console.log(`Rediscovery EXPLAIN ANALYZE (10,000 candidates):\n${plan}`);

    const indexedPlan = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const rows = await tx.execute<{ "QUERY PLAN": unknown }>(sql`explain (format text) ${poolQuery}`);
      return rows.map((r) => String(r["QUERY PLAN"])).join("\n");
    });
    expect(indexedPlan).toContain("candidates_search_vector_idx");

    const timings: number[] = [];
    let sampleIds: string[] = [];
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const rows = await withActor(admin, () =>
        findRediscoveryCandidates({
          user: admin,
          job: { id: targetJob.id, title: targetJob.title, description: targetJob.description },
          limit: 25,
        }),
      );
      const elapsed = performance.now() - start;
      expect(rows).toHaveLength(25);
      if (i === 0) sampleIds = rows.map((r) => r.candidateId);
      if (i >= 2) timings.push(elapsed);
    }
    timings.sort((a, b) => a - b);
    const median = timings[2];
    console.log(
      `Rediscovery over 10,000 synthetic candidates: median ${median.toFixed(1)} ms (runs: ${timings.map((t) => t.toFixed(1)).join(", ")} ms)`,
    );
    expect(median).toBeLessThan(500);

    // Deleted and anonymized (consent withdrawn / resume scrubbed) candidates disappear immediately.
    const [toDelete, toAnonymize] = sampleIds;
    await db.delete(candidates).where(eq(candidates.id, toDelete));
    await db
      .update(candidates)
      .set({ fullName: "Anonymized", email: null, resumeText: null, tags: [], consentedAt: null })
      .where(eq(candidates.id, toAnonymize));

    const after = await withActor(admin, () =>
      findRediscoveryCandidates({
        user: admin,
        job: { id: targetJob.id, title: targetJob.title, description: targetJob.description },
        limit: 50,
      }),
    );
    const afterIds = new Set(after.map((r) => r.candidateId));
    expect(afterIds.has(toDelete)).toBe(false);
    expect(afterIds.has(toAnonymize)).toBe(false);
  } finally {
    await db.delete(candidates).where(eq(candidates.source, source));
    await db.delete(jobs).where(inArray(jobs.id, [targetJob.id, priorJob.id]));
  }
});
