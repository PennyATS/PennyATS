import { and, eq } from "drizzle-orm";
import { applications, candidates, emails, emailTemplates, jobs, jobTeam, roles, settings, stages, users } from "@pennyats/db";
import { BRAND } from "./brand";
import { mergeTags, normalizeTag } from "./candidate-review";
import { emailDocument, mergeValues, renderEmailHtml, renderEmailTemplate, templateHtml } from "./email-templates";
import { can, jobPermissionsFrom } from "./permissions";
import { effectivePermissions } from "./role-rules";
import { sendSmtp, smtpConfigured, type OutboundMessage } from "./smtp";
import { isEmail } from "./validation";
import type { WorkflowAction } from "./workflow-definition";
import type { WorkflowTx } from "./workflow-events";
import type { ActionContext, ActionResult } from "./workflow-worker";

/**
 * Shared transactional tag writer reusable by workflow automation (#347), bulk actions,
 * the command palette (#249), UI actions, and the public API.
 * Locks the candidate row FOR UPDATE so concurrent tag edits are never lost.
 */
export async function addCandidateTagsInTx(
  tx: WorkflowTx,
  candidateId: string,
  added: readonly string[],
): Promise<{ ok: true; tags: string[] } | { ok: false; reason: "missing_candidate" | "empty_tag" }> {
  const normalized = added.map(normalizeTag).filter((t): t is string => Boolean(t));
  if (normalized.length === 0) return { ok: false, reason: "empty_tag" };
  const [row] = await tx
    .select({ tags: candidates.tags })
    .from(candidates)
    .where(eq(candidates.id, candidateId))
    .for("update");
  if (!row) return { ok: false, reason: "missing_candidate" };
  const tags = mergeTags(row.tags, normalized);
  await tx.update(candidates).set({ tags }).where(eq(candidates.id, candidateId));
  return { ok: true, tags };
}

/** Workflow action handler for `tag` (#347). Commits atomically inside the worker's effect transaction. */
export async function handleTagAction(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "tag" }>,
): Promise<ActionResult> {
  if (!ctx.candidateId) return "skipped";
  const result = await addCandidateTagsInTx(ctx.tx, ctx.candidateId, [action.tag]);
  return result.ok ? "succeeded" : "skipped";
}

const TRANSIENT_SMTP_CODES = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ESOCKET", "EHOSTUNREACH"]);

/** Classify SMTP errors: 4xx and network/connection failures retry; 5xx and ambiguous outcomes fail without double-sending. */
export function classifySmtpError(err: unknown): "retry" | "failed" {
  if (!err || typeof err !== "object") return "failed";
  const e = err as { responseCode?: unknown; code?: unknown };
  if (typeof e.responseCode === "number") {
    if (e.responseCode >= 400 && e.responseCode < 500) return "retry";
    if (e.responseCode >= 500 && e.responseCode < 600) return "failed";
  }
  if (typeof e.code === "string" && TRANSIENT_SMTP_CODES.has(e.code)) return "retry";
  return "failed";
}

export type EmailActionDeps = {
  send?: (message: OutboundMessage) => Promise<string>;
  configured?: () => boolean;
};

/**
 * Shared template email sender reusable by workflow automation (#348), bulk actions,
 * and the command palette (#249). Supports candidate, hiring_manager, and recruiter recipients,
 * rechecks active status & job visibility for staff recipients, and honors rejected-candidate opt-in.
 */
