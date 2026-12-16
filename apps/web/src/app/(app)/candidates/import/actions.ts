"use server";

import { revalidatePath } from "next/cache";
import { importWorkspace } from "@pennyats/schema";
import { requireUser } from "@/lib/auth";
import {
  csvMaxBytes,
  detectImportPreset,
  IMPORT_PRESETS,
  importFields,
  parseImportCsv,
  planCandidateImport,
  resolveImportBatchTag,
  validateImportFileMeta,
  type ImportMapping,
  type ImportPreset,
  type ImportRow,
} from "@/lib/candidate-import";
import {
  emailsHiddenFromViewer,
  loadExistingWorkspaceMatches,
  loadKnownUserEmails,
  loadVisibleImportTargets,
  sanitizeAuditFileName,
  type DryRunWorkspacePreview,
  type ImportResult,
} from "@/lib/candidate-import-data";
import { csvRowsToWorkspaceDocument } from "@/lib/candidate-import-format";
import { db } from "@/lib/db";
import { asSystem, withRequestScope } from "@/lib/db-context";
import { isDemoMode } from "@/lib/demo";
import { visibleJobIds } from "@/lib/hiring";
import { scheduleIntegrityChecksForImport } from "@/lib/integrity";
import { logAudit } from "@/lib/privacy";

function readMappingFromForm(form: FormData): ImportMapping {
  return Object.fromEntries(
    importFields.map((field) => {
      const val = form.get(`map:${field}`);
      return [field, typeof val === "string" ? val : ""];
    }),
  ) as ImportMapping;
}

function readPresetFromForm(form: FormData, headers: readonly string[]): ImportPreset {
  const raw = form.get("preset");
  if (typeof raw === "string" && (IMPORT_PRESETS as readonly string[]).includes(raw)) {
    return raw as ImportPreset;
  }
  return detectImportPreset(headers).preset;
}

