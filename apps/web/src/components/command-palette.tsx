"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { logoutAction } from "@/app/(auth)/actions";
import type { SessionUser } from "@/lib/auth";
import type { PaletteCandidate, PaletteJob } from "@/lib/command-palette-data";
import {
  CANDIDATE_DEBOUNCE_MS,
  CANDIDATE_QUERY_MIN,
  isPaletteShortcut,
  isShortcutsKey,
  paletteCommands,
  rankMatches,
  shortcutGroups,
  type PaletteCommand,
} from "@/lib/command-palette";
import { can } from "@/lib/permissions";
import { toggleTheme } from "@/components/theme-toggle";

/*
 * Command palette and keyboard shortcut sheet (#249). Hand-built, no dependency: an ARIA combobox
 * whose input keeps focus while ↑ ↓ move `aria-activedescendant` through a listbox. The palette
 * only shows what `paletteCommands` allows; jobs and candidates come from /api/palette, which
 * applies the same visibility rules as the rest of the app.
 */

const OPEN_EVENT = "pennyats:command-palette";

/** Open the palette from anywhere, such as a trigger button. */
export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

function useIsMac() {
  const [mac, setMac] = useState(false);
  useEffect(() => {
    const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform;
    setMac(/mac|iphone|ipad/i.test(platform));
  }, []);
  return mac;
}

/** Someone typing shouldn't trigger single-key shortcuts. */
function isTyping(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"));
}

/** Escape closes only the topmost layer: not also a job drawer or menu listening on the document. */
function stopEscape(e: React.KeyboardEvent) {
  e.stopPropagation();
  e.nativeEvent.stopImmediatePropagation();
}

type GlyphName = "search" | "go" | "job" | "action" | "person" | "close" | "back" | "list";

function Glyph({ name, className = "size-4" }: { name: GlyphName; className?: string }) {
  const paths: Record<GlyphName, React.ReactNode> = {
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
    go: <path d="M5 12h14m-5-5 5 5-5 5" />,
    job: <><rect x="3" y="6" width="18" height="15" rx="2" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M3 12h18" /></>,
    action: <path d="M13 3 4 14h7l-1 7 9-11h-7l1-7Z" />,
    person: <><circle cx="12" cy="8" r="4" /><path d="M4 21v-1a7 7 0 0 1 14 0v1" /></>,
    close: <path d="M6 6l12 12M18 6 6 18" />,
    back: <path d="M19 12H5m5-5-5 5 5 5" />,
    list: <path d="M4 6h16M4 12h16M4 18h10" />,
  };
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** Search box styled button in the top bar (desktop). */
export function PaletteTrigger({ canSearch }: { canSearch: boolean }) {
  const mac = useIsMac();
  return (
    <button
      type="button"
      onClick={openCommandPalette}
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      className="flex h-8 w-44 items-center gap-2 rounded-md border border-[#36614b] bg-white/10 pl-2.5 pr-1.5 text-xs text-[#c8ddd2] transition-colors hover:bg-white/15 hover:text-white xl:w-60"
    >
      <Glyph name="search" className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{canSearch ? "Search or jump to…" : "Jump to…"}</span>
      <span aria-hidden="true" className="rounded border border-[#48715c] px-1.5 py-px text-[10px] font-medium text-[#c8ddd2]">
        {mac ? "⌘K" : "Ctrl K"}
      </span>
    </button>
  );
}

/** Icon button for the mobile top bar. */
export function PaletteIconTrigger({ canSearch }: { canSearch: boolean }) {
  return (
    <button
      type="button"
      onClick={openCommandPalette}
      aria-haspopup="dialog"
      aria-label={canSearch ? "Search or jump to" : "Jump to"}
      className="ml-auto flex size-10 items-center justify-center self-center rounded-md hover:bg-white/10 lg:hidden"
    >
      <Glyph name="search" className="size-5" />
    </button>
  );
}

type Option = {
  id: string;
  group: string;
  label: string;
  hint?: string | null;
  detail?: string | null;
  glyph: GlyphName;
  initials?: string;
  run: () => void;
};

type CandidateState =
  | { status: "idle" }
  | { status: "loading"; query: string }
  | { status: "done"; query: string; items: PaletteCandidate[] }
  | { status: "error"; query: string; message: string };

const GO_TO_EMPTY = 8;
const JOBS_EMPTY = 5;
const JOBS_MATCHED = 6;
const GO_TO_MATCHED = 8;

function initialsOf(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";
}

/** Makes the rest of the page inert and locks its scroll while `overlay` is mounted; returns a Tab trap. */
function useModal(overlay: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const self = overlay.current;
    const madeInert: HTMLElement[] = [];
    for (const el of Array.from(document.body.children)) {
      if (el instanceof HTMLElement && el !== self && !el.inert) {
        el.inert = true;
        madeInert.push(el);
      }
    }
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      for (const el of madeInert) el.inert = false;
      root.style.overflow = overflow;
    };
  }, [overlay]);

  return useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== "Tab" || !overlay.current) return;
      const focusable = [...overlay.current.querySelectorAll<HTMLElement>("input, button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])")].filter(
        (el) => el.offsetParent !== null,
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const at = focusable.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      const next = e.shiftKey ? (at <= 0 ? last : focusable[at - 1]) : at === -1 || at === focusable.length - 1 ? first : focusable[at + 1];
      next.focus();
    },
    [overlay],
  );
}

