import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_BULK_REDISCOVERY,
  hasRediscoveryFilters,
  normalizeBulkCandidateIds,
  parseRediscoveryFilters,
  rediscoveryQueryString,
} from "./rediscovery-actions-core";

const JOB_ID = "91cd0a36-9314-42dd-a75f-b2f87b85bef9";

test("parseRediscoveryFilters validates UUIDs, strips # from tags, and ignores default window", () => {
  const parsed = parseRediscoveryFilters({
    rd_job: JOB_ID,
    rd_stage: "Technical interview",
    rd_silver: "1",
    rd_tag: "#Postgres",
    rd_location: "Portland",
    rd_window: "12",
  });
  assert.deepEqual(parsed, {
    priorJobId: JOB_ID,
    stage: "Technical interview",
    silverMedalistsOnly: true,
    tag: "postgres",
    location: "Portland",
    windowMonths: 12,
  });
  assert.equal(hasRediscoveryFilters(parsed), true);
  assert.equal(
    rediscoveryQueryString(parsed),
    `rd_job=${JOB_ID}&rd_stage=Technical+interview&rd_silver=1&rd_tag=postgres&rd_location=Portland&rd_window=12`,
  );
});

test("parseRediscoveryFilters drops invalid UUIDs, out-of-range windows, and default 24m window", () => {
  const parsed = parseRediscoveryFilters({
    rd_job: "not-a-uuid",
    rd_window: "24",
    rd_silver: "0",
  });
  assert.deepEqual(parsed, {
    priorJobId: undefined,
    stage: undefined,
    silverMedalistsOnly: undefined,
    tag: undefined,
    location: undefined,
    windowMonths: undefined,
  });
  assert.equal(hasRediscoveryFilters(parsed), false);
  assert.equal(rediscoveryQueryString(parsed), "");

  assert.equal(parseRediscoveryFilters({ rd_window: "999" }).windowMonths, undefined);
  assert.equal(parseRediscoveryFilters({ rd_window: "0" }).windowMonths, undefined);
});

test("normalizeBulkCandidateIds deduplicates, drops invalid UUIDs, and caps at MAX_BULK_REDISCOVERY", () => {
  const many = Array.from({ length: MAX_BULK_REDISCOVERY + 10 }, (_, i) =>
    `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  );
  const result = normalizeBulkCandidateIds(["not-valid", many[0], ...many]);
  assert.equal(result.length, MAX_BULK_REDISCOVERY);
  assert.equal(result[0], many[0]);
  assert.equal(new Set(result).size, MAX_BULK_REDISCOVERY);
});
