import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NON_DISQUALIFYING_REASONS,
  buildReasons,
  isSilverMedalist,
  jobTerms,
  monthsAgo,
  orderByDistinctiveTerms,
  reachedInterview,
  toWebSearchQuery,
  type PriorApplication,
} from "./rediscovery";

const NOW = new Date("2026-12-04T00:00:00Z");

const app = (over: Partial<PriorApplication> = {}): PriorApplication => ({
  jobTitle: "Backend Engineer",
  status: "rejected",
  stageName: "Technical interview",
  rejectionReason: "Hired another candidate",
  hasScorecard: false,
  appliedAt: new Date("2026-06-04T00:00:00Z"),
  ...over,
});

test("job terms put title words first and then frequent description words", () => {
  const terms = jobTerms({
    title: "Senior Backend Engineer",
    description: "You will build Postgres services. Postgres, Kubernetes and Go experience. Postgres tuning.",
  });
  assert.deepEqual(terms.slice(0, 3), ["senior", "backend", "engineer"]);
  assert.equal(terms[3], "postgres");
  assert.ok(terms.includes("kubernetes"));
});

test("job terms drop stop words, numbers, and duplicates, and keep tech punctuation", () => {
  const terms = jobTerms({ title: "C++ and C# Developer", description: "the team will use node.js, node.js and 2024 years" });
  assert.ok(terms.includes("c++"));
  assert.ok(terms.includes("c#"));
  assert.ok(terms.includes("node.js"));
  assert.ok(!terms.includes("the"));
  assert.ok(!terms.includes("2024"));
  assert.equal(terms.filter((t) => t === "node.js").length, 1);
});

test("job terms are capped and survive empty or hostile input", () => {
  const long = Array.from({ length: 200 }, (_, i) => `skill${i}`).join(" ");
  assert.equal(jobTerms({ title: "x", description: long }).length, 24);
  assert.deepEqual(jobTerms({ title: "", description: null }), []);
  assert.doesNotThrow(() => jobTerms({ title: "'; drop table candidates; --", description: "\u0000‮" }));
});

test("the web search query ORs quoted terms and cannot carry operators", () => {
  assert.equal(toWebSearchQuery(["python", "c++"]), '"python" or "c++"');
  assert.equal(toWebSearchQuery(['x" or "y']), '"x or y"');
  assert.equal(toWebSearchQuery([]), "");
});

test("interview detection uses the stage name or any scorecard", () => {
  assert.equal(reachedInterview("Technical interview", false), true);
  assert.equal(reachedInterview("Onsite", false), true);
  assert.equal(reachedInterview("Recruiter screen", false), false);
  assert.equal(reachedInterview("Applied", true), true);
  assert.equal(reachedInterview(null, false), false);
});

test("silver medalist needs a late stage and a non-disqualifying reason", () => {
  assert.equal(isSilverMedalist(app()), true);
  assert.equal(isSilverMedalist(app({ rejectionReason: "Hired another candidate — went with an internal move" })), true);
  assert.equal(isSilverMedalist(app({ rejectionReason: "Technical skills gap" })), false);
  assert.equal(isSilverMedalist(app({ rejectionReason: "Potentially fraudulent application" })), false);
  assert.equal(isSilverMedalist(app({ rejectionReason: "Some free text reason" })), false);
  assert.equal(isSilverMedalist(app({ rejectionReason: null })), false);
  assert.equal(isSilverMedalist(app({ stageName: "Recruiter screen" })), false);
  assert.equal(isSilverMedalist(app({ status: "active" })), false);
  assert.equal(isSilverMedalist(app({ status: "hired" })), false);
  assert.equal(isSilverMedalist(app({ status: "withdrawn", rejectionReason: "Candidate withdrew interest" })), true);
});

test("the allowlist never includes a reason that says something against the person", () => {
  for (const bad of ["Potentially fraudulent application", "Duplicate application", "Unresponsive", "Does not meet minimum qualifications", "Technical skills gap", "Communication", "Values or team alignment"]) {
    assert.ok(!NON_DISQUALIFYING_REASONS.includes(bad), bad);
  }
});

test("months ago rounds down and never goes negative", () => {
  assert.equal(monthsAgo(new Date("2026-06-04T00:00:00Z"), NOW), 6);
  assert.equal(monthsAgo(new Date("2027-01-01T00:00:00Z"), NOW), 0);
});

const baseInput = {
  snippets: ["…built <b>Postgres</b> services…"],
  matchedTerms: ["postgres", "kubernetes"],
  priorApplications: [app()],
  sharedTags: ["backend"],
  latestRecommendation: "Strong yes",
  now: NOW,
};

test("reasons are plain lines built from what the viewer may see", () => {
  const reasons = buildReasons(baseInput, { canSeeScorecards: true });
  const text = reasons.map((r) => r.text);
  assert.ok(text.includes("Profile mentions postgres, kubernetes"));
  assert.ok(text.includes("Applied for Backend Engineer 6 months ago"));
  assert.ok(text.includes("Reached Technical interview"));
  assert.ok(text.some((t) => t.startsWith("Silver medalist for Backend Engineer")));
  assert.ok(text.includes("Shared tags: backend"));
  assert.ok(text.includes("Latest scorecard recommendation: Strong yes"));
});

test("scorecard-derived reasons are omitted without scorecards.view_all", () => {
  const reasons = buildReasons(baseInput, { canSeeScorecards: false });
  assert.ok(!reasons.some((r) => r.kind === "scorecard"));
  assert.ok(!reasons.some((r) => /recommendation/i.test(r.text)));
});

test("reasons never include a numeric score", () => {
  const reasons = buildReasons(baseInput, { canSeeScorecards: true });
  assert.ok(!reasons.some((r) => /\b\d+(\.\d+)?\s*(%|\/\s*\d+|points?)\b/i.test(r.text)));
});

test("a candidate with no prior applications and no matches gets no reasons", () => {
  const reasons = buildReasons({ ...baseInput, snippets: [], matchedTerms: [], priorApplications: [], sharedTags: [], latestRecommendation: null }, { canSeeScorecards: true });
  assert.deepEqual(reasons, []);
});

test("distinctive terms outrank common ones, and title words count double", () => {
  // "senior" and "engineer" are on every row; "kubernetes" is on one; "postgres" on two.
  const row = (id: string, matched: string[], rank = 0.5) => ({ id, matched, rank });
  const rows = [
    row("generic", ["senior", "engineer", "software"]),
    row("rare", ["senior", "engineer", "kubernetes"]),
    row("two", ["senior", "engineer", "postgres"]),
    row("two-b", ["senior", "engineer", "postgres"]),
  ];
  const ordered = orderByDistinctiveTerms(rows, new Set(["senior", "engineer", "software"])).map((r) => r.id);
  assert.equal(ordered.length, 4);
  // A term on every row adds nothing, so the rare skill beats a shared one.
  assert.ok(ordered.indexOf("rare") < ordered.indexOf("two"));
});

test("ordering falls back to full-text rank, then id, and does not change its input", () => {
  const rows = [
    { id: "b", matched: ["x"], rank: 0.2 },
    { id: "a", matched: ["x"], rank: 0.2 },
    { id: "c", matched: ["x"], rank: 0.9 },
  ];
  const copy = JSON.parse(JSON.stringify(rows));
  assert.deepEqual(orderByDistinctiveTerms(rows, new Set()).map((r) => r.id), ["c", "a", "b"]);
  assert.deepEqual(rows, copy);
  assert.deepEqual(orderByDistinctiveTerms([], new Set()), []);
});
