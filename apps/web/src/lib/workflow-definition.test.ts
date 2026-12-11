import test from "node:test";
import assert from "node:assert/strict";
import { liveTriggers, matchesWorkflow, retryDelay, workflowDefinition } from "./workflow-definition";

test("integrity findings cannot trigger an automatic rejection or stage move", () => {
  const config = { trigger: "stage.entered", conditions: {}, actions: [{ type: "tag", tag: "onsite" }] };
  assert.ok(workflowDefinition.safeParse(config).success);
  assert.equal(workflowDefinition.safeParse({ ...config, trigger: "integrity.finding" }).success, false);
  for (const trigger of liveTriggers) {
    for (const type of ["reject", "move_stage"]) {
      assert.equal(workflowDefinition.safeParse({ ...config, trigger, actions: [{ type }] }).success, false);
    }
  }
});
test("conditions use the event stage, normalized text and all supplied facts", () => {
  const rule = workflowDefinition.parse({ trigger: "stage.left", conditions: { source: "Referral", tag: "Remote" },
    actions: [{ type: "tag", tag: "alumni" }] });
  const e = { trigger: "stage.left" as const, job: "job", stage: null, source: "referral", department: null, tags: ["remote"] };
  assert.ok(matchesWorkflow(rule, e));
  assert.equal(matchesWorkflow(rule, { ...e, source: null }), false);
  assert.equal(matchesWorkflow(rule, { ...e, trigger: "stage.entered" }), false);
  assert.deepEqual([1,2,3,4,5].map(n => retryDelay(n, 0.5)), [30,120,600,3600,null]);
});
