"use server";

import { and, asc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { auditLog, applicationNotes, candidates, emails, emailTemplates, jobs, schedulingDeliveries, scorecards } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { aiErrorMessage, allowAiCall, getAiFor } from "@/lib/ai";
import { feedbackPrompt } from "@/lib/ai-rules";
import { requireApplicationAccess, requireCandidateAccess, requireJobAccess, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { prepareTemplateEmail, retryEmail, sendStageEntryEmail } from "@/lib/candidate-email";
import { addApplication, getApplicationFor, visibleJobIds } from "@/lib/hiring";
import { emailsHiddenFromViewer } from "@/lib/candidate-import-data";
import { parseHireDetails } from "@/lib/hire-rules";
import { recordResumeFingerprint, runIntegrityCheck, scheduleIntegrityCheck } from "@/lib/integrity";
import { addNote, addTags, HireOpenError, moveStage, removeTag, setApplicationStatus } from "@/lib/pipeline";
import { deliverDueWebhooks } from "@/lib/webhooks";
import { statusPermission } from "@/lib/permissions";
import { deleteCandidates } from "@/lib/privacy";
import { smtpConfigured } from "@/lib/smtp";
import { storage } from "@/lib/storage";
import { normalizeTag, parseTags, rejectionReasonText } from "@/lib/candidate-review";
import { getRejectionReasons } from "@/lib/org-lists-data";
import { field, isUuid, parseCandidate } from "@/lib/validation";
import { parseApprovedResume } from "@/lib/resume-parsing";
import { parseStatusMessage, type ResumeParseResult } from "@/lib/resume-parser";
import { storeResumeUpload, type StoredResume } from "@/lib/resume-upload";
import { withRequestScope } from "@/lib/db-context";

/** Recruiter adds someone by hand (sourced, referral, etc.). Email is optional here. */
export async function addCandidateAction(jobId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("candidates.create", jobId);
    if (!isUuid(jobId)) return { error: "Job not found." };
    const [job] = await db().select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId));
    if (!job) return { error: "Job not found." };
    const parsed = parseCandidate(form, { requireEmail: false });
    if (!parsed.ok) return { error: parsed.error };
    // An email on a job this user cannot see must not be merged into, or confirmed to exist (#379).
    if (parsed.value.email && (await emailsHiddenFromViewer([parsed.value.email], await visibleJobIds(user))).size > 0) {
      return { error: "This candidate could not be added. Ask an admin if you need help." };
    }

    let resume: StoredResume | undefined;
    let resumeParse: ResumeParseResult | undefined;
    const file = form.get("resume");
    if (file instanceof File && file.size > 0) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const stored = await storeResumeUpload(file.name, file.size, bytes);
      if (!stored.ok) return { error: stored.error };
      resume = stored.resume;
      resumeParse = await parseApprovedResume(file.name, bytes, stored.resume.scanStatus);
    }

    const result = await db().transaction(async (tx) => {
      const added = await addApplication(tx, {
        jobId,
        candidate: { ...parsed.value, source: field(form, "source", 100) ?? "Sourced" },
        resume: resume
          ? {
              ...resume,
              parseStatus: resumeParse?.status ?? null,
              parseError: resumeParse?.reason ?? null,
              parsedAt: resumeParse ? new Date() : null,
              text: resumeParse?.status === "parsed" ? resumeParse.text : null,
            }
          : undefined,
        actorId: user.id,
      });
      if (resume && (resume.scanStatus === "quarantined" || resume.scanStatus === "failed")) {
        await tx.insert(auditLog).values({
          action: resume.scanStatus === "quarantined" ? "resume_scan_quarantined" : "resume_scan_failed",
          actorId: user.id,
          data: { candidateId: added.candidateId, status: resume.scanStatus },
        });
      }
      return added;
    });
    if (!result.created) {
      return { error: "This candidate already has an application for this job." };
    }
    // Integrity observations (#215): after commit, never throws, never changes the application.
    if (resume) await recordResumeFingerprint(result.candidateId, resume);
    await scheduleIntegrityCheck(result.candidateId, "add", { applicationId: result.applicationId, actorId: user.id });
    if (result.applicationId) await sendStageEntryEmail(result.applicationId, null, user.id);
    void deliverDueWebhooks();
    redirect(`/candidates/${result.candidateId}`);
  });
}

