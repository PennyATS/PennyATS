/**
 * Application-received confirmation (#312). Pure rules, so the trigger, the per-job override, and
 * the send throttle can be unit tested without a database or an SMTP server.
 */

export type JobOverride = "on" | "off";

export type ApplicationReceivedSettings = {
  /** Workspace default. On out of the box; a recruiter can turn it off. */
  enabled: boolean;
  /** The editable template that gets sent. Null until the default template is created. */
  templateId: string | null;
  /** Per-job exceptions to the workspace default. Absent = follow the default. */
  jobs: Record<string, JobOverride>;
};

export const DEFAULT_APPLICATION_RECEIVED: ApplicationReceivedSettings = { enabled: true, templateId: null, jobs: {} };

export const APPLICATION_RECEIVED_KEY = "application_received";

/** At most one confirmation per candidate address in this window, so the form can't be used to mail-bomb someone. */
export const CONFIRMATION_WINDOW_MS = 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readApplicationReceived(value: unknown): ApplicationReceivedSettings {
  if (!value || typeof value !== "object") return { ...DEFAULT_APPLICATION_RECEIVED, jobs: {} };
  const v = value as Record<string, unknown>;
  const jobs: Record<string, JobOverride> = {};
  if (v.jobs && typeof v.jobs === "object") {
    for (const [id, o] of Object.entries(v.jobs as Record<string, unknown>)) {
      if (UUID.test(id) && (o === "on" || o === "off")) jobs[id] = o;
    }
  }
  return {
    enabled: v.enabled !== false,
    templateId: typeof v.templateId === "string" && UUID.test(v.templateId) ? v.templateId : null,
    jobs,
  };
}

/** A per-job choice wins over the workspace default. */
export function confirmationEnabledForJob(settings: ApplicationReceivedSettings, jobId: string): boolean {
  const override = settings.jobs[jobId];
  return override ? override === "on" : settings.enabled;
}

/** One record per application, however often the form is submitted or the action retried. */
export function receivedTriggerKey(applicationId: string): string {
  return `received:${applicationId}`;
}

/** True when a confirmation to this candidate already went out (or was attempted) inside the window. */
export function throttled(recentSentAt: Date[], now: Date = new Date()): boolean {
  return recentSentAt.some((at) => now.getTime() - at.getTime() < CONFIRMATION_WINDOW_MS);
}

export const DEFAULT_TEMPLATE_NAME = "Application received";
export const DEFAULT_TEMPLATE_SUBJECT = "We received your application for {{job_title}}";
/** The privacy line is only included when a privacy notice link is set, so the email never ends in a dangling label. */
export function defaultTemplateBody(hasPrivacyUrl: boolean): string {
  return [
    "Hi {{first_name}},",
    "",
    "Thanks for applying for {{job_title}} at {{company_name}}. This confirms we received your application.",
    "",
    "What happens next: someone on the hiring team will review it. If it looks like a fit we will be in touch to set up a conversation. If we go another way, we will tell you rather than leave you waiting.",
    ...(hasPrivacyUrl ? ["", "How we handle your data: {{privacy_notice_url}}"] : []),
    "",
    "{{company_name}}",
  ].join("\n");
}

export function parseJobOverride(value: FormDataEntryValue | null): JobOverride | null {
  return value === "on" || value === "off" ? value : null;
}
