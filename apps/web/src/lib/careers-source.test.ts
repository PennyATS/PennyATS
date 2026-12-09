import assert from "node:assert/strict";
import { test } from "node:test";
import { careersSource, cleanSourceLabel, sourceFromParams } from "./careers-source";

test("labels are short, lowercase, and plain", () => {
  assert.equal(cleanSourceLabel("LinkedIn"), "linkedin");
  assert.equal(cleanSourceLabel("  <script>alert(1)</script> "), "script alert 1 script");
  assert.equal(cleanSourceLabel("x".repeat(100))?.length, 40);
  assert.equal(cleanSourceLabel("***"), null);
  assert.equal(cleanSourceLabel(undefined), null);
  assert.equal(cleanSourceLabel(["a"]), null);
});

test("source beats utm_source beats ref", () => {
  assert.equal(sourceFromParams({ source: "x-ads", utm_source: "y" }), "x-ads");
  assert.equal(sourceFromParams({ utm_source: "newsletter", ref: "z" }), "newsletter");
  assert.equal(sourceFromParams({ ref: ["friend", "other"] }), "friend");
  assert.equal(sourceFromParams({}), null);
});

test("the stored source keeps the default prefix so reports stay grouped", () => {
  assert.equal(careersSource(null), "Careers page");
  assert.equal(careersSource("LinkedIn"), "Careers page (linkedin)");
  assert.equal(careersSource("!!!"), "Careers page");
});
