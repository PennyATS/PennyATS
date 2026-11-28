import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_TOUR_STEPS,
  INTERVIEWER_TOUR_STEPS,
  tourStepsFor,
  tourVariantForRole,
} from "./product-tour";

test("admin tour covers jobs, pipeline, candidates, reports, and settings", () => {
  assert.deepEqual(
    ADMIN_TOUR_STEPS.map((s) => s.id),
    ["welcome", "jobs", "pipeline", "candidates", "reports", "settings"],
  );
});

test("interviewer tour is shorter and covers jobs and scorecards", () => {
  assert.deepEqual(
    INTERVIEWER_TOUR_STEPS.map((s) => s.id),
    ["welcome", "jobs", "scorecards"],
  );
  assert.ok(INTERVIEWER_TOUR_STEPS.length < ADMIN_TOUR_STEPS.length);
});

test("role picks the tour variant", () => {
  assert.equal(tourVariantForRole("admin"), "admin");
  assert.equal(tourVariantForRole("recruiter"), "admin");
  assert.equal(tourVariantForRole("hiring_manager"), "admin");
  assert.equal(tourVariantForRole("interviewer"), "interviewer");
  assert.equal(tourStepsFor("interviewer")[0].id, "welcome");
});