export async function sendWorkflowTemplateEmail(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "email" }>,
  deps: EmailActionDeps = {},
): Promise<ActionResult> {
  if (!ctx.applicationId) return "skipped";
  const configured = deps.configured ?? smtpConfigured;
  const send = deps.send ?? sendSmtp;

  const [row] = await ctx.tx
    .select({
      candidateId: candidates.id,
      candidateName: candidates.fullName,
      candidateEmail: candidates.email,
      appStatus: applications.status,
      stageId: applications.stageId,
      jobId: jobs.id,
      jobTitle: jobs.title,
      confidential: jobs.confidential,
      hiringManagerId: jobs.hiringManagerId,
      recruiterId: jobs.recruiterId,
      createdBy: jobs.createdBy,
      stageName: stages.name,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(stages, eq(stages.id, applications.stageId))
    .where(and(eq(applications.id, ctx.applicationId), eq(applications.jobId, ctx.jobId)));
  if (!row) return "skipped";

  if (action.recipient === "candidate" && row.appStatus === "rejected" && !action.allowRejected) {
    return "skipped";
  }

  const [template] = await ctx.tx.select().from(emailTemplates).where(eq(emailTemplates.id, action.templateId));
  if (!template) return "skipped";

  let toEmail: string | null = null;
  if (action.recipient === "candidate") {
    toEmail = row.candidateEmail && isEmail(row.candidateEmail) ? row.candidateEmail : null;
  } else {
    const staffId = action.recipient === "hiring_manager" ? row.hiringManagerId : row.recruiterId;
    if (!staffId) return "skipped";
    const [staff] = await ctx.tx
      .select({ id: users.id, email: users.email, role: roles.key, roleRow: roles })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(and(eq(users.id, staffId), eq(users.active, true)));
    if (!staff || !isEmail(staff.email)) return "skipped";
    const team = await ctx.tx
      .select({ jobId: jobTeam.jobId, teamRole: jobTeam.teamRole })
      .from(jobTeam)
      .where(and(eq(jobTeam.userId, staff.id), eq(jobTeam.jobId, row.jobId)));
    const staffActor = { ...staff, permissions: effectivePermissions(staff.roleRow, null), jobPermissions: jobPermissionsFrom(team) };
    const canSee =
      team.length > 0 ||
      row.createdBy === staff.id ||
      (can(staffActor, "jobs.view_all") && (!row.confidential || can(staffActor, "jobs.view_confidential")));
    if (!canSee) return "skipped";
    toEmail = staff.email;
  }

  const [companyRow] = await ctx.tx.select().from(settings).where(eq(settings.key, "company"));
  const companyRaw = (companyRow?.value as { name?: unknown } | undefined)?.name;
  const companyName = typeof companyRaw === "string" && companyRaw.trim() ? companyRaw.trim() : BRAND.name;
  const [privacyRow] = await ctx.tx.select().from(settings).where(eq(settings.key, "privacy"));
  const noticeUrl = typeof (privacyRow?.value as { noticeUrl?: unknown } | undefined)?.noticeUrl === "string"
    ? ((privacyRow?.value as { noticeUrl?: string }).noticeUrl ?? null)
    : null;

  const values = mergeValues({
    candidateName: row.candidateName,
    jobTitle: row.jobTitle,
    companyName,
    stageName: row.stageName,
    privacyNoticeUrl: noticeUrl,
  });
  const subject = renderEmailTemplate(template.subject, values).replace(/\s+/g, " ").trim();
  const text = renderEmailTemplate(template.body, values);
  const html = renderEmailHtml(templateHtml(template), values);

  const triggerKey = `workflow:${ctx.key}`;
  const skipReason = !toEmail ? "Recipient has no valid email address." : !configured() ? "SMTP is not configured." : null;

  let emailRecordId: string | null = null;
  if (action.recipient === "candidate") {
    const [inserted] = await ctx.tx
      .insert(emails)
      .values({
        candidateId: row.candidateId,
        applicationId: ctx.applicationId,
        templateId: template.id,
        stageId: row.stageId ?? null,
        subject,
        body: text,
        bodyHtml: html,
        status: skipReason ? "skipped" : "sending",
        error: skipReason,
        triggerKey,
        sentBy: null,
      })
      .onConflictDoNothing({ target: emails.triggerKey })
      .returning({ id: emails.id });
    if (!inserted) {
      const [existing] = await ctx.tx.select({ status: emails.status }).from(emails).where(eq(emails.triggerKey, triggerKey));
      return existing?.status === "sent" ? "succeeded" : "skipped";
    }
    emailRecordId = inserted.id;
  }

  if (skipReason) return "skipped";

  try {
    await send({
      to: toEmail!,
      subject,
      text,
      html: emailDocument(html),
      messageId: `<workflow-${ctx.key}@pennyats.local>`,
    });
    if (emailRecordId) {
      await ctx.tx
        .update(emails)
        .set({ status: "sent", error: null, sentAt: new Date() })
        .where(eq(emails.id, emailRecordId));
    }
    return "succeeded";
  } catch (err) {
    const outcome = classifySmtpError(err);
    if (emailRecordId && outcome === "failed") {
      await ctx.tx
        .update(emails)
        .set({ status: "failed", error: "SMTP did not confirm delivery." })
        .where(eq(emails.id, emailRecordId));
    }
    return outcome;
  }
}

/** Workflow action handler for `email` (#348). */
export async function handleEmailAction(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "email" }>,
): Promise<ActionResult> {
  return sendWorkflowTemplateEmail(ctx, action);
}
