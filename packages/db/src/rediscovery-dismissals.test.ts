import assert from "node:assert/strict";
import test from "node:test";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { rediscoveryDismissals } from "./schema";

const config = getTableConfig(rediscoveryDismissals);
const dialect = new PgDialect();

test("dismissals are unique by job and candidate and follow deletion of either", () => {
  const unique = config.indexes.find((index) => index.config.unique);
  assert.deepEqual(unique?.config.columns.map((column) => "name" in column ? column.name : undefined), ["job_id", "candidate_id"]);
  const deleteAction = Object.fromEntries(config.foreignKeys.map((key) => [key.reference().columns[0].name, key.onDelete]));
  assert.deepEqual(deleteAction, { job_id: "cascade", candidate_id: "cascade", dismissed_by: "set null" });
});

test("dismissal policies limit reads to visible records and writes to authorized users", () => {
  assert.equal(config.enableRLS, true);
  assert.deepEqual(config.policies.map((policy) => policy.for).sort(), ["delete", "insert", "select"]);
  for (const policy of config.policies) {
    const condition = policy.for === "insert" ? policy.withCheck : policy.using;
    assert.ok(condition);
    const { sql } = dialect.sqlToQuery(condition);
    assert.match(sql, /pennyats_can_see_job\(job_id\) AND pennyats_can_see_candidate\(candidate_id\)/);
    if (policy.for === "select") {
      assert.doesNotMatch(sql, /move_applications/);
    } else {
      assert.match(sql, /pennyats_flag\('move_applications'\)/);
      assert.match(sql, /pennyats_team_role\(job_id\) IN \('hiring_manager', 'recruiter', 'coordinator'\)/);
    }
    if (policy.for === "insert") assert.match(sql, /dismissed_by = pennyats_actor\(\)/);
  }
});
