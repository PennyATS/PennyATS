import assert from "node:assert/strict";
import { test } from "node:test";
import { isOwnershipActive, validateAgencySubmissionInput } from "./agency-submissions";

const JOB_ID = "11111111-1111-4111-8111-111111111111";

test("agency submission validation normalizes email and requires name, email, and valid job UUID", () => {
  const ok = validateAgencySubmissionInput({
    jobId: JOB_ID,
    fullName: "  Jordan River  ",
    email: "  Jordan.River@Example.COM  ",
    phone: " +1 555-0100 ",
    linkedinUrl: "https://linkedin.com/in/jordan-river",
    location: "Seattle, WA",
  });
  assert.deepEqual(ok, {
    ok: true,
    value: {
      jobId: JOB_ID,
      fullName: "Jordan River",
      normalizedEmail: "jordan.river@example.com",
      phone: "+1 555-0100",
      linkedinUrl: "https://linkedin.com/in/jordan-river",
      location: "Seattle, WA",
    },
  });

  assert.equal(validateAgencySubmissionInput({ jobId: "not-a-uuid", fullName: "A", email: "a@b.com" }).ok, false);
  assert.equal(validateAgencySubmissionInput({ jobId: JOB_ID, fullName: "   ", email: "a@b.com" }).ok, false);
  assert.equal(validateAgencySubmissionInput({ jobId: JOB_ID, fullName: "A", email: "not-an-email" }).ok, false);
  assert.equal(
    validateAgencySubmissionInput({
      jobId: JOB_ID,
      fullName: "A",
      email: "a@b.com",
      linkedinUrl: "javascript:alert(1)",
    }).ok,
    false,
  );
});

test("ownership window is active strictly before expiry and expired at or after exact expiry", () => {
  const expiresAt = new Date("2026-06-01T12:00:00.000Z");
  assert.equal(isOwnershipActive(expiresAt, new Date("2026-06-01T11:59:59.999Z")), true);
  assert.equal(isOwnershipActive(expiresAt, new Date("2026-06-01T12:00:00.000Z")), false);
  assert.equal(isOwnershipActive(expiresAt, new Date("2026-06-01T12:00:00.001Z")), false);
});
