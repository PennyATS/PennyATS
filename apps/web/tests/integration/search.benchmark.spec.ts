/** Reproducible Phase 1 search benchmark against a disposable integration database. */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { apiKeys, candidates } from "@pennyats/db";
import { eq } from "drizzle-orm";
import { expect, test } from "./fixtures";
import { ALL_SCOPES, db, makeKey, seededUsers } from "./api-helpers";

// On-demand CI run 47979113793 measured 266.7 ms. Allow 2x that baseline on shared runners.
const BASELINE_MEDIAN_MS = 266.7;

test("ranked search across 10,000 synthetic candidates", async ({ request }) => {
  test.setTimeout(120_000);
  const source = `search-benchmark-${randomUUID()}`;
  const { admin } = await seededUsers();
  const key = await makeKey(admin.id, ALL_SCOPES);
  try {
    await db.execute(sql`insert into candidates (full_name, source, tags, resume_text)
      select 'Synthetic Candidate ' || n, ${source},
        case when n % 10 = 0 then array['benchsearch']::text[] else array['other']::text[] end,
        case when n % 10 = 0 then 'backend engineer on call' else 'product designer' end
      from generate_series(1, 10000) as n`);
    const timings: number[] = [];
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const response = await request.get("/api/v1/candidates", {
        headers: { Authorization: `Bearer ${key.key}` },
        params: { q: "benchsearch", sort: "relevance", limit: "50" },
      });
      const elapsed = performance.now() - start;
      expect(response.status()).toBe(200);
      const page = await response.json();
      expect(page.data).toHaveLength(50);
      if (i >= 2) timings.push(elapsed);
    }
    timings.sort((a, b) => a - b);
    const median = timings[2];
    console.log(`Ranked search over 10,000 synthetic candidates: median ${median.toFixed(1)} ms (five warm API requests)`);
    expect(median).toBeLessThan(BASELINE_MEDIAN_MS * 2);
  } finally {
    await db.delete(candidates).where(eq(candidates.source, source));
    await db.delete(apiKeys).where(eq(apiKeys.id, key.id));
  }
});
