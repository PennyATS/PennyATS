"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { DEFAULT_WINDOW_MONTHS, NON_DISQUALIFYING_REASONS } from "@/lib/rediscovery";
import {
  MAX_BULK_REDISCOVERY,
  WINDOW_OPTIONS,
  hasRediscoveryFilters,
  rediscoveryQueryString,
  type RediscoveryFilters,
} from "@/lib/rediscovery-filters";
import type { RediscoveryCandidate } from "@/lib/rediscovery-query";
import {
  addFromRediscoveryAction,
  bulkAddFromRediscoveryAction,
  bulkDismissFromRediscoveryAction,
  dismissFromRediscoveryAction,
  undismissFromRediscoveryAction,
} from "./rediscovery-actions";

export type RediscoveryFilterOptions = {
  jobs: { id: string; title: string }[];
  stages: string[];
  tags: string[];
};

export function RediscoveryPanel({
  jobId,
  initialCandidates,
  filters,
  options,
  canManage,
  hasJobTerms,
}: {
  jobId: string;
  initialCandidates: RediscoveryCandidate[];
  filters: RediscoveryFilters;
  options: RediscoveryFilterOptions;
  canManage: boolean;
  hasJobTerms: boolean;
}) {
  const router = useRouter();
  const [items, setItems] = useState<RediscoveryCandidate[]>(initialCandidates);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmBulk, setConfirmBulk] = useState<"add" | "dismiss" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; undoCandidateId?: string; undoName?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const [priorJobId, setPriorJobId] = useState(filters.priorJobId ?? "");
  const [stage, setStage] = useState(filters.stage ?? "");
  const [silverOnly, setSilverOnly] = useState(Boolean(filters.silverMedalistsOnly));
  const [tag, setTag] = useState(filters.tag ?? "");
  const [location, setLocation] = useState(filters.location ?? "");
  const [windowMonths, setWindowMonths] = useState(String(filters.windowMonths ?? DEFAULT_WINDOW_MONTHS));

  const headingRef = useRef<HTMLHeadingElement>(null);
  const rowRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());

  useEffect(() => {
    setItems(initialCandidates);
    setSelected((prev) => prev.filter((id) => initialCandidates.some((c) => c.candidateId === id)));
  }, [initialCandidates]);

  useEffect(() => {
    setPriorJobId(filters.priorJobId ?? "");
    setStage(filters.stage ?? "");
    setSilverOnly(Boolean(filters.silverMedalistsOnly));
    setTag(filters.tag ?? "");
    setLocation(filters.location ?? "");
    setWindowMonths(String(filters.windowMonths ?? DEFAULT_WINDOW_MONTHS));
  }, [filters]);

  const activeFilters = hasRediscoveryFilters(filters);

  function focusAfterRemoval(removedIds: readonly string[]) {
    const removedSet = new Set(removedIds);
    const firstRemovedIndex = items.findIndex((c) => removedSet.has(c.candidateId));
    const remaining = items.filter((c) => !removedSet.has(c.candidateId));
    const nextCandidate =
      remaining[firstRemovedIndex] ?? remaining[firstRemovedIndex - 1] ?? remaining[0] ?? null;

    requestAnimationFrame(() => {
      if (nextCandidate) {
        rowRefs.current.get(nextCandidate.candidateId)?.focus();
      } else {
        headingRef.current?.focus();
      }
    });
  }

  function applyFilters(e: React.FormEvent) {
    e.preventDefault();
    const qs = rediscoveryQueryString({
      priorJobId: priorJobId || undefined,
      stage: stage || undefined,
      silverMedalistsOnly: silverOnly || undefined,
      tag: tag || undefined,
      location: location.trim() || undefined,
      windowMonths: Number(windowMonths) !== DEFAULT_WINDOW_MONTHS ? Number(windowMonths) : undefined,
    });
    router.push(qs ? `/jobs/${jobId}?${qs}#rediscovery` : `/jobs/${jobId}#rediscovery`, { scroll: false });
  }

  function clearFilters() {
    router.push(`/jobs/${jobId}#rediscovery`, { scroll: false });
  }

  function toggleSelect(candidateId: string) {
    setConfirmBulk(null);
    setSelected((prev) => {
      if (prev.includes(candidateId)) return prev.filter((id) => id !== candidateId);
      if (prev.length >= MAX_BULK_REDISCOVERY) {
        setError(`You can select up to ${MAX_BULK_REDISCOVERY} candidates at a time.`);
        return prev;
      }
      setError(null);
      return [...prev, candidateId];
    });
  }

  function toggleSelectAll() {
    setConfirmBulk(null);
    setError(null);
    const selectable = items.slice(0, MAX_BULK_REDISCOVERY).map((c) => c.candidateId);
    if (selected.length > 0 && selected.length === selectable.length) {
      setSelected([]);
    } else {
      setSelected(selectable);
    }
  }

  function handleAdd(candidate: RediscoveryCandidate) {
    setError(null);
    setBusyId(candidate.candidateId);
    startTransition(async () => {
      const res = await addFromRediscoveryAction(jobId, candidate.candidateId);
      setBusyId(null);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      focusAfterRemoval([candidate.candidateId]);
      setItems((prev) => prev.filter((c) => c.candidateId !== candidate.candidateId));
      setSelected((prev) => prev.filter((id) => id !== candidate.candidateId));
      setStatus({
        text: res.created
          ? `Added ${candidate.fullName} to this job. No email was sent.`
          : `${candidate.fullName} is already on this job.`,
      });
      router.refresh();
    });
  }

  function handleDismiss(candidate: RediscoveryCandidate) {
    setError(null);
    setBusyId(candidate.candidateId);
    startTransition(async () => {
      const res = await dismissFromRediscoveryAction(jobId, candidate.candidateId);
      setBusyId(null);
      if (!res.ok) {
        setError(res.error ?? "Could not dismiss candidate.");
        return;
      }
      focusAfterRemoval([candidate.candidateId]);
      setItems((prev) => prev.filter((c) => c.candidateId !== candidate.candidateId));
      setSelected((prev) => prev.filter((id) => id !== candidate.candidateId));
      setStatus({
        text: `Dismissed ${candidate.fullName} for this job.`,
        undoCandidateId: candidate.candidateId,
        undoName: candidate.fullName,
      });
      router.refresh();
    });
  }

  function handleUndo(candidateId: string, name: string) {
    setError(null);
    setBusyId(candidateId);
    startTransition(async () => {
      const res = await undismissFromRediscoveryAction(jobId, candidateId);
      setBusyId(null);
      if (!res.ok) {
        setError(res.error ?? "Could not restore candidate.");
        return;
      }
      setStatus({ text: `Restored ${name} to suggestions.` });
      router.refresh();
    });
  }

  function handleConfirmBulk() {
    if (!confirmBulk || selected.length === 0) return;
    const action = confirmBulk;
    const ids = [...selected];
    setError(null);
    setConfirmBulk(null);
    startTransition(async () => {
      if (action === "add") {
        const res = await bulkAddFromRediscoveryAction(jobId, ids);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        focusAfterRemoval(ids);
        setItems((prev) => prev.filter((c) => !ids.includes(c.candidateId)));
        setSelected([]);
        setStatus({
          text: `Added ${res.added} candidate${res.added === 1 ? "" : "s"} to this job${res.skipped ? ` (${res.skipped} already added or skipped)` : ""}. No emails were sent.`,
        });
      } else {
        const res = await bulkDismissFromRediscoveryAction(jobId, ids);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        focusAfterRemoval(ids);
        setItems((prev) => prev.filter((c) => !ids.includes(c.candidateId)));
        setSelected([]);
        setStatus({
          text: `Dismissed ${res.dismissed} candidate${res.dismissed === 1 ? "" : "s"} for this job.`,
        });
      }
      router.refresh();
    });
  }

  const allSelected =
    items.length > 0 && selected.length === Math.min(items.length, MAX_BULK_REDISCOVERY);

  return (
    <section id="rediscovery" className="card min-w-0" aria-labelledby="rediscovery-title">
      <div className="card-header">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="rediscovery-title" ref={headingRef} tabIndex={-1} className="card-title">
            Past candidates who may fit
          </h2>
          <details className="text-xs">
            <summary className="muted cursor-pointer underline-offset-2 hover:underline">
              How suggestions and Silver medalists work
            </summary>
            <div
              className="mt-2 max-w-2xl rounded-md border p-3 text-xs leading-5"
              style={{ borderColor: "var(--border)", background: "var(--surface-2, var(--surface))" }}
            >
              <p>
                Suggestions match this job&apos;s title and description against past applicants&apos; resumes, tags, and
                notes you are allowed to read. Only consented, unhired applicants from other jobs you can see appear.
                Nothing contacts or advances anyone automatically.
              </p>
              <p className="mt-1.5">
                <strong>Silver medalists</strong> reached an interview stage or later on a prior job and were not hired
                for a non-disqualifying reason ({NON_DISQUALIFYING_REASONS.join(", ")}).
              </p>
            </div>
          </details>
        </div>
        <p className="card-note">
          Past applicants from other jobs you can see, with plain reasons from records you are allowed to read.
        </p>
      </div>

      <form onSubmit={applyFilters} aria-label="Filter suggested past candidates" className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
        <div>
          <label htmlFor="rd-prior-job" className="muted block text-xs">Prior job</label>
          <select
            id="rd-prior-job"
            name="rd_job"
            value={priorJobId}
            onChange={(e) => setPriorJobId(e.target.value)}
            className="input mt-1 w-full text-sm"
          >
            <option value="">Any prior job</option>
            {options.jobs.map((j) => (
              <option key={j.id} value={j.id}>{j.title}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="rd-stage" className="muted block text-xs">Stage reached</label>
          <select
            id="rd-stage"
            name="rd_stage"
            value={stage}
            onChange={(e) => setStage(e.target.value)}
            className="input mt-1 w-full text-sm"
          >
            <option value="">Any stage</option>
            {options.stages.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="rd-tag" className="muted block text-xs">Tag</label>
          <select
            id="rd-tag"
            name="rd_tag"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            className="input mt-1 w-full text-sm"
          >
            <option value="">Any tag</option>
            {options.tags.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="rd-location" className="muted block text-xs">Location</label>
          <input
            id="rd-location"
            name="rd_location"
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g. Portland"
            className="input mt-1 w-full text-sm"
          />
        </div>

        <div>
          <label htmlFor="rd-window" className="muted block text-xs">Applied within</label>
          <select
            id="rd-window"
            name="rd_window"
            value={windowMonths}
            onChange={(e) => setWindowMonths(e.target.value)}
            className="input mt-1 w-full text-sm"
          >
            {WINDOW_OPTIONS.map((m) => (
              <option key={m} value={String(m)}>
                {m === 12 ? "12 months" : m === 24 ? "24 months (default)" : `${m} months`}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col justify-end gap-2">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              name="rd_silver"
              checked={silverOnly}
              onChange={(e) => setSilverOnly(e.target.checked)}
            />
            <span>Silver medalists only</span>
          </label>
          <div className="flex items-center gap-2">
            <button type="submit" className="btn btn-secondary text-xs">Apply</button>
            {activeFilters && (
              <button type="button" onClick={clearFilters} className="link text-xs">Clear</button>
            )}
          </div>
        </div>
      </form>

      <div aria-live="polite" className="sr-only">
        {status?.text ?? error ?? ""}
      </div>

      {status && (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
          style={{ borderColor: "var(--border)" }}
        >
          <span>{status.text}</span>
          {status.undoCandidateId && status.undoName && (
            <button
              type="button"
              disabled={isPending}
              onClick={() => handleUndo(status.undoCandidateId!, status.undoName!)}
              className="link text-xs font-medium"
            >
              Undo
            </button>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="mb-3 rounded-md border border-red-300 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {canManage && items.length > 0 && (
        <div
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
          style={{ borderColor: "var(--border)" }}
        >
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleSelectAll}
              aria-label="Select all suggested candidates"
            />
            <span>
              {selected.length > 0
                ? `${selected.length} selected (max ${MAX_BULK_REDISCOVERY})`
                : `Select candidates (up to ${MAX_BULK_REDISCOVERY})`}
            </span>
          </label>

          {selected.length > 0 && !confirmBulk && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isPending}
                onClick={() => setConfirmBulk("add")}
                className="btn text-xs"
              >
                Add selected ({selected.length})
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={() => setConfirmBulk("dismiss")}
                className="btn btn-secondary text-xs"
              >
                Dismiss selected ({selected.length})
              </button>
            </div>
          )}

          {confirmBulk && (
            <div className="flex flex-wrap items-center gap-2" role="region" aria-label="Confirm bulk action">
              <span className="font-medium">
                {confirmBulk === "add"
                  ? `Add ${selected.length} candidate${selected.length === 1 ? "" : "s"} to this job? No emails will be sent.`
                  : `Dismiss ${selected.length} candidate${selected.length === 1 ? "" : "s"} for this job?`}
              </span>
              <button
                type="button"
                disabled={isPending}
                onClick={handleConfirmBulk}
                className="btn text-xs"
              >
                {confirmBulk === "add" ? "Confirm add" : "Confirm dismiss"}
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={() => setConfirmBulk(null)}
                className="btn btn-secondary text-xs"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <p className="muted text-sm">
          {!hasJobTerms
            ? "Add more detail to this job's title or description so PennyATS can match past applicants."
            : activeFilters
              ? "No past applicants match the current filters. Try widening the look-back window or clearing filters."
              : "No past applicants match right now. Suggestions only include people who applied to another job you can see, have not been hired, are not already on this job, and have recorded consent."}
        </p>
      ) : (
        <ul className="card-rows text-sm">
          {items.map((candidate) => {
            const isChecked = selected.includes(candidate.candidateId);
            const rowBusy = isPending && busyId === candidate.candidateId;
            return (
              <li key={candidate.candidateId} className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  {canManage && (
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={isChecked}
                      onChange={() => toggleSelect(candidate.candidateId)}
                      aria-label={`Select ${candidate.fullName}`}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/candidates/${candidate.candidateId}`}
                        ref={(el) => {
                          if (el) rowRefs.current.set(candidate.candidateId, el);
                          else rowRefs.current.delete(candidate.candidateId);
                        }}
                        className="link font-medium"
                      >
                        {candidate.fullName}
                      </Link>
                      {candidate.silverMedalist && (
                        <span className="data-status data-status-open">Silver medalist</span>
                      )}
                      {candidate.email && <span className="muted text-xs">{candidate.email}</span>}
                    </div>
                    {candidate.reasons.length > 0 && (
                      <ul className="muted mt-1 list-disc space-y-0.5 pl-4 text-xs">
                        {candidate.reasons.map((reason, idx) => (
                          <li key={`${reason.kind}-${idx}`}>{reason.text}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pl-4">
                  <Link href={`/candidates/${candidate.candidateId}`} className="btn btn-secondary text-xs">
                    Open profile
                  </Link>
                  {canManage && (
                    <>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() => handleAdd(candidate)}
                        className="btn text-xs"
                        aria-label={`Add ${candidate.fullName} to this job`}
                      >
                        {rowBusy ? "Working…" : "Add to this job"}
                      </button>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() => handleDismiss(candidate)}
                        className="btn btn-secondary text-xs"
                        aria-label={`Dismiss ${candidate.fullName} for this job`}
                      >
                        Dismiss for this job
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
