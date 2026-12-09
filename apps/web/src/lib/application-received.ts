/**
 * Application-received confirmation (#312). Called by the public apply action only, after the
 * application is saved. CSV imports, manual adds, the API, and migrations never call it, so they
 * send nothing. It never throws into the apply flow: a missing SMTP server or a send failure is
 * recorded in `emails` (and shows on the candidate timeline) and the application still succeeds.
 */
import { and, eq, gt, like } from "drizzle-orm";
import { after } from "next/server";
import { applications, emails, emailTemplates, settings } from "@pennyats/db";
import {
  APPLICATION_RECEIVED_KEY, CONFIRMATION_WINDOW_MS, DEFAULT_TEMPLATE_NAME, DEFAULT_TEMPLATE_SUBJECT,
  confirmationEnabledForJob, defaultTemplateBody, readApplicationReceived, receivedTriggerKey,
  type ApplicationReceivedSettings,
} from "./application-received-rules";
import { prepareTemplateEmail } from "./candidate-email";
import { db } from "./db";
import { asSystem } from "./db-context";
import { htmlToText, textToHtml } from "./email-templates";
import { getPrivacySettings, saveAuditedSetting } from "./privacy";

export async function getApplicationReceivedSettings(): Promise<ApplicationReceivedSettings> {
  const [row] = await db().select().from(settings).where(eq(settings.key, APPLICATION_RECEIVED_KEY));
  return readApplicationReceived(row?.value);
}

export async function saveApplicationReceivedSettings(
  value: ApplicationReceivedSettings,
  actorId: string,
): Promise<void> {
  await saveAuditedSetting(APPLICATION_RECEIVED_KEY, value, actorId);
}

/**
 * The template that is sent. Created on first use with the default wording, then edited like any
 * other template under Templates. If an admin deletes it, a fresh default is created.
 */
export async function ensureApplicationReceivedTemplate(
  current: ApplicationReceivedSettings,
): Promise<ApplicationReceivedSettings & { templateId: string }> {
  if (current.templateId) {
    const [existing] = await db().select({ id: emailTemplates.id }).from(emailTemplates)
      .where(eq(emailTemplates.id, current.templateId));
    if (existing) return { ...current, templateId: existing.id };
  }
  const body = defaultTemplateBody(Boolean((await getPrivacySettings()).noticeUrl));
  const bodyHtml = textToHtml(body);
  const [created] = await db().insert(emailTemplates).values({
    name: DEFAULT_TEMPLATE_NAME, subject: DEFAULT_TEMPLATE_SUBJECT, body: htmlToText(bodyHtml), bodyHtml,
  }).returning({ id: emailTemplates.id });
  const next = { ...current, templateId: created.id };
  await db().insert(settings).values({ key: APPLICATION_RECEIVED_KEY, value: next })
    .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date() } });
  return next as ApplicationReceivedSettings & { templateId: string };
}

/**
 * Send (or record as skipped) the confirmation for a brand-new application. Safe to call twice:
 * the trigger key makes the second call a no-op. Returns a short reason for tests and logs.
 */
export async function sendApplicationReceivedEmail(
  applicationId: string,
): Promise<"sent_queued" | "skipped" | "disabled" | "duplicate" | "throttled" | "error"> {
  try {
    return await asSystem(async () => {
      const [app] = await db().select({ jobId: applications.jobId, candidateId: applications.candidateId })
        .from(applications).where(eq(applications.id, applicationId));
      if (!app) return "error";
      const config = await getApplicationReceivedSettings();
      if (!confirmationEnabledForJob(config, app.jobId)) return "disabled";

      // One confirmation per candidate per hour, so applying to many jobs (or someone else's address
      // being typed into the form repeatedly) can't turn this into a mail cannon.
      const since = new Date(Date.now() - CONFIRMATION_WINDOW_MS);
      const [recent] = await db().select({ id: emails.id }).from(emails)
        .where(and(eq(emails.candidateId, app.candidateId), like(emails.triggerKey, "received:%"),
          gt(emails.sentAt, since))).limit(1);
      if (recent) return "throttled";

      const { templateId } = await ensureApplicationReceivedTemplate(config);
      const attempt = await prepareTemplateEmail({
        applicationId, templateId, actorId: null, triggerKey: receivedTriggerKey(applicationId),
      });
      if (attempt.status === "sending") {
        after(() => asSystem(() => attempt.deliver()));
        return "sent_queued";
      }
      return attempt.status === "skipped" ? "skipped" : attempt.status === "duplicate" ? "duplicate" : "error";
    });
  } catch {
    // Never block an application on a confirmation.
    return "error";
  }
}

/** For the settings page: has this candidate been sent (or skipped) a confirmation? Used by tests. */
export async function confirmationFor(applicationId: string) {
  const [row] = await db().select().from(emails).where(eq(emails.triggerKey, receivedTriggerKey(applicationId)));
  return row ?? null;
}