export async function previewCandidatesImportAction(form: FormData): Promise<DryRunWorkspacePreview> {
  return withRequestScope(async () => {
    const user = await requireUser("candidates.create");
    const file = form.get("file");
    if (!(file instanceof File)) return { error: "Choose a non-empty CSV file." };
    const fileProblem = validateImportFileMeta(file.name, file.size);
    if (fileProblem) return { error: fileProblem };

    const mapping = readMappingFromForm(form);
    const fallbackJobId = typeof form.get("fallbackJobId") === "string" ? String(form.get("fallbackJobId")) : "";

    try {
      const csv = parseImportCsv(await file.text(), { maxBytes: csvMaxBytes() });
      const preset = readPresetFromForm(form, csv.headers);
      const targets = await loadVisibleImportTargets(user);
      const initialPlan = planCandidateImport({
        csv,
        mapping,
        preset,
        fallbackJobId,
        jobs: targets.jobs,
        stages: targets.stages,
        demoMode: isDemoMode(),
      });
      const visible = await visibleJobIds(user);
      const matches = await loadExistingWorkspaceMatches(initialPlan.rows, visible);
      const fullPlan = planCandidateImport({
        csv,
        mapping,
        preset,
        fallbackJobId,
        jobs: targets.jobs,
        stages: targets.stages,
        existingEmails: matches.existingEmails,
        existingApplications: matches.existingApplications,
        demoMode: isDemoMode(),
      });
      return {
        counts: fullPlan.counts,
        existingDuplicateRows: fullPlan.existingDuplicateRows,
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Preview could not be computed." };
    }
  });
}

export async function importCandidatesAction(form: FormData): Promise<ImportResult> {
  return withRequestScope(async () => {
    const user = await requireUser("candidates.create");
    const file = form.get("file");
    if (!(file instanceof File)) {
      return { error: "Choose a non-empty CSV file no larger than 2 MB." };
    }
    const fileProblem = validateImportFileMeta(file.name, file.size);
    if (fileProblem) return { error: fileProblem };

    const mapping = readMappingFromForm(form);
    const fallbackJobId = typeof form.get("fallbackJobId") === "string" ? String(form.get("fallbackJobId")) : "";
    const rawBatchTag = typeof form.get("batchTag") === "string" ? String(form.get("batchTag")) : "";

    try {
      const csv = parseImportCsv(await file.text(), { maxBytes: csvMaxBytes() });
      const preset = readPresetFromForm(form, csv.headers);
      const batchTag = resolveImportBatchTag(rawBatchTag, preset);
      const targets = await loadVisibleImportTargets(user);
      const visible = await visibleJobIds(user);
      const plan = planCandidateImport({
        csv,
        mapping,
        preset,
        fallbackJobId,
        jobs: targets.jobs,
        stages: targets.stages,
        demoMode: isDemoMode(),
      });
      const errors = [...plan.errors];

      // If any ready row would merge into a candidate the viewer cannot see, fail the whole
      // batch with one message so per-row outcomes cannot confirm confidential emails.
      const hiddenEmails = await emailsHiddenFromViewer(
        plan.rows.map((row) => row.email),
        visible,
      );
      if (hiddenEmails.size > 0) {
        return { error: "Import could not be completed. Ask an admin if you need help." };
      }

      const importableRows: ImportRow[] = plan.rows;
      if (!importableRows.length) {
        return {
          created: 0,
          createdCandidates: 0,
          mergedCandidates: 0,
          createdEvents: 0,
          createdNotes: 0,
          createdScorecards: 0,
          skipped: plan.duplicateRows.length,
          batchTag,
          preset,
          errors: errors.sort((a, b) => a.number - b.number),
        };
      }

      const scorecardAuthors = importableRows.flatMap((row) =>
        (row.scorecards ?? []).map((sc) => sc.authorEmail),
      );
      const knownUserEmails = await loadKnownUserEmails([user.email, ...scorecardAuthors]);

      const doc = csvRowsToWorkspaceDocument(importableRows, new Date(), undefined, {
        batchTag,
        actorEmail: user.email,
        actorName: user.name,
        knownUserEmails,
      });

      // The open-format importer owns email matching, idempotency, and database writes.
      // The import writes people, scorecards, and history on others' behalf, so it runs without
      // an acting user once this user's permission and job visibility have been checked (#119).
      const summary = await asSystem(() => importWorkspace(db(), doc)).catch(() => null);
      if (!summary) return { error: "Import failed; no rows were written. Check the server and try again." };

      const created = summary.created.applications;
      const skipped = plan.duplicateRows.length + summary.skipped_existing.applications;

      await logAudit("workspace_imported", user.id, {
        via: "csv",
        preset,
        file_name: sanitizeAuditFileName(file.name),
        batch_tag: batchTag,
        created_candidates: summary.created.candidates,
        merged_candidates: summary.merged_candidates,
        created_applications: created,
        skipped_applications: skipped,
        created_events: summary.created.events,
        created_notes: summary.created.notes,
        created_scorecards: summary.created.scorecards,
        failed_rows: errors.length,
      });

      // Integrity observations (#215): after the import commits; never throws, never changes an application.
      await scheduleIntegrityChecksForImport(importableRows.map((row) => row.email), { actorId: user.id });

      if (created || summary.created.notes || summary.created.scorecards) {
        revalidatePath("/candidates");
        for (const jobId of new Set(importableRows.map((row) => row.jobId))) revalidatePath(`/jobs/${jobId}`);
      }

      return {
        created,
        createdCandidates: summary.created.candidates,
        mergedCandidates: summary.merged_candidates,
        createdEvents: summary.created.events,
        createdNotes: summary.created.notes,
        createdScorecards: summary.created.scorecards,
        skipped,
        batchTag,
        preset,
        errors: errors.sort((a, b) => a.number - b.number),
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "CSV could not be imported." };
    }
  });
}
