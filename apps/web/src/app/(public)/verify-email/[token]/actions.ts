"use server";

import type { FormState } from "@/components/form";
import { confirmEmailVerification } from "@/lib/email-verification";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";

// Public and unauthenticated, so guessing is slowed per address. A token has 256 bits anyway.
const confirmLimiter = createRateLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });

const REPLIES = {
  ok: "Thanks. Your email address is confirmed. You can close this page.",
  invalid: "This link has already been used or is not valid. If you already confirmed, there is nothing else to do.",
  expired: "This link has expired. The team can send you a new one if needed.",
  changed: "This link was for an email address that is no longer on your application, so it was not used.",
} as const;

export async function confirmEmailAction(_state: FormState, form: FormData): Promise<FormState> {
  if (!confirmLimiter(await clientIp())) return { error: "Too many attempts. Please try again later." };
  try {
    const result = await confirmEmailVerification(form.get("token"));
    return result.ok ? { message: REPLIES.ok } : { error: REPLIES[result.reason] };
  } catch {
    return { error: "We couldn't confirm your email right now. Please try again." };
  }
}
