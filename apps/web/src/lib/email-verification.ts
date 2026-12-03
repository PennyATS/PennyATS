/**
 * Email ownership links (#215). A candidate can be sent a single-use link that confirms they
 * control the address on their record. The result is a neutral status shown next to integrity
 * observations: an unconfirmed address is never a finding, and nothing here changes an
 * application, stage, or rejection.
 *
 * This lives outside `lib/integrity/` on purpose: integrity modules must never send email
 * (guard.test.ts), so sending is its own flow that only writes `candidate_email_verifications`,
 * `emails`, and `audit_log`.
 *
 * Not a "use server" file: exports here would otherwise be callable as public endpoints.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { auditLog, candidateEmailVerifications, candidates, emails, settings } from "@pennyats/db";
import { getCompanyName } from "./candidate-email";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { asSystem } from "./db-context";
import { canSeeCandidate } from "./hiring";
import { saveAuditedSetting } from "./privacy";
import { can, type Actor } from "./permissions";
import { sendSmtp, smtpConfigured } from "./smtp";
import { isEmail } from "./validation";
import {
  EMAIL_VERIFICATION_SETTINGS_KEY,
  RESEND_COOLDOWN_MINUTES,
  VERIFICATION_TTL_DAYS,
  emailVerificationStatus,
  hashVerificationToken,
  isVerificationToken,
  readEmailVerificationSettings,
  verificationLink,
  verificationMessage,
  type EmailVerificationSettings,
} from "./email-verification-rules";

export * from "./email-verification-rules";

export async function getEmailVerificationSettings(): Promise<EmailVerificationSettings> {
  const [row] = await db().select().from(settings).where(eq(settings.key, EMAIL_VERIFICATION_SETTINGS_KEY));
  return readEmailVerificationSettings(row?.value);
}

export type SendVerificationResult =
  | { ok: true; status: "sent" }
  | { ok: false; reason: "disabled" | "smtp_off" | "no_email" | "no_app_url" | "already_verified" | "recently_sent" | "not_found" | "send_failed" };

export const SEND_VERIFICATION_MESSAGES: Record<Exclude<SendVerificationResult, { ok: true }>["reason"], string> = {
  disabled: "Email confirmation is turned off in Settings > Integrity.",
  smtp_off: "Email is not set up, so no link can be sent.",
  no_email: "This candidate has no email address.",
  no_app_url: "APP_URL is not set, so a link cannot be built.",
  already_verified: "This email address is already confirmed.",
  recently_sent: `A link was sent in the last ${RESEND_COOLDOWN_MINUTES} minutes. Try again later.`,
  not_found: "Candidate not found.",
  send_failed: "The email could not be sent. Check the SMTP settings.",
};

/**
 * Send a confirmation link to the candidate's current address. The caller has already checked
 * that the person may do this (or it is the automatic send after an application). Never throws.
 * The email is recorded on the candidate's timeline with the link removed, so the record cannot
 * be used to confirm on the candidate's behalf.
 */
export async function sendEmailVerification(input: { candidateId: string; requestedBy: string | null; now?: Date }): Promise<SendVerificationResult> {
  try {
    if (!(await asSystem(() => getEmailVerificationSettings())).enabled) return { ok: false, reason: "disabled" };
    if (!smtpConfigured()) return { ok: false, reason: "smtp_off" };
    const now = input.now ?? new Date();
    return await asSystem(async () => {
      const [candidate] = await db().select({ email: candidates.email }).from(candidates).where(eq(candidates.id, input.candidateId));
      if (!candidate) return { ok: false, reason: "not_found" } as const;
      const email = candidate.email?.trim().toLowerCase() ?? "";
      if (!email || !isEmail(email)) return { ok: false, reason: "no_email" } as const;

      const rows = await db()
        .select()
        .from(candidateEmailVerifications)
        .where(eq(candidateEmailVerifications.candidateId, input.candidateId))
        .orderBy(desc(candidateEmailVerifications.createdAt))
        .limit(20);
      const status = emailVerificationStatus(rows, email, now);
      if (status.status === "verified") return { ok: false, reason: "already_verified" } as const;
      const cooldown = now.getTime() - RESEND_COOLDOWN_MINUTES * 60_000;
      if (rows.some((r) => r.email === email && !r.verifiedAt && r.createdAt.getTime() > cooldown)) {
        return { ok: false, reason: "recently_sent" } as const;
      }

      const token = randomBytes(32).toString("base64url");
      const link = verificationLink(token);
      if (!link) return { ok: false, reason: "no_app_url" } as const;
      const message = verificationMessage({ company: await getCompanyName(), link });

      const [record] = await db().transaction(async (tx) => {
        await tx.insert(candidateEmailVerifications).values({
          candidateId: input.candidateId,
          email,
          tokenHash: hashVerificationToken(token),
          requestedBy: input.requestedBy,
          createdAt: now,
          expiresAt: new Date(now.getTime() + VERIFICATION_TTL_DAYS * 24 * 60 * 60 * 1000),
        });
        await tx.insert(auditLog).values({
          action: "email_verification_sent",
          actorId: input.requestedBy,
          actorType: input.requestedBy ? "user" : "system",
          data: { candidateId: input.candidateId },
        });
        return tx
          .insert(emails)
          .values({
            candidateId: input.candidateId,
            subject: message.subject,
            body: message.text.replace(link, "[confirmation link removed from the record]"),
            status: "sending",
            sentBy: input.requestedBy,
          })
          .returning({ id: emails.id });
      });

      try {
        await sendSmtp({ to: email, subject: message.subject, text: message.text });
        await db().update(emails).set({ status: "sent", sentAt: new Date() }).where(eq(emails.id, record.id));
        return { ok: true, status: "sent" } as const;
      } catch {
        await db().update(emails).set({ status: "failed", error: "SMTP did not confirm delivery." }).where(eq(emails.id, record.id));
        return { ok: false, reason: "send_failed" } as const;
      }
    });
  } catch {
    return { ok: false, reason: "send_failed" };
  }
}

