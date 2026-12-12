import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeWorkflowRuleCursor,
  encodeWorkflowRuleCursor,
  presentWorkflowRule,
  type WorkflowRuleLabels,
} from "./workflow-rule-view";

const templateId = "33333333-3333-4333-8333-333333333333";
const userId = "44444444-4444-4444-8444-444444444444";
const stageId = "55555555-5555-4555-8555-555555555555";
const webhookId = "66666666-6666-4666-8666-666666666666";
const leakedEmail = "ada@secret.example";
const leakedUrl = "https://hooks.example/h?key=supersecret";
const labels: WorkflowRuleLabels = {
  stageNames: new Map([[stageId, "Onsite"]]),
  templateNames: new Map([[templateId, "Hiring manager note"]]),
  userNames: new Map([[userId, "Alex Interviewer"]]),
};

test("workflow rule pages round-trip an alphabetical cursor and reject junk", () => {
  const cursor = encodeWorkflowRuleCursor("Onsite tag", userId);
  assert.deepEqual(decodeWorkflowRuleCursor(cursor), { ok: true, name: "Onsite tag", id: userId });
  assert.deepEqual(decodeWorkflowRuleCursor("not-a-cursor"), { ok: false });
  assert.deepEqual(decodeWorkflowRuleCursor(encodeWorkflowRuleCursor("x", "not-a-uuid")), { ok: false });
});

test("a rule view keeps scope and trigger and drops addresses, urls, and raw payloads", () => {
  const view = presentWorkflowRule({
    id: "11111111-1111-4111-8111-111111111111",
    name: "Onsite tag and email",
    enabled: true,
    generation: 4,
    jobId: "22222222-2222-4222-8222-222222222222",
    jobTitle: "Account Executive",
    confidential: false,
    definition: {
      trigger: "stage.entered",
      conditions: { stage: stageId, source: leakedEmail, tag: "onsite-ready", department: "G&A" },
      actions: [
        { type: "tag", tag: "onsite-ready" },
        { type: "email", templateId, recipient: "hiring_manager", allowRejected: false, body: "Offer letter attached" },
        { type: "webhook", webhookId, url: leakedUrl },
        { type: "assign_interviewer", userId, email: leakedEmail },
      ],
    },
  }, labels);
  const dumped = JSON.stringify(view);
  for (const secret of [leakedEmail, leakedUrl, "supersecret", webhookId, templateId, userId, stageId, "Offer letter"]) {
    assert.equal(dumped.includes(secret), false, secret);
  }
  assert.equal(view.trigger, "unavailable");
  assert.equal(view.actions.length, 0);
  assert.equal(view.scope, "job");
  assert.equal(view.generation, 4);

  const clean = presentWorkflowRule({
    id: "11111111-1111-4111-8111-111111111111",
    name: "Onsite tag and email",
    enabled: true,
    generation: 2,
    jobId: null,
    jobTitle: null,
    confidential: null,
    definition: {
      trigger: "stage.entered",
      conditions: { stage: stageId, source: leakedEmail, tag: "onsite-ready", department: "Engineering" },
      actions: [
        { type: "tag", tag: "onsite-ready" },
        { type: "email", templateId, recipient: "hiring_manager", allowRejected: false },
        { type: "webhook", webhookId },
        { type: "assign_interviewer", userId },
      ],
    },
  }, labels);
  assert.equal(clean.scope, "organization");
  assert.equal(clean.job_id, null);
  assert.equal(clean.confidential, false);
  assert.equal(clean.trigger, "stage.entered");
  assert.equal(clean.conditions.stage, "Onsite");
  assert.equal(clean.conditions.source, null);
  assert.equal(clean.conditions.tag, "onsite-ready");
  assert.deepEqual(clean.actions.map((action) => action.summary), [
    'Add tag "onsite-ready"',
    'Send email template "Hiring manager note" to the hiring manager',
    "Call a configured webhook",
    "Assign Alex Interviewer as interviewer",
  ]);
  const cleanDump = JSON.stringify(clean);
  assert.equal(cleanDump.includes(webhookId), false);
  assert.equal(cleanDump.includes(templateId), false);
  assert.equal(cleanDump.includes(leakedEmail), false);
});