function refresh(candidateId: string, jobId: string) {
  revalidatePath(`/candidates/${candidateId}`);
  revalidatePath(`/jobs/${jobId}`);
}

export async function moveStageAction(applicationId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireApplicationAccess("applications.move", applicationId);
    const moved = await moveStage(user, applicationId, field(form, "stageId", 64) ?? "");
    if (moved) refresh(moved.candidateId, moved.jobId);
  });
}

/** Explicit retry only after SMTP reports failure; never replay an uncertain sending claim. */
export async function retrySchedulingDeliveryAction(deliveryId: string): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("interviews.schedule");
    if (!isUuid(deliveryId)) return;
    const [delivery] = await db().select().from(schedulingDeliveries)
      .where(eq(schedulingDeliveries.id, deliveryId));
    if (!delivery || delivery.status !== "failed" ||
      delivery.lastError !== "SMTP did not confirm delivery. Check the mail server before retrying.") return;
    const app = await getApplicationFor(user, delivery.applicationId);
    if (!app) return;
    await db().update(schedulingDeliveries).set({ status: "queued", lastError: null, updatedAt: new Date() })
      .where(eq(schedulingDeliveries.id, deliveryId));
    refresh(app.candidateId, app.jobId);
  });
}

export async function sendCandidateEmailAction(candidateId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireCandidateAccess("email.send", candidateId);
    const applicationId = String(form.get("applicationId") ?? "");
    const templateId = String(form.get("templateId") ?? "");
    if (!isUuid(candidateId) || !isUuid(applicationId) || !isUuid(templateId)) return { error: "Choose a job and template." };
    const app = await getApplicationFor(user, applicationId);
    if (!app || app.candidateId !== candidateId) return { error: "Application not found." };
    if (!smtpConfigured()) return { error: "Configure SMTP before sending candidate email." };
    const attempt = await prepareTemplateEmail({ applicationId, templateId, actorId: user.id });
    revalidatePath(`/candidates/${candidateId}`);
    if (attempt.status === "skipped") return { error: attempt.error };
    if (attempt.status !== "sending") return { error: "Template not found." };
    return (await attempt.deliver()) === "sent"
      ? { message: "Email sent and recorded on the candidate timeline." }
      : { error: "SMTP did not confirm delivery. The failed attempt is on the timeline; you can resend it." };
  });
}

/** Resend an email that failed or was skipped (for example, before SMTP was set up). */
export async function resendEmailAction(emailId: string, candidateId: string): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireCandidateAccess("email.send", candidateId);
    if (!isUuid(emailId) || !isUuid(candidateId)) return;
    const [row] = await db().select({ applicationId: emails.applicationId, candidateId: emails.candidateId })
      .from(emails).where(eq(emails.id, emailId));
    if (!row || row.candidateId !== candidateId || !row.applicationId) return;
    if (!(await getApplicationFor(user, row.applicationId))) return;
    await retryEmail(emailId);
    revalidatePath(`/candidates/${candidateId}`);
  });
}

/** Hire, reject, withdraw, or reopen an application. */
export async function setStatusAction(
  applicationId: string,
  status: "hired" | "rejected" | "withdrawn" | "active",
  form: FormData,
): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireApplicationAccess(statusPermission(status), applicationId);
    // Rejections use the standard list, with an optional note; withdrawals keep a free-text note.
    const reason =
      status === "rejected"
        ? rejectionReasonText(field(form, "reason", 100), field(form, "note", 400), await getRejectionReasons())
        : status === "active"
          ? null
          : field(form, "reason", 500);
    try {
      const app = await setApplicationStatus(user, applicationId, status, reason);
      if (app) refresh(app.candidateId, app.jobId);
    } catch (err) {
      if (!(err instanceof HireOpenError)) throw err; // the page explains: cancel the hire first
    }
  });
}

