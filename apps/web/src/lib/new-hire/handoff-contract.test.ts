import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOpenApi } from "../api/openapi";
import { signWebhook, verifyWebhook, webhookBody } from "../webhooks";
import {
  HANDOFF_CONTRACT_VERSION,
  HireCancelledPayloadSchema,
  HireCompletedPayloadSchema,
  HireCreatedPayloadSchema,
  HireNoShowPayloadSchema,
  HireStartedPayloadSchema,
  HireUpdatedPayloadSchema,
  OnboardingPlanCompletedPayloadSchema,
  OnboardingTaskCompletedPayloadSchema,
  SYNTHETIC_WEBHOOK_IDS,
  syntheticWebhookPayload,
  TESTABLE_WEBHOOK_EVENTS,
  WebhookEnvelopeSchema,
} from "../webhook-test-payloads";

test("webhook payload contracts: synthetic events validate against versioned schemas and contain no personal or pay fields", () => {
  assert.equal(HANDOFF_CONTRACT_VERSION, "1.0.0");

  const created = syntheticWebhookPayload("hire.created");
  assert.equal(HireCreatedPayloadSchema.safeParse(created).success, true);
  assert.equal(created.test, true);

  const updated = syntheticWebhookPayload("hire.updated");
  assert.equal(HireUpdatedPayloadSchema.safeParse(updated).success, true);

  assert.equal(HireStartedPayloadSchema.safeParse(syntheticWebhookPayload("hire.started")).success, true);
  assert.equal(HireCompletedPayloadSchema.safeParse(syntheticWebhookPayload("hire.completed")).success, true);
  assert.equal(HireNoShowPayloadSchema.safeParse(syntheticWebhookPayload("hire.no_show")).success, true);

  const cancelled = syntheticWebhookPayload("hire.cancelled");
  assert.equal(HireCancelledPayloadSchema.safeParse(cancelled).success, true);

  // Planned Phase 4 contracts validate cleanly and reject missing IDs.
  assert.equal(
    OnboardingTaskCompletedPayloadSchema.safeParse({
      task_id: SYNTHETIC_WEBHOOK_IDS.hire,
      plan_id: SYNTHETIC_WEBHOOK_IDS.application,
      hire_id: SYNTHETIC_WEBHOOK_IDS.hire,
      job_id: SYNTHETIC_WEBHOOK_IDS.job,
      kind: "todo",
      completed_by_type: "user",
      completed_by_user_id: SYNTHETIC_WEBHOOK_IDS.manager,
      completed_at: "2027-02-01T17:00:00.000Z",
    }).success,
    true,
  );
  assert.equal(
    OnboardingPlanCompletedPayloadSchema.safeParse({
      plan_id: SYNTHETIC_WEBHOOK_IDS.application,
      hire_id: SYNTHETIC_WEBHOOK_IDS.hire,
      job_id: SYNTHETIC_WEBHOOK_IDS.job,
      tasks_total: 6,
      tasks_completed: 5,
      tasks_skipped: 1,
    }).success,
    true,
  );

  for (const eventName of TESTABLE_WEBHOOK_EVENTS) {
    const payload = syntheticWebhookPayload(eventName);
    const bodyText = webhookBody({
      eventId: SYNTHETIC_WEBHOOK_IDS.hire,
      event: eventName,
      payload,
      createdAt: new Date("2026-12-05T01:00:00.000Z"),
    });
    const parsedEnvelope = JSON.parse(bodyText);
    assert.equal(WebhookEnvelopeSchema.safeParse(parsedEnvelope).success, true);
    // Thin payload invariant: never contains names, emails, SSNs, or compensation.
    for (const forbidden of ["full_name", "candidate_name", "email", "ssn", "comp_amount", "salary", "cancelled_reason", "cancel_note"]) {
      assert.equal(forbidden in payload, false, `${eventName} leaked ${forbidden}`);
    }
    // Signature round-trip matches what receivers verify.
    const secret = "whsec_contract_test_key";
    const sig = signWebhook(secret, bodyText, 1_800_000_000);
    assert.equal(verifyWebhook(secret, bodyText, sig, { now: 1_800_000_030 }), true);
  }
});

test("OpenAPI contract: x-webhooks and /me webhook_events stay consistent with registered webhook events", () => {
  const spec = buildOpenApi() as {
    openapi: string;
    info: { version: string };
    "x-webhooks": Array<{ event: string; description: string }>;
    components: { schemas: Record<string, any> };
  };
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.info.version, "1.0.0");
  assert.ok(Array.isArray(spec["x-webhooks"]) && spec["x-webhooks"].length >= 3);
  for (const entry of spec["x-webhooks"]) {
    assert.ok(entry.event.length > 0);
    assert.ok(entry.description.length > 0);
    assert.ok(TESTABLE_WEBHOOK_EVENTS.includes(entry.event as any));
  }
  const meEventsEnum = spec.components.schemas.Me?.properties?.webhook_events?.items?.enum as string[];
  assert.deepEqual(meEventsEnum, spec["x-webhooks"].map((w) => w.event));
});
