import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseWorkflowRuleInput, summarizeWorkflowRule, type RuleCatalog } from "./workflow-rules";

const jobId = randomUUID();
const stageId = randomUUID();
const templateId = randomUUID();
const webhookId = randomUUID();
const userId = randomUUID();

const catalog: RuleCatalog = {
  jobs: [{ id: jobId, title: "Senior Engineer", confidential: false, department: "Engineering" }],
  stages: [{ id: stageId, jobId, name: "Onsite" }],
  emailTemplates: [{ id: templateId, name: "Onsite Prep" }],
  webhooks: [{ id: webhookId, url: "https://hooks.example.com/ats", active: true }],
  users: [{ id: userId, name: "Alex Rivera", email: "alex@example.com" }],
  interviewTemplates: [],
  stageEmailTemplates: { [stageId]: "Auto Onsite Welcome" },
};

test("parseWorkflowRuleInput rejects unsupported triggers, forbidden actions, and mismatched scope", () => {
  assert.equal(
    parseWorkflowRuleInput({
      name: "SLA rule",
      jobId: null,
      definition: { trigger: "sla.breached", conditions: {}, actions: [{ type: "tag", tag: "late" }] },
    }).ok,
    false,
  );
  assert.equal(
    parseWorkflowRuleInput({
      name: "Auto reject",
      jobId: null,
      definition: { trigger: "stage.entered", conditions: {}, actions: [{ type: "reject" }] },
    }).ok,
    false,
  );
  assert.equal(
    parseWorkflowRuleInput({
      name: "Mismatched job",
      jobId,
      definition: { trigger: "stage.entered", conditions: { job: randomUUID() }, actions: [{ type: "tag", tag: "x" }] },
    }).ok,
    false,
  );
  const valid = parseWorkflowRuleInput({
    name: "  Onsite tag + email  ",
    jobId,
    definition: {
      trigger: "stage.entered",
      conditions: { stage: stageId },
      actions: [
        { type: "tag", tag: "onsite" },
        { type: "email", templateId, recipient: "hiring_manager" },
      ],
    },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.name, "Onsite tag + email");
    assert.equal(valid.value.definition.actions[1].type, "email");
    if (valid.value.definition.actions[1].type === "email") {
      assert.equal(valid.value.definition.actions[1].allowRejected, false);
    }
  }
});

test("summarizeWorkflowRule describes scope, order, tag cross-app note, rejected opt-in, and stage-email overlap", () => {
  const parsed = parseWorkflowRuleInput({
    name: "Onsite candidate email",
    jobId,
    definition: {
      trigger: "stage.entered",
      conditions: { stage: stageId, source: "Referral" },
      actions: [
        { type: "tag", tag: "onsite-ready" },
        { type: "email", templateId, recipient: "candidate", allowRejected: true },
      ],
    },
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const summary = summarizeWorkflowRule(parsed.value, catalog);
  assert.match(summary.triggerText, /Onsite/);
  assert.match(summary.scopeText, /Senior Engineer/);
  assert.equal(summary.actionSteps.length, 2);
  assert.match(summary.actionSteps[0], /^1\. Add tag "onsite-ready"/);
  assert.match(summary.actionSteps[1], /^2\. Send email template "Onsite Prep" to the candidate \(includes rejected candidates\)/);
  assert.ok(summary.warnings.some((w) => w.includes("across all of that candidate's applications")));
  assert.ok(summary.warnings.some((w) => w.includes("Stage-email overlap") && w.includes("Auto Onsite Welcome")));
  assert.ok(summary.warnings.some((w) => w.includes("opted in to email rejected candidates")));
});