/**
 * Mark an application hired from the "Hire details" step (#268). Details are optional: skipping
 * them, or sending something unreadable, still hires and leaves the hire pending with its missing
 * fields flagged. Hiring is never blocked by this step.
 */
export async function hireApplicationAction(applicationId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireApplicationAccess(statusPermission("hired"), applicationId);
    let hireDetails = null;
    if (!form.get("skipDetails")) {
      const raw: Record<string, unknown> = {};
      for (const key of ["startDate", "managerUserId", "hireType", "department", "location", "workArrangement"]) raw[key] = form.get(key)?.toString() ?? "";
      const parsed = parseHireDetails(raw);
      if (parsed.ok) hireDetails = parsed.value;
    }
    const app = await setApplicationStatus(user, applicationId, "hired", field(form, "reason", 500), { hireDetails });
    if (app) refresh(app.candidateId, app.jobId);
  });
}

/** Add tags ("#swe, #bayarea"). Recruiters and admins only. */
export async function addTagsAction(candidateId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    await requireCandidateAccess("candidates.edit", candidateId);
    if (!isUuid(candidateId)) return;
    const added = parseTags(field(form, "tags", 500) ?? "");
    if (added.length === 0) return;
    if (!(await addTags(candidateId, added))) return;
    revalidatePath(`/candidates/${candidateId}`);
    revalidatePath("/candidates");
  });
}

export async function removeTagAction(candidateId: string, tag: string): Promise<void> {
  return withRequestScope(async () => {
    await requireCandidateAccess("candidates.edit", candidateId);
    if (!isUuid(candidateId) || !normalizeTag(tag)) return;
    if (!(await removeTag(candidateId, tag))) return;
    revalidatePath(`/candidates/${candidateId}`);
    revalidatePath("/candidates");
  });
}

/** Upload or replace a resume from the profile. PDF, DOCX, and TXT files are parsed locally after scan approval. */
export async function uploadResumeAction(candidateId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireCandidateAccess("candidates.edit", candidateId);
    if (!isUuid(candidateId)) return { error: "Candidate not found." };
    const file = form.get("resume");
    if (!(file instanceof File) || file.size === 0) return { error: "Choose a file to upload." };
    const [row] = await db().select({ key: candidates.resumeKey }).from(candidates).where(eq(candidates.id, candidateId));
    if (!row) return { error: "Candidate not found." };

    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await storeResumeUpload(file.name, file.size, bytes);
    if (!stored.ok) return { error: stored.error };
    const parsed = await parseApprovedResume(file.name, bytes, stored.resume.scanStatus);
    await db().transaction(async (tx) => {
      await tx
        .update(candidates)
        .set({
          resumeKey: stored.resume.key,
          resumeName: stored.resume.name,
          resumeScanStatus: stored.resume.scanStatus,
          resumeScannedAt: stored.resume.scannedAt,
          resumeParseStatus: parsed.status,
          resumeParseError: parsed.reason,
          resumeParsedAt: new Date(),
          resumeText: parsed.status === "parsed" ? parsed.text : null,
        })
        .where(eq(candidates.id, candidateId));
      if (stored.resume.scanStatus === "quarantined" || stored.resume.scanStatus === "failed") {
        await tx.insert(auditLog).values({
          action: stored.resume.scanStatus === "quarantined" ? "resume_scan_quarantined" : "resume_scan_failed",
          actorId: user.id,
          data: { candidateId, status: stored.resume.scanStatus },
        });
      }
    });
    if (row.key) await storage.delete(row.key).catch(() => {});
    // A new file can match another record's file, so look again (#215). Never throws.
    await recordResumeFingerprint(candidateId, stored.resume);
    await runIntegrityCheck(candidateId, "manual", { actorId: user.id });
    revalidatePath(`/candidates/${candidateId}`);
    if (stored.resume.scanStatus === "quarantined" || stored.resume.scanStatus === "failed") {
      return { message: "Resume saved but held for security review." };
    }
    if (parsed.status === "parsed") {
      return { message: "Resume saved and text extracted." };
    }
    const detail = parseStatusMessage(parsed.status, parsed.reason);
    return { message: detail ? `Resume saved. ${detail}` : "Resume saved." };
  });
}

