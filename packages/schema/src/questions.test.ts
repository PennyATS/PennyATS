import { test } from "node:test";
import assert from "node:assert/strict";
import { Job } from "./format";
const q = { id: "00000000-0000-4000-8000-000000000001", type: "single_select", label: "Location", help_text: "", required: true, options: ["A", "B"] };
test("portable job questions reject duplicate ids and impossible choice lists", () => {
  const schema = Job.shape.application_questions;
  assert.equal(schema.safeParse([q]).success, true);
  for (const value of [[q, q], [{ ...q, options: [] }], [{ ...q, options: ["A", " A "] }]]) assert.equal(schema.safeParse(value).success, false);
  assert.equal(schema.safeParse(undefined).success, true);
});
