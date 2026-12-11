import { createHash, randomUUID } from "node:crypto";
import { SCHEMA_VERSION, type ExportDocument } from "@pennyats/schema";
import type { ImportRow } from "./candidate-import";
import { mergeTags, normalizeTag } from "./candidate-review";

export type WorkspaceDocumentImportOptions = {
  batchTag?: string | null;
  actorEmail?: string | null;
  actorName?: string | null;
  /**
   * Lowercased emails of users that already exist in the workspace. Scorecard authors
   * outside this set (and not the actor) are saved as notes instead of provisioning accounts.
   */
  knownUserEmails?: ReadonlySet<string>;
};

/** Deterministic RFC 4122-shaped UUID so re-importing the same CSV never duplicates notes or scorecards. */
export function deterministicUuid(namespace: string, value: string): string {
  const hex = createHash("sha256").update(`${namespace}\0${value}`, "utf8").digest("hex");
  const variantNibble = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variantNibble}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function clampAfter(candidate: Date, floor: Date): Date {
  return candidate.getTime() < floor.getTime() ? floor : candidate;
}

function displayNameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ") || email;
}

/** Adapt validated CSV rows to the open workspace format before using its importer. */
export function csvRowsToWorkspaceDocument(
  rows: ImportRow[],
  now = new Date(),
  makeId: () => string = randomUUID,
  options?: WorkspaceDocumentImportOptions,
): ExportDocument {
  const timestamp = now.toISOString();
  const batchTag = options?.batchTag ? normalizeTag(options.batchTag) : null;
  const actorEmail = options?.actorEmail ? options.actorEmail.trim().toLowerCase() : null;
  const emitLifecycleEvents = Boolean(options);

  const knownUserEmails = options?.knownUserEmails;
  const peopleByEmail = new Map<string, ExportDocument["people"][number]>();
  const registerPerson = (email: string | null, preferredRole: "admin" | "interviewer" = "interviewer") => {
    if (!email) return null;
    const normalized = email.trim().toLowerCase();
    const isActor = Boolean(actorEmail && normalized === actorEmail);
    // Never invent accounts from CSV-controlled emails: only the actor and existing users.
    if (knownUserEmails && !isActor && !knownUserEmails.has(normalized)) return null;
    if (!peopleByEmail.has(normalized)) {
      peopleByEmail.set(normalized, {
        email: normalized,
        name: isActor && options?.actorName ? options.actorName : displayNameFromEmail(normalized),
        role: isActor ? "admin" : preferredRole,
      });
    }
    return normalized;
  };

  // Deduplicate candidates by lowercase email within the document while preserving earliest historical date.
  const candidateByEmail = new Map<
    string,
    {
      doc: ExportDocument["candidates"][number];
      earliestAt: Date | null;
    }
  >();

  for (const row of rows) {
    const emailKey = row.email.trim().toLowerCase();
    const rowTags = mergeTags(row.tags ?? [], batchTag ? [batchTag] : []);
    const existing = candidateByEmail.get(emailKey);
    if (!existing) {
      candidateByEmail.set(emailKey, {
        earliestAt: row.appliedAt,
        doc: {
          id: makeId(),
          full_name: row.fullName,
          email: emailKey,
          phone: row.phone,
          linkedin_url: row.linkedinUrl,
          location: row.location,
          source: row.source,
          tags: rowTags,
          resume_name: null,
          resume_text: null,
          consented_at: null,
          created_at: (row.appliedAt ?? now).toISOString(),
        },
      });
    } else {
      existing.doc.tags = mergeTags(existing.doc.tags, rowTags);
      if (!existing.doc.phone && row.phone) existing.doc.phone = row.phone;
      if (!existing.doc.linkedin_url && row.linkedinUrl) existing.doc.linkedin_url = row.linkedinUrl;
      if (!existing.doc.location && row.location) existing.doc.location = row.location;
      if (row.appliedAt && (!existing.earliestAt || row.appliedAt.getTime() < existing.earliestAt.getTime())) {
        existing.earliestAt = row.appliedAt;
        existing.doc.created_at = row.appliedAt.toISOString();
      }
    }
  }

  const candidates = [...candidateByEmail.values()].map((entry) => entry.doc);
  const notes: ExportDocument["notes"] = [];
  const seenNoteIds = new Set<string>();
  const scorecards: ExportDocument["scorecards"] = [];
  const seenScorecardIds = new Set<string>();

  const applications: ExportDocument["applications"] = rows.map((row) => {
    const emailKey = row.email.trim().toLowerCase();
    const candidate = candidateByEmail.get(emailKey)!.doc;
    const appId = makeId();
    const appliedDate = row.appliedAt ?? now;
    const appliedAt = appliedDate.toISOString();

    const hasHistoryFields =
      emitLifecycleEvents ||
      Boolean(row.stageChangedAt) ||
      Boolean(row.endedAt) ||
      Boolean(row.rejectionReason) ||
      Boolean(row.stageTransitions?.length) ||
      Boolean(row.scorecards?.length);

    const events: ExportDocument["applications"][number]["events"] = [];
    let latestStageMoveDate = row.stageChangedAt ? clampAfter(row.stageChangedAt, appliedDate) : appliedDate;

    if (hasHistoryFields) {
      events.push({ type: "applied", at: appliedAt, actor_email: null, data: {} });

      const transitions = [...(row.stageTransitions ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime());
      if (transitions.length > 0) {
        let prevStageId =
          row.firstStageId &&
          transitions[0].stageId !== row.firstStageId &&
          transitions[0].at.getTime() > appliedDate.getTime()
            ? row.firstStageId
            : transitions[0].stageId;
        let cursorDate = appliedDate;

        for (const step of transitions) {
          if (step.stageId === prevStageId) continue;
          cursorDate = clampAfter(step.at, cursorDate);
          events.push({
            type: "stage_changed",
            at: cursorDate.toISOString(),
            actor_email: registerPerson(actorEmail, "admin"),
            data: { from: prevStageId, to: step.stageId },
          });
          prevStageId = step.stageId;
          latestStageMoveDate = cursorDate;
        }

        if (row.stageId && row.stageId !== prevStageId) {
          cursorDate = clampAfter(row.stageChangedAt ?? cursorDate, cursorDate);
          events.push({
            type: "stage_changed",
            at: cursorDate.toISOString(),
            actor_email: registerPerson(actorEmail, "admin"),
            data: { from: prevStageId, to: row.stageId },
          });
          latestStageMoveDate = cursorDate;
        }
      } else if (row.firstStageId && row.stageId && row.firstStageId !== row.stageId) {
        const minMoveDate = new Date(appliedDate.getTime() + 1000);
        const moveDate = row.stageChangedAt ? clampAfter(row.stageChangedAt, minMoveDate) : minMoveDate;
        events.push({
          type: "stage_changed",
          at: moveDate.toISOString(),
          actor_email: registerPerson(actorEmail, "admin"),
          data: { from: row.firstStageId, to: row.stageId },
        });
        latestStageMoveDate = moveDate;
      }

      for (const sc of row.scorecards ?? []) {
        const scAuthor = registerPerson(sc.authorEmail, "interviewer");
        const scDate = clampAfter(sc.submittedAt ?? latestStageMoveDate, appliedDate);
        const scIso = scDate.toISOString();
        if (!scAuthor) {
          // Unknown reviewer: preserve feedback as a note under the importer, never create a user.
          if (actorEmail) {
            const noteAuthor = registerPerson(actorEmail, "admin")!;
            const ratingText = Object.entries(sc.ratings)
              .map(([attr, score]) => `${attr}=${score}`)
              .join("; ");
            const parts = [
              `Imported interview feedback (reviewer ${sc.authorEmail} is not a workspace user)`,
              `Stage: ${sc.stageName}`,
              `Recommendation: ${sc.recommendation}`,
              ratingText ? `Ratings: ${ratingText}` : "",
              sc.summary ?? "",
            ].filter(Boolean);
            const body = parts.join("\n");
            const noteId = deterministicUuid("csv-scorecard-note", `${emailKey}\0${row.jobId}\0${sc.authorEmail}\0${sc.stageName}\0${body}`);
            if (!seenNoteIds.has(noteId)) {
              seenNoteIds.add(noteId);
              notes.push({
                id: noteId,
                candidate_id: candidate.id,
                author_email: noteAuthor,
                body,
                created_at: scIso,
              });
            }
          }
          continue;
        }
        const scId = deterministicUuid("csv-scorecard", `${emailKey}\0${row.jobId}\0${scAuthor}\0${sc.stageName}`);
        if (seenScorecardIds.has(scId)) continue;
        seenScorecardIds.add(scId);
        scorecards.push({
          id: scId,
          application_id: appId,
          interview_id: null,
          author_email: scAuthor,
          stage_name: sc.stageName,
          recommendation: sc.recommendation,
          ratings: sc.ratings,
          summary: sc.summary,
          created_at: scIso,
          updated_at: scIso,
        });
        events.push({
          type: "scorecard_submitted",
          at: scIso,
          actor_email: scAuthor,
          data: { stage: sc.stageName },
        });
      }

      const terminalDate = clampAfter(row.endedAt ?? latestStageMoveDate, latestStageMoveDate);
      if (row.status === "rejected") {
        events.push({
          type: "rejected",
          at: terminalDate.toISOString(),
          actor_email: registerPerson(actorEmail, "admin"),
          data: row.rejectionReason ? { reason: row.rejectionReason } : {},
        });
      } else if (row.status === "withdrawn") {
        events.push({
          type: "withdrawn",
          at: terminalDate.toISOString(),
          actor_email: null,
          data: {},
        });
      } else if (row.status === "hired") {
        events.push({
          type: "hired",
          at: terminalDate.toISOString(),
          actor_email: registerPerson(actorEmail, "admin"),
          data: {},
        });
      }
    }

    if (actorEmail && row.notes?.length) {
      const noteAuthor = registerPerson(actorEmail, "admin")!;
      const noteDate = (row.endedAt ?? row.stageChangedAt ?? row.appliedAt ?? now).toISOString();
      for (const body of row.notes) {
        const trimmed = body.trim();
        if (!trimmed) continue;
        const noteId = deterministicUuid("csv-note", `${emailKey}\0${trimmed}`);
        if (seenNoteIds.has(noteId)) continue;
        seenNoteIds.add(noteId);
        notes.push({
          id: noteId,
          candidate_id: candidate.id,
          author_email: noteAuthor,
          body: trimmed,
          created_at: noteDate,
        });
      }
    }

    return {
      id: appId,
      candidate_id: candidate.id,
      job_id: row.jobId,
      stage_id: row.stageId,
      status: row.status,
      rejection_reason: row.status === "rejected" ? row.rejectionReason ?? null : null,
      applied_at: appliedAt,
      stage_changed_at: latestStageMoveDate.toISOString(),
      events,
      notes: [],
    };
  });

  return {
    format: "pennyats-export",
    schema_version: SCHEMA_VERSION,
    exported_at: timestamp,
    people: [...peopleByEmail.values()].sort((a, b) => a.email.localeCompare(b.email)),
    jobs: [],
    candidates,
    applications,
    interviews: [],
    scorecards,
    notes,
  };
}
