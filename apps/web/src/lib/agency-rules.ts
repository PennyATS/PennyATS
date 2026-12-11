import { createHash, randomBytes } from "node:crypto";

export const DEFAULT_AGENCY_OWNERSHIP_DAYS = 90;
export const MIN_AGENCY_OWNERSHIP_DAYS = 1;
export const MAX_AGENCY_OWNERSHIP_DAYS = 3650;

export const FEE_BASES = ["percentage", "flat"] as const;
export type FeeBasis = (typeof FEE_BASES)[number];

export type AgencyFeeInput = {
  feeBasis?: string | null;
  feeRate?: number | string | null;
  feeCurrency?: string | null;
  feeEffectiveDate?: string | null;
  feeTerms?: string | null;
};

export type ValidatedAgencyFee = {
  feeBasis: FeeBasis | null;
  feeRate: string | null;
  feeCurrency: string | null;
  feeEffectiveDate: string | null;
  feeTerms: string | null;
};

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const AGENCY_KEY_PATTERN = /^pata_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function validateAgencyFee(
  input: AgencyFeeInput,
): { ok: true; value: ValidatedAgencyFee } | { ok: false; error: string } {
  const rawBasis = typeof input.feeBasis === "string" ? input.feeBasis.trim().toLowerCase() : "";
  const rawRate = input.feeRate === undefined || input.feeRate === null || input.feeRate === "" ? null : Number(input.feeRate);
  const rawCurrency = typeof input.feeCurrency === "string" ? input.feeCurrency.trim().toUpperCase() : "";
  const rawDate = typeof input.feeEffectiveDate === "string" ? input.feeEffectiveDate.trim() : "";
  const rawTerms = typeof input.feeTerms === "string" ? input.feeTerms.trim() : "";

  if (rawTerms.length > 2000) {
    return { ok: false, error: "Fee terms must be 2,000 characters or fewer." };
  }
  if (rawDate && !isValidIsoDate(rawDate)) {
    return { ok: false, error: "Effective date must be a valid YYYY-MM-DD date." };
  }

  if (!rawBasis) {
    if (rawRate !== null || rawCurrency) {
      return { ok: false, error: "Choose a fee basis (percentage or flat) when setting a fee rate or currency." };
    }
    return {
      ok: true,
      value: {
        feeBasis: null,
        feeRate: null,
        feeCurrency: null,
        feeEffectiveDate: rawDate || null,
        feeTerms: rawTerms || null,
      },
    };
  }

  if (rawBasis !== "percentage" && rawBasis !== "flat") {
    return { ok: false, error: "Fee basis must be 'percentage' or 'flat'." };
  }
  if (rawRate === null || !Number.isFinite(rawRate)) {
    return { ok: false, error: "Fee rate/amount is required when a fee basis is set." };
  }

  const rounded = Math.round(rawRate * 100) / 100;
  if (Math.abs(rounded - rawRate) > 1e-6) {
    return { ok: false, error: "Fee rate/amount supports at most 2 decimal places." };
  }

  if (rawBasis === "percentage") {
    if (rounded <= 0 || rounded > 100) {
      return { ok: false, error: "Percentage fee rate must be greater than 0 and at most 100." };
    }
    if (rawCurrency) {
      return { ok: false, error: "Currency must be empty for percentage fee agreements." };
    }
    return {
      ok: true,
      value: {
        feeBasis: "percentage",
        feeRate: rounded.toFixed(2),
        feeCurrency: null,
        feeEffectiveDate: rawDate || null,
        feeTerms: rawTerms || null,
      },
    };
  }

  // flat fee
  if (rounded <= 0 || rounded > 10_000_000) {
    return { ok: false, error: "Flat fee amount must be greater than 0 and at most 10,000,000." };
  }
  if (!ISO_CURRENCY_RE.test(rawCurrency)) {
    return { ok: false, error: "A 3-letter ISO currency code (for example USD) is required for flat fees." };
  }
  return {
    ok: true,
    value: {
      feeBasis: "flat",
      feeRate: rounded.toFixed(2),
      feeCurrency: rawCurrency,
      feeEffectiveDate: rawDate || null,
      feeTerms: rawTerms || null,
    },
  };
}

export function validateOwnershipDays(
  raw: unknown,
): { ok: true; days: number } | { ok: false; error: string } {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : typeof raw === "number" ? raw : NaN;
  if (!Number.isInteger(n) || n < MIN_AGENCY_OWNERSHIP_DAYS || n > MAX_AGENCY_OWNERSHIP_DAYS) {
    return {
      ok: false,
      error: `Ownership duration must be a whole number of days between ${MIN_AGENCY_OWNERSHIP_DAYS} and ${MAX_AGENCY_OWNERSHIP_DAYS}.`,
    };
  }
  return { ok: true, days: n };
}

export function parseAgencyPortalSettings(raw: unknown): { ownershipDays: number } {
  if (raw && typeof raw === "object" && "ownershipDays" in raw) {
    const res = validateOwnershipDays((raw as { ownershipDays: unknown }).ownershipDays);
    if (res.ok) return { ownershipDays: res.days };
  }
  return { ownershipDays: DEFAULT_AGENCY_OWNERSHIP_DAYS };
}

export function generateAgencyApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(4).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const key = `pata_${prefix}_${secret}`;
  return { key, prefix, hash: hashAgencyApiKey(key) };
}

export function hashAgencyApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function parseAgencyApiKey(key: string): { prefix: string } | null {
  const match = AGENCY_KEY_PATTERN.exec(key);
  return match ? { prefix: match[1] } : null;
}

export function agencyKeyLabel(prefix: string): string {
  return `pata_${prefix}_…`;
}

export function agencyKeyUsable(
  key: { revokedAt: Date | null; expiresAt: Date | null },
  now: Date = new Date(),
): "ok" | "revoked" | "expired" {
  if (key.revokedAt) return "revoked";
  if (key.expiresAt && key.expiresAt <= now) return "expired";
  return "ok";
}
