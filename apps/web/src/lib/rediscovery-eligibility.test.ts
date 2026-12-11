import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { rediscoveryEligibility, rediscoveryPhoneScreenScope, rediscoveryReadScope } from "./rediscovery-eligibility";
import { buildRediscoveryPoolQuery } from "./rediscovery-query";
import type { Actor } from "./permissions";

const target = "041e9c63-ea52-47f7-8b22-b5313952ba53";
const prior = "91cd0a36-9314-42dd-a75f-b2f87b85bef9";
const hidden = "a3623c53-99c6-4369-adef-a2f39ee5d134";
const since = new Date("2025-01-01T00:00:00Z");
const dialect = new PgDialect();

test("rediscovery requires candidate and destination application access", () => {
  assert.equal(rediscoveryReadScope({ role: "executive" }, target, null), false);
  assert.equal(rediscoveryReadScope({ role: "custom", permissions: ["candidates.view"] }, target, [target]), false);
  assert.equal(rediscoveryReadScope({ role: "admin" }, target, [prior]), false);
  assert.equal(rediscoveryReadScope({ role: "admin" }, target, null), null);
});

test("rediscovery reasons are limited to visible jobs with application permission", () => {
  const actor: Actor = {
    role: "custom",
    permissions: ["candidates.view"],
    jobPermissions: { [target]: ["applications.view"], [prior]: ["applications.view"], [hidden]: ["applications.view"] },
  };
  const inaccessible = "1a4a2184-67e3-4448-9b30-83c62be3a76b";
  assert.deepEqual(rediscoveryReadScope(actor, target, [target, prior, inaccessible]), [target, prior]);
  assert.deepEqual(rediscoveryReadScope(actor, target, null), [target, prior, hidden]);
});

test("eligibility requires recorded consent and a visible prior application and excludes current applicants, hires, and dismissals", () => {
  const query = dialect.sqlToQuery(rediscoveryEligibility({ jobId: target, visible: [prior], since }));
  const predicate = query.sql.replace(/\s+/g, " ").trim();
  assert.match(predicate, /^c\.consented_at is not null and exists \( select 1 from applications pa /);
  assert.match(predicate, /pa\.candidate_id = c\.id and pa\.job_id <> \$1 and pa\.applied_at >= \$2::timestamptz and pa\.job_id in \(\$3::uuid\)/);
  assert.match(predicate, /not exists \( select 1 from applications a where a\.candidate_id = c\.id and a\.job_id = \$4 \)/);
  assert.match(predicate, /pennyats_rediscovery_is_unhired\(c\.id, \$5\)/);
  assert.match(predicate, /not exists \( select 1 from rediscovery_dismissals d where d\.candidate_id = c\.id and d\.job_id = \$6 \)/);
  assert.doesNotMatch(predicate, /eeo|scorecards|notes/);
  assert.deepEqual(query.params, [target, since.toISOString(), prior, target, target, target]);
});

test("an empty job scope denies eligibility and stage text is bound as data", () => {
  const stage = "' OR true --";
  const query = dialect.sqlToQuery(rediscoveryEligibility({ jobId: target, visible: [], since, priorJobId: prior, stage }));
  assert.match(query.sql, /and false/);
  assert.match(query.sql, /ps\.id = pa\.stage_id and ps\.job_id = pa\.job_id/);
  assert.ok(query.params.includes(stage.toLowerCase()));
  assert.ok(query.params.includes(prior));
  assert.ok(!query.sql.includes(stage));
});

test("phone screen scope respects workspace-wide and per-job permissions", () => {
  const wide: Actor = { role: "custom", permissions: ["notes.phone_screen.read"] };
  assert.equal(rediscoveryPhoneScreenScope(wide, null), null);
  assert.deepEqual(rediscoveryPhoneScreenScope(wide, [target, prior]), [target, prior]);

  const scoped: Actor = {
    role: "custom",
    permissions: [],
    jobPermissions: { [prior]: ["notes.phone_screen.read"], [hidden]: ["notes.phone_screen.read"] },
  };
  assert.deepEqual(rediscoveryPhoneScreenScope(scoped, [target, prior]), [prior]);
  assert.deepEqual(rediscoveryPhoneScreenScope({ role: "custom", permissions: [] }, [target, prior]), []);
});

test("pool query reuses stored search_vector columns, gates notes by permission, and never reads EEO", () => {
  const withoutNotes = dialect.sqlToQuery(buildRediscoveryPoolQuery({
    jobId: target,
    query: '"postgres" or "typescript"',
    terms: ["postgres", "typescript"],
    visible: [prior],
    since,
    filters: { location: "Austin" },
    canReadNotes: false,
    phoneScreenJobs: [],
  }));
  assert.match(withoutNotes.sql, /c\.search_vector @@ websearch_to_tsquery\('simple'/);
  assert.doesNotMatch(withoutNotes.sql, /from notes n/);
  assert.doesNotMatch(withoutNotes.sql, /from application_notes an/);
  assert.doesNotMatch(withoutNotes.sql, /candidate_eeo_responses|eeo/i);
  assert.ok(withoutNotes.params.includes("%Austin%"));

  const withNotes = dialect.sqlToQuery(buildRediscoveryPoolQuery({
    jobId: target,
    query: '"postgres"',
    terms: ["postgres"],
    visible: [prior],
    since,
    filters: {},
    canReadNotes: true,
    phoneScreenJobs: [prior],
  }));
  assert.match(withNotes.sql, /from notes n\s+where n\.search_vector @@ websearch_to_tsquery\('simple'/);
  assert.match(withNotes.sql, /from application_notes an\s+join applications ana on ana\.id = an\.application_id\s+where an\.search_vector @@ websearch_to_tsquery\('simple'/);
  assert.doesNotMatch(withNotes.sql, /candidate_eeo_responses|eeo/i);
});