/** After a brand-new application, when the workspace turned that on. Never throws. */
export async function maybeSendVerificationOnApply(candidateId: string): Promise<void> {
  try {
    if (!smtpConfigured()) return;
    const config = await asSystem(() => getEmailVerificationSettings());
    if (!config.sendOnApply) return;
    await sendEmailVerification({ candidateId, requestedBy: null });
  } catch {
    // Best effort: the application has already been saved.
  }
}

export type ConfirmResult = { ok: true } | { ok: false; reason: "invalid" | "expired" | "changed" };

/**
 * The public confirmation step. Single use: the row is updated only while unconfirmed and
 * unexpired, in one statement, so two clicks cannot both succeed. A link for an address the
 * candidate no longer has does nothing.
 */
export async function confirmEmailVerification(token: unknown, now: Date = new Date()): Promise<ConfirmResult> {
  if (!isVerificationToken(token)) return { ok: false, reason: "invalid" };
  const hash = hashVerificationToken(token);
  return asSystem(async () => {
    const [row] = await db()
      .select({
        id: candidateEmailVerifications.id,
        candidateId: candidateEmailVerifications.candidateId,
        email: candidateEmailVerifications.email,
        expiresAt: candidateEmailVerifications.expiresAt,
        verifiedAt: candidateEmailVerifications.verifiedAt,
        current: candidates.email,
      })
      .from(candidateEmailVerifications)
      .innerJoin(candidates, eq(candidates.id, candidateEmailVerifications.candidateId))
      .where(eq(candidateEmailVerifications.tokenHash, hash));
    if (!row || row.verifiedAt) return { ok: false, reason: "invalid" } as const;
    if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" } as const;
    if ((row.current ?? "").toLowerCase() !== row.email) return { ok: false, reason: "changed" } as const;

    return db().transaction(async (tx) => {
      const updated = await tx
        .update(candidateEmailVerifications)
        .set({ verifiedAt: now })
        .where(
          and(
            eq(candidateEmailVerifications.id, row.id),
            isNull(candidateEmailVerifications.verifiedAt),
            gt(candidateEmailVerifications.expiresAt, now),
          ),
        )
        .returning({ id: candidateEmailVerifications.id });
      if (!updated.length) return { ok: false, reason: "invalid" } as const;
      await tx.insert(auditLog).values({
        action: "email_verified",
        actorId: null,
        actorType: "system",
        data: { candidateId: row.candidateId },
      });
      return { ok: true } as const;
    });
  });
}

/**
 * A signed-in person asks for a link to be sent. Needs `integrity.review` and sight of the
 * candidate, the same as re-running a check.
 */
export async function requestEmailVerification(
  viewer: Actor & { id: string },
  candidateId: string,
): Promise<SendVerificationResult | { ok: false; reason: "forbidden" }> {
  if (!can(viewer, "integrity.review")) return { ok: false, reason: "forbidden" };
  if (!(await canSeeCandidate(viewer as SessionUser, candidateId))) return { ok: false, reason: "not_found" };
  return sendEmailVerification({ candidateId, requestedBy: viewer.id });
}

/** Turn the automatic link after a new application on or off. Needs `integrity.configure`; audited. */
export async function saveEmailVerificationSettings(
  user: Actor & { id: string },
  value: EmailVerificationSettings,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!can(user, "integrity.configure")) return { ok: false, error: "You do not have access to change integrity settings." };
  await saveAuditedSetting(EMAIL_VERIFICATION_SETTINGS_KEY, readEmailVerificationSettings(value), user.id);
  return { ok: true };
}
