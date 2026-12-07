"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  buildImportBatchTag,
  coreImportFields,
  CSV_MAX_BYTES,
  CSV_MAX_ROWS,
  detectImportPreset,
  guessImportMapping,
  historyImportFields,
  IMPORT_PRESET_LABELS,
  IMPORT_PRESETS,
  importFields,
  parseImportCsv,
  planCandidateImport,
  resolveImportBatchTag,
  validateImportFileMeta,
  type ImportField,
  type ImportJob,
  type ImportMapping,
  type ImportPreset,
  type ImportPreviewCounts,
  type ImportRow,
  type ImportStage,
} from "@/lib/candidate-import";
import type { ImportResult } from "@/lib/candidate-import-data";
import { DEMO_LIMITS } from "@/lib/demo";
import { importCandidatesAction, previewCandidatesImportAction } from "./actions";

const labels: Record<ImportField, string> = {
  fullName: "Full name",
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone",
  linkedinUrl: "LinkedIn URL",
  location: "Location",
  source: "Source",
  tags: "Tags",
  job: "Job title",
  stage: "Current stage",
  status: "Application status",
  appliedAt: "Applied date",
  rejectionReason: "Rejection / archive reason",
  rejectionNote: "Rejection / archive note",
  stageChangedAt: "Stage changed / entered date",
  endedAt: "Rejected / archived / hired date",
  historyStage: "Stage history event stage",
  historyStageAt: "Stage history event date",
  notes: "Candidate notes",
  feedback: "Interview feedback / summary",
  scorecardAuthorEmail: "Scorecard interviewer email",
  scorecardStage: "Scorecard stage / interview",
  scorecardRecommendation: "Scorecard recommendation (1–4)",
  scorecardRatings: "Scorecard attribute ratings",
};

function summarizeRowHistory(row: ImportRow): string {
  const items: string[] = [];
  if (row.stageTransitions && row.stageTransitions.length > 1) {
    items.push(`${row.stageTransitions.length} stage events`);
  } else if (row.stageChangedAt) {
    items.push("Stage date");
  }
  if (row.rejectionReason) items.push("Rejection reason");
  if (row.scorecards && row.scorecards.length > 0) {
    items.push(`${row.scorecards.length} scorecard${row.scorecards.length === 1 ? "" : "s"}`);
  }
  if (row.notes && row.notes.length > 0) {
    items.push(`${row.notes.length} note${row.notes.length === 1 ? "" : "s"}`);
  }
  return items.length ? items.join(" · ") : "—";
}

