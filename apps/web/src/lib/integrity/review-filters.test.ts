import assert from "node:assert/strict";
import { test } from "node:test";
import { hasReviewFilters, readReviewFilters, reviewDateRange, reviewFiltersQuery, ruleMeta } from "./review-filters";

const job = "0b4c2c1e-1111-4222-8333-944455556666";

test("defaults to open observations with no other filter", () => {
  const f = readReviewFilters({});
  assert.deepEqual(f, { job: undefined, rule: undefined, status: "open", severity: undefined, from: undefined, to: undefined });
  assert.equal(reviewFiltersQuery(f), "");
  assert.equal(hasReviewFilters(f), false);
});

test("valid values round-trip through the query string", () => {
  const f = readReviewFilters({ job, rule: "phone.shared", status: "dismissed", severity: "needs_review", from: "2026-11-01", to: "2026-11-30" });
  const again = readReviewFilters(Object.fromEntries(new URLSearchParams(reviewFiltersQuery(f))));
  assert.deepEqual(again, f);
  assert.equal(readReviewFilters({ status: "all" }).status, "all");
});

test("junk is dropped rather than trusted", () => {
  const f = readReviewFilters({
    job: "1; drop table candidates",
    rule: "fraud.score",
    status: "rejected",
    severity: "critical",
    from: "2026-13-45",
    to: "yesterday",
  });
  assert.deepEqual(f, { job: undefined, rule: undefined, status: "open", severity: undefined, from: undefined, to: undefined });
  assert.equal(readReviewFilters({ rule: ["phone.shared", "x"] }).rule, "phone.shared");
});

test("the date window includes the whole last day", () => {
  const { from, until } = reviewDateRange({ from: "2026-11-01", to: "2026-11-30" });
  assert.equal(from!.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(until!.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.deepEqual(reviewDateRange({}), { from: null, until: null });
});

test("every shipped rule has metadata to explain it", () => {
  assert.ok(ruleMeta("phone.shared")?.cannotEstablish);
  assert.equal(ruleMeta("nope"), undefined);
});
