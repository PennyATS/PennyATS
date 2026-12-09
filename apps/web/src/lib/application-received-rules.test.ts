import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONFIRMATION_WINDOW_MS, confirmationEnabledForJob, defaultTemplateBody, readApplicationReceived, receivedTriggerKey,
  throttled,
} from "./application-received-rules";

const JOB = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

test("on by default, and a per-job choice wins", () => {
  const s = readApplicationReceived(undefined);
  assert.equal(confirmationEnabledForJob(s, JOB), true);
  assert.equal(confirmationEnabledForJob({ ...s, jobs: { [JOB]: "off" } }, JOB), false);
  assert.equal(confirmationEnabledForJob({ ...s, enabled: false, jobs: { [JOB]: "on" } }, JOB), true);
  assert.equal(confirmationEnabledForJob({ ...s, enabled: false, jobs: { [JOB]: "on" } }, OTHER), false);
});

test("malformed settings fall back safely", () => {
  const s = readApplicationReceived({ enabled: false, templateId: "nope", jobs: { x: "on", [JOB]: "maybe", [OTHER]: "off" } });
  assert.deepEqual(s, { enabled: false, templateId: null, jobs: { [OTHER]: "off" } });
});

test("one record per application", () => {
  assert.equal(receivedTriggerKey("abc"), receivedTriggerKey("abc"));
  assert.notEqual(receivedTriggerKey("abc"), receivedTriggerKey("abd"));
});

test("only one confirmation per candidate per hour", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  assert.equal(throttled([], now), false);
  assert.equal(throttled([new Date(now.getTime() - 5 * 60_000)], now), true);
  assert.equal(throttled([new Date(now.getTime() - CONFIRMATION_WINDOW_MS - 1)], now), false);
});

test("the default wording only mentions the privacy notice when there is one", () => {
  assert.ok(defaultTemplateBody(true).includes("{{privacy_notice_url}}"));
  assert.ok(!defaultTemplateBody(false).includes("privacy"));
});
