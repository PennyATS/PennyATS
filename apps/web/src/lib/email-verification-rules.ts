/**
 * Pure helpers for email ownership links (#215): tokens, the message, and the status of an
 * address. No database, no SMTP, so unit tests and the integrity folder can use them. Sending
 * lives in `email-verification.ts`.
 */
import { createHash } from "node:crypto";
import { BRAND } from "./brand";
import { getOrigins, publicPath } from "./origins";

/** How long a link works. Long enough for someone who checks email weekly. */
export const VERIFICATION_TTL_DAYS = 7;
/** No second link to the same address while a fresh one is still waiting. */
export const RESEND_COOLDOWN_MINUTES = 10;
/**
 * Workspace setting. `enabled` switches the whole feature: while it is off no link is sent, by
 * hand or automatically, and the status is not shown. `sendOnApply` adds an automatic link after
 * each new application. Both are off by default.
 */
export const EMAIL_VERIFICATION_SETTINGS_KEY = "integrity_email_verification";

export type EmailVerificationSettings = { enabled: boolean; sendOnApply: boolean };

export function readEmailVerificationSettings(value: unknown): EmailVerificationSettings {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const enabled = v.enabled === true;
  return { enabled, sendOnApply: enabled && v.sendOnApply === true };
}

export function hashVerificationToken(token: string): string {
  return createHash("sha256").update(`email-verification:v1:${token}`).digest("hex");
}

/** A link token is 43 URL-safe characters; anything else is rejected before touching the database. */
export function isVerificationToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function verificationLink(token: string, appUrl?: string): string | null {
  // A candidate opens this link, so it uses the public origin (#333). An explicit origin is used as given.
  const origins = getOrigins();
  const base = appUrl ?? origins.public;
  if (!base) return null;
  try {
    return new URL(publicPath(`/verify-email/${token}`, appUrl === undefined && origins.split), base).toString();
  } catch {
    return null;
  }
}

/** The message a candidate receives. Plain and neutral: it asks for a click, it does not accuse. */
export function verificationMessage(input: { company: string; link: string }): { subject: string; text: string } {
  return {
    subject: `Please confirm your email address for ${input.company}`,
    text: [
      "Hello,",
      "",
      `Thanks for your interest in ${input.company}. Please confirm that this email address is yours by opening the link below and pressing Confirm:`,
      "",
      input.link,
      "",
      `The link works once and expires in ${VERIFICATION_TTL_DAYS} days. If you did not apply, you can ignore this message.`,
      "",
      `Sent with ${BRAND.name}.`,
    ].join("\n"),
  };
}

export type EmailVerificationStatus =
  | { status: "verified"; at: Date }
  | { status: "pending"; sentAt: Date; expiresAt: Date }
  | { status: "unverified" };

/**
 * Pure: the status of the candidate's current address from their link rows. A confirmation of an
 * address they no longer have does not count. "unverified" is neutral: most people are never sent
 * a link.
 */
export function emailVerificationStatus(
  rows: readonly { email: string; createdAt: Date; expiresAt: Date; verifiedAt: Date | null }[],
  currentEmail: string | null,
  now: Date = new Date(),
): EmailVerificationStatus {
  const email = currentEmail?.trim().toLowerCase();
  if (!email) return { status: "unverified" };
  const mine = rows.filter((r) => r.email === email);
  const verified = mine.filter((r) => r.verifiedAt).sort((a, b) => b.verifiedAt!.getTime() - a.verifiedAt!.getTime())[0];
  if (verified) return { status: "verified", at: verified.verifiedAt! };
  const pending = mine
    .filter((r) => r.expiresAt.getTime() > now.getTime())
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (pending) return { status: "pending", sentAt: pending.createdAt, expiresAt: pending.expiresAt };
  return { status: "unverified" };
}
