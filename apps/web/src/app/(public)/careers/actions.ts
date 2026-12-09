"use server";

import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { auditLog, candidateEeoResponses, jobs } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { db } from "@/lib/db";
import { addApplication } from "@/lib/hiring";
import { deliverDueWebhooks } from "@/lib/webhooks";
import { getPrivacySettings } from "@/lib/privacy";
import { createRateLimiter } from "@/lib/rate-limit";
import { DEMO_LIMITS, isDemoMode } from "@/lib/demo";
import { clientIp } from "@/lib/request";
import { parseCandidate } from "@/lib/validation";
import { careersSource } from "@/lib/careers-source";
import { sendStageEntryEmail } from "@/lib/candidate-email";
import { sendApplicationReceivedEmail } from "@/lib/application-received";
import { recordCareersFunnelEvent } from "@/lib/careers-funnel";
import { recordResumeFingerprint, recordSubmissionEvent, scheduleIntegrityCheck } from "@/lib/integrity";
import { maybeSendVerificationOnApply } from "@/lib/email-verification";
import { parseEeo } from "@/lib/eeo";
import { sealSensitiveField } from "@/lib/field-encryption";
import { storeResumeUpload, type StoredResume } from "@/lib/resume-upload";

const applyLimiter = createRateLimiter({ limit: isDemoMode() ? DEMO_LIMITS.applyPerHour : 5, windowMs: 60 * 60 * 1000 });

const THANKS = "Thanks for applying. We'll be in touch.";

export async function applyAction(jobId: string, _: FormState, form: FormData): Promise<FormState> {
  try {
    // Honeypot: real people never see or fill the "website" field. Bots get a fake success.
    if (form.get("website")) return { message: THANKS };

    const ip = await clientIp();
    if (!applyLimiter(ip)) {
      return { error: "Too many applications from your network. Try again later." };
    }

    const [job] = await db()
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.status, "open"), eq(jobs.confidential, false)));
    if (!job) return { error: "This role is no longer accepting applications." };

    const parsed = parseCandidate(form, { requireEmail: true });
    if (!parsed.ok) return { error: parsed.error };

    const privacy = await getPrivacySettings();
    const consented = form.get("consent") === "on";
    if (privacy.requireConsent && !consented) {
      return { error: "Please confirm you've read the privacy notice." };
    }

    let resume: StoredResume | undefined;
    const file = form.get("resume");
    if (file instanceof File && file.size > 0) {
      const stored = await storeResumeUpload(file.name, file.size, new Uint8Array(await file.arrayBuffer()));
      if (!stored.ok) return { error: stored.error };
      resume = stored.resume;
    }

    const eeo = process.env.EEO_COLLECTION_ENABLED === "true" ? parseEeo(form) : null;
    const result = await db().transaction(async (tx) => {
      const added = await addApplication(tx, {
        jobId: job.id,
        candidate: { ...parsed.value, source: careersSource(typeof form.get("source") === "string" ? (form.get("source") as string) : null) },
        resume,
        consentedAt: privacy.requireConsent && consented ? new Date() : undefined,
        actorId: null,
      });
      if (resume && (resume.scanStatus === "quarantined" || resume.scanStatus === "failed")) {
        await tx.insert(auditLog).values({
          action: resume.scanStatus === "quarantined" ? "resume_scan_quarantined" : "resume_scan_failed",
          actorId: null,
          actorType: "system",
          data: { candidateId: added.candidateId, status: resume.scanStatus },
        });
      }
      if (added.created && eeo) {
        const sealed = {
          gender: eeo.gender ? sealSensitiveField(eeo.gender, { candidateId: added.candidateId, field: "eeo.gender" }) : null,
          raceEthnicity: eeo.raceEthnicity
            ? sealSensitiveField(eeo.raceEthnicity, { candidateId: added.candidateId, field: "eeo.raceEthnicity" }) : null,
        };
        await tx.insert(candidateEeoResponses).values({ candidateId: added.candidateId, ...sealed })
          .onConflictDoUpdate({ target: candidateEeoResponses.candidateId, set: { ...sealed, submittedAt: new Date() } });
      }
      return added;
    });
    // Integrity observations (#215) run after the application is saved. Every submission is logged
    // for volume checks (a reapplication is never a finding on its own) and the file is fingerprinted.
    // None of this throws or changes the application; a failed check is recorded, not shown as clean.
    await recordSubmissionEvent({ candidateId: result.candidateId, jobId: job.id, ip });
    if (resume) await recordResumeFingerprint(result.candidateId, resume);
    await scheduleIntegrityCheck(result.candidateId, "apply", { applicationId: result.applicationId });
    if (result.created && result.applicationId) await sendStageEntryEmail(result.applicationId, null, null);
    // Receipt for the applicant (#312): once per application, never for imports or manual adds.
    if (result.created && result.applicationId) await sendApplicationReceivedEmail(result.applicationId);
    // Only when the workspace turned it on (off by default) and only for a new candidate record:
    // an email ownership link, a neutral status that never becomes a finding.
    if (result.created) after(() => maybeSendVerificationOnApply(result.candidateId));
    void deliverDueWebhooks();
    // Count every real submit (including a repeat apply for the same email) for the careers funnel.
    void recordCareersFunnelEvent(job.id, "submit");
    // Same reply whether or not they had already applied, so the form can't be used
    // to check whether someone is a candidate.
    return { message: THANKS };
  } catch {
    // Never leave the public form pending forever when storage, encryption, or RLS fails.
    return { error: "We couldn't submit your application. Please try again." };
  }
}