/** Save the recruiter's phone screen notes on one application. Saving again edits them. */
export async function savePhoneScreenAction(applicationId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireApplicationAccess("notes.phone_screen.write", applicationId);
    const app = isUuid(applicationId) ? await getApplicationFor(user, applicationId) : null;
    if (!app) return { error: "Application not found." };
    const body = field(form, "body", 20_000) ?? "";
    if (!body) {
      await db().delete(applicationNotes).where(and(eq(applicationNotes.applicationId, app.id), eq(applicationNotes.kind, "phone_screen")));
    } else {
      const now = new Date();
      await db()
        .insert(applicationNotes)
        .values({ applicationId: app.id, kind: "phone_screen", body, authorId: user.id })
        .onConflictDoUpdate({
          target: [applicationNotes.applicationId, applicationNotes.kind],
          set: { body, authorId: user.id, updatedAt: now },
        });
    }
    refresh(app.candidateId, app.jobId);
    return { message: body ? "Phone screen notes saved." : "Phone screen notes cleared." };
  });
}

/** Anyone who can see the candidate can add a note, interviewers included. */
export async function addNoteAction(candidateId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser();
    const body = field(form, "body", 10_000);
    if (!body || !isUuid(candidateId)) return;
    if (!(await addNote(user, candidateId, body))) return;
    revalidatePath(`/candidates/${candidateId}`);
  });
}

/** Permanently delete a candidate, e.g. for a deletion request. Admin only; needs the confirm box. */
export async function deleteCandidateAction(candidateId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("privacy.delete");
    if (form.get("confirm") !== "on") return { error: "Tick the box to confirm permanent deletion." };
    if (!isUuid(candidateId)) return { error: "Candidate not found." };
    const count = await deleteCandidates([candidateId], {
      actorId: admin.id,
      reason: field(form, "reason", 300),
      action: "candidate_deleted",
    });
    if (count === 0) return { error: "Candidate not found. They may already have been deleted." };
    revalidatePath("/candidates");
    redirect("/candidates?deleted=1");
  });
}

/** AI summary of the scorecards on one application. Recruiters and admins only; not saved. */
export async function summarizeFeedbackAction(applicationId: string): Promise<{ text: string } | { error: string }> {
  return withRequestScope(async () => {
    const user = await requireApplicationAccess("scorecards.view_all", applicationId);
    const ai = await getAiFor("feedbackSummaries");
    if (!ai) return { error: "AI feedback summaries are turned off." };
    const app = isUuid(applicationId) ? await getApplicationFor(user, applicationId) : null;
    if (!app) return { error: "Application not found." };

    const [cards, [job]] = await Promise.all([
      db()
        .select({
          stageName: scorecards.stageName,
          recommendation: scorecards.recommendation,
          ratings: scorecards.ratings,
          summary: scorecards.summary,
        })
        .from(scorecards)
        .where(eq(scorecards.applicationId, app.id))
        .orderBy(asc(scorecards.createdAt)),
      db().select({ title: jobs.title }).from(jobs).where(eq(jobs.id, app.jobId)),
    ]);
    if (cards.length < 2) return { error: "Summaries need at least two scorecards." };
    if (!allowAiCall(user.id)) return { error: "Too many AI requests. Try again in an hour." };

    try {
      // Interviewers are labeled by number and the candidate isn't named; see feedbackPrompt.
      const text = await ai.complete(feedbackPrompt(job?.title ?? "this role", cards));
      return { text: text.trim() };
    } catch (err) {
      return { error: aiErrorMessage(err) };
    }
  });
}
