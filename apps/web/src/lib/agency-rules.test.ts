import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agencyKeyLabel,
  agencyKeyUsable,
  DEFAULT_AGENCY_OWNERSHIP_DAYS,
  generateAgencyApiKey,
  hashAgencyApiKey,
  parseAgencyApiKey,
  parseAgencyPortalSettings,
  validateAgencyFee,
  validateOwnershipDays,
} from "./agency-rules";
import { parseApiKey } from "./api/keys";

test("fee validation accepts empty, valid percentage, and valid flat agreements", () => {
  assert.deepEqual(validateAgencyFee({}), {
    ok: true,
    value: { feeBasis: null, feeRate: null, feeCurrency: null, feeEffectiveDate: null, feeTerms: null },
  });
  assert.deepEqual(
    validateAgencyFee({
      feeBasis: "percentage",
      feeRate: 20,
      feeEffectiveDate: "2026-01-15",
      feeTerms: "Net 30 after start date.",
    }),
    {
      ok: true,
      value: {
        feeBasis: "percentage",
        feeRate: "20.00",
        feeCurrency: null,
        feeEffectiveDate: "2026-01-15",
        feeTerms: "Net 30 after start date.",
      },
    },
  );
  assert.deepEqual(
    validateAgencyFee({
      feeBasis: "flat",
      feeRate: "15000.5",
      feeCurrency: "usd",
      feeEffectiveDate: "2026-02-01",
    }),
    {
      ok: true,
      value: {
        feeBasis: "flat",
        feeRate: "15000.50",
        feeCurrency: "USD",
        feeEffectiveDate: "2026-02-01",
        feeTerms: null,
      },
    },
  );
});

test("fee validation rejects invalid combinations, ranges, currencies, and dates", () => {
  assert.equal(validateAgencyFee({ feeRate: 20 }).ok, false);
  assert.equal(validateAgencyFee({ feeCurrency: "USD" }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "percentage", feeRate: 0 }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "percentage", feeRate: 100.01 }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "percentage", feeRate: 15, feeCurrency: "USD" }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "flat", feeRate: 10000 }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "flat", feeRate: 10000, feeCurrency: "US" }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "flat", feeRate: -50, feeCurrency: "USD" }).ok, false);
  assert.equal(validateAgencyFee({ feeBasis: "flat", feeRate: 12.345, feeCurrency: "USD" }).ok, false);
  assert.equal(validateAgencyFee({ feeEffectiveDate: "2026-02-30" }).ok, false);
  assert.equal(validateAgencyFee({ feeTerms: "x".repeat(2001) }).ok, false);
});

test("ownership duration defaults to 90 days and requires a positive integer", () => {
  assert.deepEqual(parseAgencyPortalSettings(null), { ownershipDays: DEFAULT_AGENCY_OWNERSHIP_DAYS });
  assert.deepEqual(parseAgencyPortalSettings({ ownershipDays: 120 }), { ownershipDays: 120 });
  assert.deepEqual(parseAgencyPortalSettings({ ownershipDays: -5 }), { ownershipDays: 90 });
  assert.equal(validateOwnershipDays(0).ok, false);
  assert.equal(validateOwnershipDays(-1).ok, false);
  assert.equal(validateOwnershipDays(30.5).ok, false);
  assert.equal(validateOwnershipDays(3651).ok, false);
  assert.deepEqual(validateOwnershipDays("45"), { ok: true, days: 45 });
});

test("agency API keys use pata_ prefix and are never parsed as employee pats_ keys", () => {
  const { key, prefix, hash } = generateAgencyApiKey();
  assert.match(key, /^pata_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
  assert.equal(parseAgencyApiKey(key)?.prefix, prefix);
  assert.equal(parseApiKey(key), null);
  assert.equal(hash, hashAgencyApiKey(key));
  assert.equal(agencyKeyLabel(prefix), `pata_${prefix}_…`);
  assert.equal(agencyKeyUsable({ revokedAt: null, expiresAt: null }), "ok");
  assert.equal(agencyKeyUsable({ revokedAt: new Date(), expiresAt: null }), "revoked");
  assert.equal(agencyKeyUsable({ revokedAt: null, expiresAt: new Date(Date.now() - 1000) }), "expired");
});
