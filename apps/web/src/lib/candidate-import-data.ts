import { and, asc, inArray } from "drizzle-orm";
import { applications, candidates, jobs, stages, users } from "@pennyats/db";
import type { SessionUser } from "./auth";
import type { ImportJob, ImportPreset, ImportPreviewCounts, ImportRow, ImportStage, RowError } from "./candidate-import";
import { db } from "./db";
import { asSystem } from "./db-context";
import { visibleJobIds } from "./hiring";

export type DryRunWorkspacePreview =
  | {
      counts: ImportPreviewCounts;
      existingDuplicateRows: number[];
    }
  | { error: string };

export type ImportResult =
  | {
      created: number;
      createdCandidates: number;
      mergedCandidates: number;
      createdEvents: number;
      createdNotes: number;
      createdScorecards: number;
      skipped: number;
      batchTag: string;
      preset: ImportPreset;
      errors: RowError[];
    }
  | { error: string };

export function sanitizeAuditFileName(rawName: string): string {
  const base = rawName.replace(/^.*[/\\]/, "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "import.csv").slice(0, 160);
}

/** Load only jobs and stages visible to the acting user so confidential jobs are never exposed. */
export async function loadVisibleImportTargets(
  user: SessionUser,
): Promise<{ jobs: ImportJob[]; stages: ImportStage[] }> {
  const visible = await visibleJobIds(user);
  if (visible !== null && visible.length === 0) {
    return { jobs: [], stages: [] };
  }
  const [jobList, stageList] = await Promise.all([
    db()
      .select({ id: jobs.id, title: jobs.title })
      .from(jobs)
      .where(visible ? inArray(jobs.id, visible) : undefined)
      .orderBy(asc(jobs.title)),
    db()
      .select({ id: stages.id, jobId: stages.jobId, name: stages.name, position: stages.position })
      .from(stages)
      .where(visible ? inArray(stages.jobId, visible) : undefined),
  ]);
  return { jobs: jobList, stages: stageList };
}

/**
 * Check which candidate emails and (email, visibleJobId) applications in `rows` already exist,
 * returning sets for dry-run counts without exposing confidential or otherwise invisible records.
 *
 * `visibleIds` must be the acting user's visible jobs (`null` = all jobs). Emails that only
 * exist on jobs outside that set are omitted so the preview cannot enumerate them.
 */
export async function loadExistingWorkspaceMatches(
  rows: readonly ImportRow[],
  visibleIds: string[] | null,
): Promise<{ existingEmails: Set<string>; existingApplications: Set<string> }> {
  const uniqueEmails = [...new Set(rows.map((row) => row.email.toLowerCase()).filter(Boolean))];
  const uniqueJobIds = [...new Set(rows.map((row) => row.jobId))];
  if (!uniqueEmails.length) {
    return { existingEmails: new Set(), existingApplications: new Set() };
  }
  if (visibleIds !== null && visibleIds.length === 0) {
    return { existingEmails: new Set(), existingApplications: new Set() };
  }

  return asSystem(async () => {
    const matchedCandidates = await db()
      .select({ id: candidates.id, email: candidates.email })
      .from(candidates)
      .where(inArray(candidates.email, uniqueEmails));

    const emailByCandidateId = new Map<string, string>();
    for (const row of matchedCandidates) {
      if (row.email) emailByCandidateId.set(row.id, row.email.toLowerCase());
    }

    const candidateIds = [...emailByCandidateId.keys()];
    const existingEmails = new Set<string>();
    const existingApplications = new Set<string>();
    if (!candidateIds.length) {
      return { existingEmails, existingApplications };
    }

    // Only treat an email as "existing" when the viewer can see at least one of that
    // candidate's applications (same rule as canSeeCandidate).
    const visibilityJobFilter =
      visibleIds === null ? undefined : inArray(applications.jobId, visibleIds);
    const visibleApps = await db()
      .select({ candidateId: applications.candidateId, jobId: applications.jobId })
      .from(applications)
      .where(and(inArray(applications.candidateId, candidateIds), visibilityJobFilter));

    for (const app of visibleApps) {
      const email = emailByCandidateId.get(app.candidateId);
      if (!email) continue;
      existingEmails.add(email);
      if (uniqueJobIds.includes(app.jobId)) {
        existingApplications.add(`${email}\0${app.jobId}`);
      }
    }

    return { existingEmails, existingApplications };
  });
}

/** Lowercased emails of existing workspace users (for attributing imported scorecards without provisioning). */
export async function loadKnownUserEmails(emails: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(emails.map((email) => email.toLowerCase()).filter(Boolean))];
  if (!unique.length) return new Set();
  const rows = await db().select({ email: users.email }).from(users).where(inArray(users.email, unique));
  return new Set(rows.map((row) => row.email.toLowerCase()));
}

/**
 * Emails that already exist in the workspace but only on jobs the viewer cannot see.
 * Importing them would merge into a confidential (or otherwise invisible) candidate and
 * expose that record; callers must skip these rows without naming the reason in UI copy
 * that would confirm the address exists.
 */
export async function emailsHiddenFromViewer(
  emails: readonly string[],
  visibleIds: string[] | null,
): Promise<Set<string>> {
  const uniqueEmails = [...new Set(emails.map((email) => email.toLowerCase()).filter(Boolean))];
  if (!uniqueEmails.length || visibleIds === null) return new Set();
  if (visibleIds.length === 0) {
    // Viewer sees no jobs: any existing email is hidden.
    return asSystem(async () => {
      const rows = await db()
        .select({ email: candidates.email })
        .from(candidates)
        .where(inArray(candidates.email, uniqueEmails));
      return new Set(
        rows
          .map((row) => row.email?.toLowerCase())
          .filter((email): email is string => Boolean(email)),
      );
    });
  }

  return asSystem(async () => {
    const matched = await db()
      .select({ id: candidates.id, email: candidates.email })
      .from(candidates)
      .where(inArray(candidates.email, uniqueEmails));
    if (!matched.length) return new Set<string>();

    const emailById = new Map(
      matched.filter((row) => row.email).map((row) => [row.id, row.email!.toLowerCase()] as const),
    );
    const visibleOn = await db()
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(inArray(applications.candidateId, [...emailById.keys()]), inArray(applications.jobId, visibleIds)));
    const visibleCandidateIds = new Set(visibleOn.map((row) => row.candidateId));

    const hidden = new Set<string>();
    for (const [id, email] of emailById) {
      if (!visibleCandidateIds.has(id)) hidden.add(email);
    }
    return hidden;
  });
}