type View = null | "palette" | "shortcuts";

export function CommandPalette({ user }: { user: Pick<SessionUser, "role" | "permissions"> }) {
  const [view, setView] = useState<View>(null);
  const [mounted, setMounted] = useState(false);
  const current = useRef<View>(null);
  // Whatever had focus before the first dialog opened; switching palette <-> shortcuts keeps it.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => setMounted(true), []);

  const show = useCallback((next: View | ((v: View) => View)) => {
    const value = typeof next === "function" ? next(current.current) : next;
    if (current.current === null && value !== null) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    current.current = value;
    setView(value);
  }, []);
  const close = useCallback(() => show(null), [show]);
  const openShortcuts = useCallback(() => show("shortcuts"), [show]);

  // Runs after the overlay has unmounted and the page is no longer inert, so focus can land.
  useEffect(() => {
    if (view !== null || !opener.current) return;
    const back = opener.current;
    opener.current = null;
    if (back.isConnected) back.focus({ preventScroll: true });
  }, [view]);

  useEffect(() => {
    const open = () => show("palette");
    function onKey(e: KeyboardEvent) {
      if (isPaletteShortcut(e)) {
        e.preventDefault();
        show((v) => (v === "palette" ? null : "palette"));
      } else if (isShortcutsKey(e) && !e.repeat && !e.defaultPrevented && !isTyping(e.target)) {
        e.preventDefault();
        show((v) => (v === "shortcuts" ? null : "shortcuts"));
      }
    }
    window.addEventListener(OPEN_EVENT, open);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_EVENT, open);
      window.removeEventListener("keydown", onKey);
    };
  }, [show]);

  if (!mounted || !view) return null;
  return createPortal(
    <ModalShell view={view} onClose={close}>
      {view === "palette" ? <Palette user={user} onClose={close} onShortcuts={openShortcuts} /> : <ShortcutSheet onClose={close} />}
    </ModalShell>,
    document.body,
  );
}

/** The backdrop, shared by both dialogs. */
function ModalShell({ view, onClose, children }: { view: Exclude<View, null>; onClose: () => void; children: React.ReactNode }) {
  const shell = useRef<HTMLDivElement>(null);
  const trapTab = useModal(shell);
  return (
    <div
      ref={shell}
      data-palette-overlay
      data-view={view}
      onKeyDown={trapTab}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="palette-overlay fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-[#0b1f18]/45 px-3 pb-6 pt-3 sm:pt-[12vh]"
    >
      {children}
    </div>
  );
}

