import { and, asc, inArray } from "drizzle-orm";
import { applications, candidates, jobs, stages } from "@pennyats/db";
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
 * returning sets for dry-run counts without exposing any unrelated workspace records.
 */
export async function loadExistingWorkspaceMatches(
  rows: readonly ImportRow[],
): Promise<{ existingEmails: Set<string>; existingApplications: Set<string> }> {
  const uniqueEmails = [...new Set(rows.map((row) => row.email.toLowerCase()).filter(Boolean))];
  const uniqueJobIds = [...new Set(rows.map((row) => row.jobId))];
  if (!uniqueEmails.length) {
    return { existingEmails: new Set(), existingApplications: new Set() };
  }

  return asSystem(async () => {
    const matchedCandidates = await db()
      .select({ id: candidates.id, email: candidates.email })
      .from(candidates)
      .where(inArray(candidates.email, uniqueEmails));

    const existingEmails = new Set<string>();
    const emailByCandidateId = new Map<string, string>();
    for (const row of matchedCandidates) {
      if (row.email) {
        const lower = row.email.toLowerCase();
        existingEmails.add(lower);
        emailByCandidateId.set(row.id, lower);
      }
    }

    const existingApplications = new Set<string>();
    const candidateIds = [...emailByCandidateId.keys()];
    if (candidateIds.length && uniqueJobIds.length) {
      const matchedApps = await db()
        .select({ candidateId: applications.candidateId, jobId: applications.jobId })
        .from(applications)
        .where(and(inArray(applications.candidateId, candidateIds), inArray(applications.jobId, uniqueJobIds)));
      for (const app of matchedApps) {
        const email = emailByCandidateId.get(app.candidateId);
        if (email) existingApplications.add(`${email}\0${app.jobId}`);
      }
    }

    return { existingEmails, existingApplications };
  });
}
