import assert from "node:assert/strict";
import { test } from "node:test";
import { rankingPlan, SEARCH_FIELD_WEIGHTS } from "./candidate-ranking";

test("positive Boolean clauses preserve phrases and exclude negated clauses", () => {
  assert.deepEqual(rankingPlan('python AND (django OR "machine learning") -intern'), {
    terms: ["python", "django", "machine learning"], sort: "relevance",
  });
});
test("nested negation restores positive evidence and deduplicates terms", () => {
  assert.deepEqual(rankingPlan("NOT NOT Python OR python NOT (intern OR junior)"), {
    terms: ["Python"], sort: "relevance",
  });
});
test("empty, malformed and negative-only searches stay newest first", () => {
  for (const query of [undefined, "", "AND OR NOT", "NOT intern", "-intern"]) {
    assert.deepEqual(rankingPlan(query), { terms: [], sort: "newest" });
  }
});
test("explicit newest wins without changing extracted terms", () => {
  assert.deepEqual(rankingPlan("backend", "newest"), { terms: ["backend"], sort: "newest" });
  assert.equal(rankingPlan("backend", "invalid").sort, "relevance");
});
test("field weights prioritize name and tags before resume and notes", () => {
  assert.deepEqual(SEARCH_FIELD_WEIGHTS, { name: "A", tags: "A", resume: "B", note: "C", rejection: "C" });
});