function Palette({ user, onClose, onShortcuts }: { user: Pick<SessionUser, "role" | "permissions">; onClose: () => void; onShortcuts: () => void }) {
  const router = useRouter();
  const mac = useIsMac();
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const signOut = useRef<HTMLFormElement>(null);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"commands" | "pick-job">("commands");
  const [jobs, setJobs] = useState<PaletteJob[] | null>(null);
  const [jobsError, setJobsError] = useState(false);
  const [candidates, setCandidates] = useState<CandidateState>({ status: "idle" });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const canSearch = can(user, "candidates.view");
  const commands = useMemo(() => paletteCommands({ role: user.role, permissions: user.permissions }), [user.role, user.permissions]);
  const trimmed = query.trim();

  useEffect(() => {
    input.current?.focus();
    const controller = new AbortController();
    fetch("/api/palette/jobs", { signal: controller.signal, headers: { Accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { jobs: PaletteJob[] }) => setJobs(body.jobs))
      .catch(() => {
        if (!controller.signal.aborted) setJobsError(true);
      });
    return () => controller.abort();
  }, []);

  // Candidate search: debounced, and a newer query cancels the one in flight.
  useEffect(() => {
    if (mode !== "commands" || !canSearch || trimmed.length < CANDIDATE_QUERY_MIN) {
      setCandidates({ status: "idle" });
      return;
    }
    setCandidates({ status: "loading", query: trimmed });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/palette/candidates?${new URLSearchParams({ q: trimmed })}`, { signal: controller.signal, headers: { Accept: "application/json" } })
        .then(async (r) => {
          const body = await r.json().catch(() => null);
          if (!r.ok) throw new Error(typeof body?.error === "string" ? body.error : "Candidate search isn't available right now.");
          setCandidates({ status: "done", query: trimmed, items: body.candidates as PaletteCandidate[] });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setCandidates({ status: "error", query: trimmed, message: err instanceof Error ? err.message : "Candidate search isn't available right now." });
        });
    }, CANDIDATE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, mode, canSearch]);

  const go = useCallback(
    (href: string) => {
      onClose();
      router.push(href);
    },
    [onClose, router],
  );

  const runCommand = useCallback(
    (c: PaletteCommand) => {
      if (c.href) return go(c.href);
      switch (c.action) {
        case "add-candidate":
          setMode("pick-job");
          setQuery("");
          setActiveId(null);
          input.current?.focus();
          return;
        case "toggle-theme":
          toggleTheme();
          return onClose();
        case "shortcuts":
          return onShortcuts();
        case "sign-out":
          signOut.current?.requestSubmit();
          return;
      }
    },
    [go, onClose, onShortcuts],
  );

  const options = useMemo<Option[]>(() => {
    const jobOption = (j: PaletteJob, pick: boolean): Option => ({
      id: `${pick ? "add" : "job"}:${j.id}`,
      group: pick ? "Add a candidate to" : "Jobs",
      label: j.title,
      detail: j.detail,
      glyph: "job",
      run: () => go(pick ? `/jobs/${j.id}/add-candidate` : `/jobs/${j.id}`),
    });
    const jobText = (j: PaletteJob) => ({ label: j.title, keywords: j.detail ? [j.detail] : [] });

    if (mode === "pick-job") return rankMatches(jobs ?? [], trimmed, jobText).map((j) => jobOption(j, true));

    const commandOption = (c: PaletteCommand): Option => ({
      id: c.id,
      group: c.group,
      label: c.label,
      hint: c.hint,
      glyph: c.group === "Go to" ? "go" : "action",
      run: () => runCommand(c),
    });
    const goTo = commands.filter((c) => c.group === "Go to");
    const actions = commands.filter((c) => c.group === "Actions");
    if (!trimmed) {
      return [
        ...goTo.slice(0, GO_TO_EMPTY).map(commandOption),
        ...(jobs ?? []).slice(0, JOBS_EMPTY).map((j) => jobOption(j, false)),
        ...actions.map(commandOption),
      ];
    }
    const text = (c: PaletteCommand) => ({ label: c.label, keywords: [...(c.keywords ?? []), ...(c.hint ? [c.hint] : [])] });
    const found = candidates.status === "done" && candidates.query === trimmed ? candidates.items : [];
    return [
      ...rankMatches(goTo, trimmed, text).slice(0, GO_TO_MATCHED).map(commandOption),
      ...rankMatches(jobs ?? [], trimmed, jobText).slice(0, JOBS_MATCHED).map((j) => jobOption(j, false)),
      ...rankMatches(actions, trimmed, text).map(commandOption),
      ...found.map<Option>((c) => ({
        id: `candidate:${c.id}`,
        group: "Candidates",
        label: c.name,
        detail: [c.email, c.job && (c.stage ? `${c.job} · ${c.stage}` : c.job)].filter(Boolean).join(" — ") || null,
        glyph: "person",
        initials: initialsOf(c.name),
        run: () => go(c.href),
      })),
      ...(canSearch
        ? [{
            id: "candidates:all",
            group: "Candidates",
            label: `Search all candidates for “${trimmed}”`,
            hint: "Candidates page",
            glyph: "list" as const,
            run: () => go(`/candidates?${new URLSearchParams({ q: trimmed })}`),
          }]
        : []),
    ];
  }, [mode, jobs, trimmed, commands, candidates, canSearch, go, runCommand]);

  const activeIndex = Math.max(0, options.findIndex((o) => o.id === activeId));
  const active = options[activeIndex];
  const optionId = (o: Option) => `${ids}-${o.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  useEffect(() => {
    if (!active || !list.current) return;
    list.current.querySelector<HTMLElement>(`[id="${CSS.escape(optionId(active))}"]`)?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  const searching = candidates.status === "loading";
  const candidateCount = candidates.status === "done" && candidates.query === trimmed ? candidates.items.length : null;
  useEffect(() => {
    const t = setTimeout(() => {
      const results = `${options.length} result${options.length === 1 ? "" : "s"}`;
      const people = candidateCount === null ? "" : `, ${candidateCount} candidate${candidateCount === 1 ? "" : "s"}`;
      setAnnouncement(searching ? `${results}. Searching candidates…` : `${results}${people}.`);
    }, 350);
    return () => clearTimeout(t);
  }, [options.length, candidateCount, searching]);

  function move(delta: number) {
    if (options.length === 0) return;
    const next = options[(activeIndex + delta + options.length) % options.length];
    setActiveId(next.id);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      active?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      stopEscape(e);
      if (mode === "pick-job") back();
      else onClose();
    } else if (e.key === "Backspace" && mode === "pick-job" && query === "") {
      e.preventDefault();
      back();
    }
  }

  function back() {
    setMode("commands");
    setQuery("");
    setActiveId(null);
    input.current?.focus();
  }

  const groups = useMemo(() => {
    const out: { name: string; options: Option[] }[] = [];
    for (const o of options) {
      const last = out[out.length - 1];
      if (last?.name === o.group) last.options.push(o);
      else out.push({ name: o.group, options: [o] });
    }
    return out;
  }, [options]);

  const listId = `${ids}-list`;
  const titleId = `${ids}-title`;
  const placeholder =
    mode === "pick-job" ? "Type to filter open jobs" : canSearch ? "Search candidates, jobs, pages, and actions" : "Search jobs, pages, and actions";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          stopEscape(e);
          if (mode === "pick-job") back();
          else onClose();
        }
      }}
      className="palette-panel flex max-h-[calc(100dvh-1.5rem)] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[0_24px_64px_#0006] sm:max-h-[min(72vh,560px)]"
    >
      <h2 id={titleId} className="sr-only">{mode === "pick-job" ? "Add a candidate: choose a job" : "Command palette"}</h2>
      {mode === "pick-job" && (
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2 text-xs text-[var(--muted)]">
          <button type="button" onClick={back} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium text-[var(--accent)] hover:bg-[var(--table-hover)]">
            <Glyph name="back" className="size-3.5" />
            Back
          </button>
          <span>Add a candidate: choose a job</span>
        </div>
      )}
      <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4">
        <Glyph name="search" className="size-[18px] shrink-0 text-[var(--muted)]" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active ? optionId(active) : undefined}
          aria-label={placeholder}
          aria-describedby={`${ids}-help`}
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveId(null);
          }}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className="h-14 min-w-0 flex-1 bg-transparent text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--muted)] focus-visible:outline-none"
        />
        {searching && <span aria-hidden="true" className="palette-spinner size-4 shrink-0 rounded-full border-2 border-[var(--border)] border-t-[var(--accent)]" />}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close command palette"
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--table-hover)] hover:text-[var(--text)]"
        >
          <Glyph name="close" className="size-4" />
        </button>
      </div>

      <div ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {groups.map((g) => (
          <div key={g.name} role="group" aria-labelledby={`${ids}-group-${g.name.replace(/\W/g, "")}`} className="pb-1">
            <div id={`${ids}-group-${g.name.replace(/\W/g, "")}`} role="presentation" className="px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
              {g.name}
            </div>
            {g.options.map((o) => {
              const selected = o.id === active?.id;
              return (
                <div
                  key={o.id}
                  id={optionId(o)}
                  role="option"
                  aria-selected={selected}
                  onMouseMove={() => !selected && setActiveId(o.id)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => o.run()}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm ${
                    selected ? "bg-[var(--table-hover)] shadow-[inset_2px_0_0_var(--accent)]" : ""
                  }`}
                >
                  {o.initials ? (
                    <span aria-hidden="true" className="avatar-initials flex size-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold">{o.initials}</span>
                  ) : (
                    <span aria-hidden="true" className={`flex size-7 shrink-0 items-center justify-center rounded-md border border-[var(--border)] ${selected ? "text-[var(--accent)]" : "text-[var(--muted)]"}`}>
                      <Glyph name={o.glyph} className="size-3.5" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{o.label}</span>
                    {o.detail && <span className="block truncate text-xs text-[var(--muted)]">{o.detail}</span>}
                  </span>
                  {o.hint && <span className="hidden shrink-0 text-xs text-[var(--muted)] sm:inline">{o.hint}</span>}
                  {selected && <span aria-hidden="true" className="hidden shrink-0 text-xs text-[var(--muted)] sm:inline">↵</span>}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {(options.length === 0 || searching || candidates.status === "error" || (mode === "pick-job" && (jobs === null || jobsError))) && (
        <div className="border-t border-[var(--border)] px-4 py-3 text-sm text-[var(--muted)]">
          {mode === "pick-job" && jobsError
            ? "Jobs couldn't be loaded. Close the palette and try again."
            : mode === "pick-job" && jobs === null
              ? "Loading jobs…"
              : candidates.status === "error"
                ? candidates.message
                : searching
                  ? "Searching candidates…"
                  : mode === "pick-job"
                    ? jobs?.length ? `No open jobs match “${trimmed}”.` : "There are no open jobs you can see."
                    : `Nothing matches “${trimmed}”.`}
        </div>
      )}

      <div id={`${ids}-help`} className="hidden items-center gap-4 border-t border-[var(--border)] bg-[var(--table-head)] px-4 py-2 text-[11px] text-[var(--muted)] sm:flex">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> to move</span>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> to open</span>
        <span className="flex items-center gap-1"><Kbd>Esc</Kbd> {mode === "pick-job" ? "to go back" : "to close"}</span>
        <button type="button" onClick={onShortcuts} className="ml-auto flex items-center gap-1 rounded px-1 hover:text-[var(--text)]">
          <Kbd>?</Kbd> All shortcuts
        </button>
        <span aria-hidden="true" className="flex items-center gap-1"><Kbd>{mac ? "⌘" : "Ctrl"}</Kbd><Kbd>K</Kbd></span>
      </div>

      <div role="status" aria-live="polite" className="sr-only">{announcement}</div>
      <form ref={signOut} action={logoutAction} hidden />
    </div>
  );
}

function ShortcutSheet({ onClose }: { onClose: () => void }) {
  const mac = useIsMac();
  const close = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useEffect(() => close.current?.focus(), []);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          stopEscape(e);
          onClose();
        }
      }}
      className="palette-panel w-full max-w-[560px] rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[0_24px_64px_#0006]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
        <h2 id={titleId} className="text-base font-semibold tracking-tight">Keyboard shortcuts</h2>
        <button
          ref={close}
          type="button"
          onClick={onClose}
          aria-label="Close keyboard shortcuts"
          className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--table-hover)] hover:text-[var(--text)]"
        >
          <Glyph name="close" className="size-4" />
        </button>
      </div>
      <div className="grid gap-x-8 gap-y-5 px-5 py-4 sm:grid-cols-2">
        {shortcutGroups(mac).map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{g.title}</h3>
            <dl className="space-y-2 text-sm">
              {g.shortcuts.map((s) => (
                <div key={s.description} className="flex items-center justify-between gap-3">
                  <dt className="min-w-0">{s.description}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {s.keys.map((combo, i) => (
                      <span key={combo.join("+")} className="flex items-center gap-1">
                        {i > 0 && <span className="text-xs text-[var(--muted)]">or</span>}
                        {combo.map((k) => <Kbd key={k}>{k}</Kbd>)}
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="border-t border-[var(--border)] px-5 py-3 text-xs text-[var(--muted)]">
        Single-key shortcuts like <Kbd>?</Kbd>, <Kbd>j</Kbd>, and <Kbd>k</Kbd> are ignored while you type in a field.
      </p>
    </div>
  );
}