export function ImportCsvForm({
  jobs,
  stages,
  demoMode = false,
}: {
  jobs: ImportJob[];
  stages: ImportStage[];
  demoMode?: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [csv, setCsv] = useState<{ headers: string[]; rows: string[][] } | null>(null);
  const [preset, setPreset] = useState<ImportPreset>("generic");
  const [autoDetected, setAutoDetected] = useState(false);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [fallbackJobId, setFallbackJobId] = useState("");
  const [batchTagInput, setBatchTagInput] = useState("");
  const [batchTagEdited, setBatchTagEdited] = useState(false);
  const [serverPreview, setServerPreview] = useState<{
    counts: ImportPreviewCounts;
    existingDuplicateRows: number[];
  } | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const selectedFile = useRef<File | null>(null);
  const previewSeq = useRef(0);

  const maxBytes = demoMode ? DEMO_LIMITS.resumeMaxBytes : CSV_MAX_BYTES;
  const effectiveBatchTag = resolveImportBatchTag(batchTagInput, preset);

  let preview: ReturnType<typeof planCandidateImport> | null = null;
  let mappingError = "";
  if (csv && mapping) {
    try {
      preview = planCandidateImport({
        csv,
        mapping,
        preset,
        fallbackJobId,
        jobs,
        stages,
        demoMode,
      });
    } catch (err) {
      mappingError = err instanceof Error ? err.message : "Mapping could not be read.";
    }
  }

  const mappedHistoryCount = mapping
    ? historyImportFields.filter((field) => Boolean(mapping[field])).length
    : 0;

  useEffect(() => {
    if (!file || !csv || !mapping || mappingError) {
      setServerPreview(null);
      return;
    }
    const seq = ++previewSeq.current;
    const form = new FormData();
    form.set("file", file);
    form.set("preset", preset);
    form.set("fallbackJobId", fallbackJobId);
    for (const field of importFields) form.set(`map:${field}`, mapping[field]);

    void previewCandidatesImportAction(form)
      .then((res) => {
        if (previewSeq.current !== seq) return;
        if ("counts" in res) setServerPreview(res);
      })
      .catch(() => {
        // Keep local dry-run counts if the background lookup fails.
      });
  }, [file, csv, mapping, preset, fallbackJobId, mappingError]);

  async function selectFile(next: File | null) {
    selectedFile.current = next;
    setFile(next);
    setCsv(null);
    setMapping(null);
    setServerPreview(null);
    setResult(null);
    setError("");
    if (!next) return;
    const metaProblem = validateImportFileMeta(next.name, next.size, demoMode ? { DEMO_MODE: "true" } : {});
    if (metaProblem) {
      setError(metaProblem);
      return;
    }
    try {
      const parsed = parseImportCsv(await next.text(), { maxBytes });
      if (selectedFile.current !== next) return;
      const detected = detectImportPreset(parsed.headers);
      setCsv(parsed);
      setPreset(detected.preset);
      setAutoDetected(detected.autoDetected);
      setMapping(guessImportMapping(parsed.headers, detected.preset));
      setBatchTagInput(buildImportBatchTag(detected.preset));
      setBatchTagEdited(false);
    } catch (err) {
      if (selectedFile.current !== next) return;
      setError(err instanceof Error ? err.message : "CSV could not be read.");
    }
  }

  function changePreset(nextPreset: ImportPreset) {
    setPreset(nextPreset);
    setAutoDetected(false);
    setResult(null);
    if (csv) {
      setMapping(guessImportMapping(csv.headers, nextPreset));
    }
    if (!batchTagEdited) {
      setBatchTagInput(buildImportBatchTag(nextPreset));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !mapping || !preview?.rows.length || busy) return;
    const form = new FormData();
    form.set("file", file);
    form.set("preset", preset);
    form.set("fallbackJobId", fallbackJobId);
    form.set("batchTag", effectiveBatchTag);
    for (const field of importFields) form.set(`map:${field}`, mapping[field]);
    setBusy(true);
    setResult(null);
    try {
      const outcome = await importCandidatesAction(form);
      setResult(outcome);
      if (!("error" in outcome)) {
        // Refresh dry-run workspace duplicate counts right after a completed import.
        const refreshed = await previewCandidatesImportAction(form).catch(() => null);
        if (refreshed && "counts" in refreshed) setServerPreview(refreshed);
      }
    } catch {
      setResult({ error: "Import could not finish. Check the server and try again." });
    } finally {
      setBusy(false);
    }
  }

  const displayCounts = serverPreview?.counts ?? preview?.counts ?? null;
  const existingDupSet = new Set(serverPreview?.existingDuplicateRows ?? []);

  return (
    <form onSubmit={submit} className="space-y-5">
      <section className="card space-y-3">
        <h2 className="card-title">1. Choose CSV and source format</h2>
        <input
          type="file"
          accept=".csv,text/csv"
          aria-label="Candidate CSV file"
          onChange={(event) => void selectFile(event.currentTarget.files?.[0] ?? null)}
          className="block text-sm"
        />
        <p className="muted text-xs">
          Up to {demoMode ? "512 KB" : "2 MB"} and {CSV_MAX_ROWS} data rows per batch. Candidates match on lowercase
          email and applications match on candidate + job; existing profiles and applications are never overwritten.
          {demoMode && " On the public demo, only fictional @example.com, @example.org, and @example.net addresses are accepted."}
        </p>
        {error && (
          <p role="alert" className="error text-sm">
            {error}
          </p>
        )}
        {csv && (
          <div className="space-y-3 pt-1">
            <p className="text-sm">
              <strong>{csv.rows.length}</strong> data rows and <strong>{csv.headers.length}</strong> columns found.{" "}
              {autoDetected ? (
                <span
                  className="inline-block rounded px-2 py-0.5 text-xs font-medium"
                  style={{ background: "var(--soft-green)", color: "var(--strong-green)" }}
                >
                  Auto-detected: {IMPORT_PRESET_LABELS[preset]}
                </span>
              ) : (
                <span className="muted text-xs">Preset: {IMPORT_PRESET_LABELS[preset]}</span>
              )}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="import-preset" className="label">
                  Source format preset
                </label>
                <select
                  id="import-preset"
                  value={preset}
                  onChange={(event) => changePreset(event.target.value as ImportPreset)}
                  className="input"
                >
                  {IMPORT_PRESETS.map((id) => (
                    <option key={id} value={id}>
                      {IMPORT_PRESET_LABELS[id]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="batch-tag" className="label">
                  Import batch tag
                </label>
                <input
                  id="batch-tag"
                  type="text"
                  value={batchTagInput}
                  onChange={(event) => {
                    setBatchTagInput(event.target.value);
                    setBatchTagEdited(true);
                    setResult(null);
                  }}
                  placeholder={buildImportBatchTag(preset)}
                  maxLength={40}
                  className="input"
                />
                <p className="muted mt-1 text-xs">
                  Every newly created candidate will be tagged <code>#{effectiveBatchTag}</code> so you can filter this
                  batch.
                </p>
              </div>
            </div>
          </div>
        )}
      </section>

      {csv && mapping && (
        <>
          <section className="card space-y-4">
            <div>
              <h2 className="card-title">2. Map columns</h2>
              <p className="card-note">
                Columns from {IMPORT_PRESET_LABELS[preset]} are pre-filled automatically. You can override any field
                below. Email and a name are required.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {coreImportFields.map((field) => (
                <div key={field}>
                  <label htmlFor={`map-${field}`} className="label">
                    {labels[field]}
                  </label>
                  <select
                    id={`map-${field}`}
                    value={mapping[field]}
                    onChange={(event) => {
                      setMapping({ ...mapping, [field]: event.target.value });
                      setResult(null);
                    }}
                    className="input"
                  >
                    <option value="">Not in file</option>
                    {csv.headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <details key={preset} open={mappedHistoryCount > 0} className="inset">
              <summary className="cursor-pointer text-sm font-medium">
                History, notes, and scorecard columns ({mappedHistoryCount} mapped)
              </summary>
              <p className="muted mt-1 text-xs">
                Map rejection/archive reasons, stage dates, stage event rows, or candidate notes. Interview scorecards
                import only when an interviewer email and 1–4 recommendation/ratings are provided; otherwise feedback
                text is preserved safely as a candidate note.
              </p>
              <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {historyImportFields.map((field) => (
                  <div key={field}>
                    <label htmlFor={`map-${field}`} className="label">
                      {labels[field]}
                    </label>
                    <select
                      id={`map-${field}`}
                      value={mapping[field]}
                      onChange={(event) => {
                        setMapping({ ...mapping, [field]: event.target.value });
                        setResult(null);
                      }}
                      className="input"
                    >
                      <option value="">Not in file</option>
                      {csv.headers.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </details>

            <div>
              <label htmlFor="fallback-job" className="label">
                Job for all rows without a mapped job title
              </label>
              <select
                id="fallback-job"
                value={fallbackJobId}
                onChange={(event) => {
                  setFallbackJobId(event.target.value);
                  setResult(null);
                }}
                className="input max-w-md"
              >
                <option value="">Choose a job or map Job title above</option>
                {jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.title}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section className="card space-y-4">
            <div>
              <h2 className="card-title">3. Dry-run preview and import</h2>
              <p className="card-note">
                Nothing is written until you click <strong>Import ready rows</strong>. Re-running the same file skips
                existing records automatically.
              </p>
            </div>

            {mappingError && (
              <p role="alert" className="error text-sm">
                {mappingError}
              </p>
            )}

            {preview && displayCounts && (
              <>
                <p className="text-sm">
                  {preview.rows.length} ready · {preview.duplicateRows.length} repeated within file ·{" "}
                  {preview.errors.length} invalid
                </p>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="Dry-run preview summary">
                  <div className="inset">
                    <div className="muted text-xs">New candidates</div>
                    <div className="mt-1 text-xl font-semibold">{displayCounts.newCandidates}</div>
                    <div className="muted mt-0.5 text-xs">
                      {displayCounts.existingCandidates > 0
                        ? `+ ${displayCounts.existingCandidates} existing matched by email`
                        : `Tagged #${effectiveBatchTag}`}
                    </div>
                  </div>
                  <div className="inset">
                    <div className="muted text-xs">Applications to create</div>
                    <div className="mt-1 text-xl font-semibold">{displayCounts.readyApplications}</div>
                    <div className="muted mt-0.5 text-xs">
                      {displayCounts.mergedStageEvents > 0
                        ? `${displayCounts.mergedStageEvents} stage events merged`
                        : `${displayCounts.notesToCreate} notes · ${displayCounts.scorecardsToCreate} scorecards`}
                    </div>
                  </div>
                  <div className="inset">
                    <div className="muted text-xs">Duplicates (will skip)</div>
                    <div className="mt-1 text-xl font-semibold">{displayCounts.duplicates}</div>
                    <div className="muted mt-0.5 text-xs">
                      {displayCounts.repeatedInFile} in file · {displayCounts.alreadyInWorkspace} already imported
                    </div>
                  </div>
                  <div className="inset">
                    <div className="muted text-xs">Skipped (invalid)</div>
                    <div className="mt-1 text-xl font-semibold">{displayCounts.skipped}</div>
                    <div className="muted mt-0.5 text-xs">Fix in CSV and re-run if needed</div>
                  </div>
                  <div className="inset">
                    <div className="muted text-xs">Warnings</div>
                    <div className="mt-1 text-xl font-semibold">{preview.warnings.length}</div>
                    <div className="muted mt-0.5 text-xs">Review notes below before importing</div>
                  </div>
                </div>

                {preview.warnings.length > 0 && (
                  <div
                    role="note"
                    aria-label="Import warnings"
                    className="rounded-md border p-3 text-sm"
                    style={{
                      background: "var(--warn-bg)",
                      borderColor: "var(--warn-border)",
                      color: "var(--warn-text)",
                    }}
                  >
                    <p className="font-medium">Preview warnings ({preview.warnings.length})</p>
                    <ul className="mt-1 list-inside list-disc space-y-1 text-xs leading-relaxed">
                      {preview.warnings.map((warning) => (
                        <li key={warning.code}>{warning.message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {preview.errors.length > 0 && (
                  <div role="alert" className="rounded-md border border-[var(--border)] p-3 text-sm">
                    <p className="font-medium">Rows that will be skipped ({preview.errors.length})</p>
                    <ul className="mt-1 list-inside list-disc space-y-1">
                      {preview.errors.slice(0, 20).map((item) => (
                        <li key={item.number}>
                          Row {item.number}: {item.message}
                        </li>
                      ))}
                    </ul>
                    {preview.errors.length > 20 && <p className="mt-1">And {preview.errors.length - 20} more.</p>}
                  </div>
                )}

                {preview.rows.length > 0 && (
                  <div className="data-table-scroll rounded-lg">
                    <table className="data-table w-full min-w-[780px]">
                      <thead>
                        <tr>
                          <th className="p-2">Row</th>
                          <th className="p-2">Candidate</th>
                          <th className="p-2">Email</th>
                          <th className="p-2">Job</th>
                          <th className="p-2">Stage</th>
                          <th className="p-2">Status</th>
                          <th className="p-2">History &amp; notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.rows.slice(0, 10).map((row) => {
                          const alreadyImported = existingDupSet.has(row.number);
                          return (
                            <tr key={row.number}>
                              <td className="p-2">{row.number}</td>
                              <td className="p-2">{row.fullName}</td>
                              <td className="p-2">{row.email}</td>
                              <td className="p-2">{row.jobTitle}</td>
                              <td className="p-2">{row.stageName ?? "First stage"}</td>
                              <td className="p-2">
                                {alreadyImported ? (
                                  <span className="muted text-xs">Already imported (skip)</span>
                                ) : (
                                  row.status
                                )}
                              </td>
                              <td className="p-2 text-xs">{summarizeRowHistory(row)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {preview.rows.length > 10 && <p className="muted text-xs">Showing the first 10 valid rows.</p>}
              </>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className="btn" disabled={busy || !preview?.rows.length}>
                {busy ? "Importing..." : "Import ready rows"}
              </button>
            </div>

            {result &&
              ("error" in result ? (
                <p role="alert" className="error text-sm">
                  {result.error}
                </p>
              ) : (
                <div role="status" className="inset space-y-2 text-sm">
                  <p className="font-medium">
                    Imported {result.created} applications. Skipped {result.skipped} duplicates. {result.errors.length}{" "}
                    rows failed.
                  </p>
                  <p className="muted text-xs">
                    {result.createdCandidates} new candidates created · {result.mergedCandidates} existing candidates
                    reused · {result.createdEvents} timeline events · {result.createdNotes} notes ·{" "}
                    {result.createdScorecards} scorecards · recorded in the audit log.
                  </p>
                  <p className="text-xs">
                    Filter this batch:{" "}
                    <Link href={`/candidates?tag=${encodeURIComponent(result.batchTag)}`} className="link font-medium">
                      #{result.batchTag}
                    </Link>
                  </p>
                  {result.errors.length > 0 && (
                    <ul className="mt-1 list-inside list-disc text-xs">
                      {result.errors.slice(0, 20).map((item) => (
                        <li key={item.number}>
                          Row {item.number}: {item.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
          </section>
        </>
      )}
    </form>
  );
}
