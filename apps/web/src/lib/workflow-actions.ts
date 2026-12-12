import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { applications, candidates, emails, emailTemplates, interviewInterviewers, interviews, jobs, jobTeam, notifications, roles, settings, stages, users, webhooks } from "@pennyats/db";
import { BRAND } from "./brand";
import { mergeTags, normalizeTag } from "./candidate-review";
import { isDemoMode } from "./demo";
import { emailDocument, mergeValues, renderEmailHtml, renderEmailTemplate, templateHtml } from "./email-templates";
import { notify } from "./notifications";
import { normalizePreferences } from "./personal-settings";
import { can, jobPermissionsFrom } from "./permissions";
import { effectivePermissions } from "./role-rules";
import { sendSmtp, smtpConfigured, type OutboundMessage } from "./smtp";
import { isEmail } from "./validation";
import { openWebhookSecret, signWebhook } from "./webhooks";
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

/**
 * Shared additive interviewer assignment reusable by workflow automation (#349), bulk actions,
 * and the command palette (#249). Never adds anyone to `job_team` or widens access, preserves
 * existing interviewers, checks scheduling conflicts, and commits membership + notification atomically.
 */
export async function assignInterviewerInTx(
  ctx: Pick<ActionContext, "tx" | "jobId" | "applicationId" | "interviewId">,
  input: { userId: string; interviewTemplateId?: string; actorId?: string | null },
): Promise<"succeeded" | "skipped"> {
  if (!ctx.applicationId) return "skipped";

  const [job] = await ctx.tx
    .select({ id: jobs.id, confidential: jobs.confidential, createdBy: jobs.createdBy })
    .from(jobs)
    .where(eq(jobs.id, ctx.jobId));
  if (!job) return "skipped";

  const [staff] = await ctx.tx
    .select({ id: users.id, role: roles.key, roleRow: roles })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(users.id, input.userId), eq(users.active, true)));
  if (!staff) return "skipped";

  const team = await ctx.tx
    .select({ jobId: jobTeam.jobId, teamRole: jobTeam.teamRole })
    .from(jobTeam)
    .where(and(eq(jobTeam.userId, staff.id), eq(jobTeam.jobId, job.id)));
  const staffActor = { ...staff, permissions: effectivePermissions(staff.roleRow, null), jobPermissions: jobPermissionsFrom(team) };
  const hasJobAccess =
    team.length > 0 ||
    job.createdBy === staff.id ||
    (can(staffActor, "jobs.view_all") && (!job.confidential || can(staffActor, "jobs.view_confidential")));
  if (!hasJobAccess) return "skipped";

  // Resolve target interview: explicit event interview -> template selector -> single open interview
  let targetId: string | null = null;
  if (ctx.interviewId) {
    targetId = ctx.interviewId;
  } else if (input.interviewTemplateId) {
    const matches = await ctx.tx
      .select({ id: interviews.id })
      .from(interviews)
      .where(
        and(
          eq(interviews.applicationId, ctx.applicationId),
          eq(interviews.templateId, input.interviewTemplateId),
          isNull(interviews.cancelledAt),
          isNull(interviews.completedAt),
        ),
      )
      .limit(2);
    if (matches.length !== 1) return "skipped";
    targetId = matches[0].id;
  } else {
    const matches = await ctx.tx
      .select({ id: interviews.id })
      .from(interviews)
      .where(
        and(
          eq(interviews.applicationId, ctx.applicationId),
          isNull(interviews.cancelledAt),
          isNull(interviews.completedAt),
        ),
      )
      .limit(2);
    if (matches.length !== 1) return "skipped";
    targetId = matches[0].id;
  }

  // Serialize interviewer schedule checks against concurrent scheduling
  await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${staff.id})::bigint)`);

  const [target] = await ctx.tx
    .select({
      id: interviews.id,
      applicationId: interviews.applicationId,
      scheduledAt: interviews.scheduledAt,
      durationMinutes: interviews.durationMinutes,
      cancelledAt: interviews.cancelledAt,
      completedAt: interviews.completedAt,
    })
    .from(interviews)
    .where(and(eq(interviews.id, targetId), eq(interviews.applicationId, ctx.applicationId)))
    .for("update");
  if (!target || target.cancelledAt || target.completedAt) return "skipped";

  // Check for schedule overlap if the target interview is already scheduled
  if (target.scheduledAt) {
    const startMs = target.scheduledAt.getTime();
    const endMs = startMs + target.durationMinutes * 60_000;
    const existing = await ctx.tx
      .select({ scheduledAt: interviews.scheduledAt, durationMinutes: interviews.durationMinutes })
      .from(interviewInterviewers)
      .innerJoin(interviews, eq(interviews.id, interviewInterviewers.interviewId))
      .where(
        and(
          eq(interviewInterviewers.userId, staff.id),
          ne(interviews.id, target.id),
          isNotNull(interviews.scheduledAt),
          isNull(interviews.cancelledAt),
          isNull(interviews.completedAt),
        ),
      );
    for (const other of existing) {
      if (!other.scheduledAt) continue;
      const oStart = other.scheduledAt.getTime();
      const oEnd = oStart + other.durationMinutes * 60_000;
      if (startMs < oEnd && oStart < endMs) return "skipped";
    }
  }

  const [inserted] = await ctx.tx
    .insert(interviewInterviewers)
    .values({ interviewId: target.id, userId: staff.id })
    .onConflictDoNothing()
    .returning({ userId: interviewInterviewers.userId });

  if (inserted) {
    await notify(ctx.tx, input.actorId ?? null, [
      { userId: staff.id, kind: "interview_assigned", applicationId: ctx.applicationId, interviewId: target.id },
    ]);
  }
  return "succeeded";
}

/** Workflow action handler for `assign_interviewer` (#349). */
export async function handleAssignInterviewerAction(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "assign_interviewer" }>,
): Promise<ActionResult> {
  return assignInterviewerInTx(ctx, {
    userId: action.userId,
    interviewTemplateId: action.interviewTemplateId,
    actorId: null,
  });
}

/**
 * Shared in-app notification sender reusable by workflow automation (#350), bulk actions,
 * and the command palette (#249). Checks active status, job visibility, personal notification
 * preferences, and deduplicates per action key inside the same transaction.
 */
export async function sendWorkflowNotificationInTx(
  ctx: Pick<ActionContext, "tx" | "key" | "jobId" | "applicationId" | "interviewId">,
  input: { recipient: "hiring_manager" | "recruiter"; actorId?: string | null },
): Promise<"succeeded" | "skipped"> {
  const [job] = await ctx.tx
    .select({
      id: jobs.id,
      confidential: jobs.confidential,
      createdBy: jobs.createdBy,
      hiringManagerId: jobs.hiringManagerId,
      recruiterId: jobs.recruiterId,
    })
    .from(jobs)
    .where(eq(jobs.id, ctx.jobId));
  if (!job) return "skipped";

  const targetUserId = input.recipient === "hiring_manager" ? job.hiringManagerId : job.recruiterId;
  if (!targetUserId) return "skipped";

  const [staff] = await ctx.tx
    .select({
      id: users.id,
      role: roles.key,
      roleRow: roles,
      preferences: users.notificationPreferences,
    })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(users.id, targetUserId), eq(users.active, true)));
  if (!staff) return "skipped";

  const team = await ctx.tx
    .select({ jobId: jobTeam.jobId, teamRole: jobTeam.teamRole })
    .from(jobTeam)
    .where(and(eq(jobTeam.userId, staff.id), eq(jobTeam.jobId, job.id)));
  const staffActor = { ...staff, permissions: effectivePermissions(staff.roleRow, null), jobPermissions: jobPermissionsFrom(team) };
  const hasJobAccess =
    team.length > 0 ||
    job.createdBy === staff.id ||
    (can(staffActor, "jobs.view_all") && (!job.confidential || can(staffActor, "jobs.view_confidential")));
  if (!hasJobAccess) return "skipped";

  const prefs = normalizePreferences(staff.preferences);
  if (!prefs.workflow) return "skipped";

  // Idempotency: at most one notification per (userId, workflow step key)
  const existing = await ctx.tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, staff.id),
        eq(notifications.kind, "workflow"),
        sql`${notifications.data}->>'workflow_step_id' = ${ctx.key}`,
      ),
    )
    .limit(1);
  if (existing.length > 0) return "succeeded";

  const data: Record<string, string> = { workflow_step_id: ctx.key };
  if (!ctx.applicationId) data.jobId = ctx.jobId;

  await ctx.tx.insert(notifications).values({
    userId: staff.id,
    actorId: input.actorId ?? null,
    kind: "workflow",
    applicationId: ctx.applicationId ?? null,
    interviewId: ctx.interviewId ?? null,
    data,
  });
  return "succeeded";
}

/** Workflow action handler for `notification` (#350). */
export async function handleNotificationAction(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "notification" }>,
): Promise<ActionResult> {
  return sendWorkflowNotificationInTx(ctx, { recipient: action.recipient, actorId: null });
}

export type WebhookActionDeps = {
  fetchImpl?: typeof fetch;
  demoMode?: () => boolean;
};

/**
 * Shared outgoing webhook action reusable by workflow automation (#351), bulk actions,
 * and the command palette (#249). Sends an allowlisted IDs-only payload signed with
 * `PennyATS-Signature`, a stable `PennyATS-Delivery` / `Idempotency-Key` equal to `ctx.key`,
 * `redirect: "manual"`, and a 10s timeout. Single retry owner: the workflow worker.
 */
export async function sendWorkflowWebhookAction(
  ctx: Pick<ActionContext, "tx" | "key" | "jobId" | "applicationId" | "candidateId" | "interviewId">,
  action: Extract<WorkflowAction, { type: "webhook" }>,
  deps: WebhookActionDeps = {},
): Promise<ActionResult> {
  const inDemo = deps.demoMode ?? isDemoMode;
  if (inDemo()) return "skipped";

  const [hook] = await ctx.tx
    .select({
      id: webhooks.id,
      url: webhooks.url,
      secretEncrypted: webhooks.secretEncrypted,
      active: webhooks.active,
    })
    .from(webhooks)
    .where(eq(webhooks.id, action.webhookId));
  if (!hook || !hook.active) return "skipped";

  const payload = {
    id: ctx.key,
    type: "workflow.action",
    data: {
      job_id: ctx.jobId,
      application_id: ctx.applicationId,
      candidate_id: ctx.candidateId,
      interview_id: ctx.interviewId,
    },
  };
  const body = JSON.stringify(payload);
  const signature = signWebhook(openWebhookSecret(hook.secretEncrypted), body);
  const doFetch = deps.fetchImpl ?? fetch;

  try {
    const res = await doFetch(hook.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PennyATS-Signature": signature,
        "PennyATS-Event": "workflow.action",
        "PennyATS-Delivery": ctx.key,
        "Idempotency-Key": ctx.key,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 200 && res.status < 300) return "succeeded";
    if (res.status === 408 || res.status === 429 || res.status >= 500) return "retry";
    return "failed";
  } catch {
    return "retry";
  }
}

/** Workflow action handler for `webhook` (#351). */
export async function handleWebhookAction(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "webhook" }>,
): Promise<ActionResult> {
  return sendWorkflowWebhookAction(ctx, action);
}
