"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { markTourSeenAction } from "@/app/(app)/onboarding-actions";
import { tourStepsFor, type TourStep, type TourVariant } from "@/lib/product-tour";

type Rect = { top: number; left: number; width: number; height: number };

const SEEN_KEY = "pennyats:tour-seen";

function readRect(selector: string | undefined): Rect | null {
  if (!selector || typeof document === "undefined") return null;
  const el = document.querySelector(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 && r.height < 2) return null;
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

type ViewBox = { left: number; top: number; width: number; height: number };

/**
 * The part of the page the person can actually see. When they pinch-zoom, `position: fixed` stays
 * pinned to the layout viewport, so an overlay sized with inset-0 can end up off screen and its
 * buttons unreachable. Tracking the visual viewport keeps the tour on screen at any zoom.
 */
function useViewBox(active: boolean): ViewBox | null {
  const [box, setBox] = useState<ViewBox | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) {
      setBox(null);
      return;
    }
    const update = () =>
      setBox((prev) => {
        const next = { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height };
        return prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height
          ? prev
          : next;
      });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [active]);
  return box;
}

function withSampleJob(steps: readonly TourStep[], sampleJobId: string | null): TourStep[] {
  return steps.map((step) => {
    if (step.id !== "pipeline" || !sampleJobId) return step;
    return { ...step, href: `/jobs/${sampleJobId}?view=board` };
  });
}

function pathMatches(href: string | undefined, pathname: string): boolean {
  if (!href) return true;
  return pathname === href.split("?")[0];
}

function needsBoardView(href: string | undefined): boolean {
  return Boolean(href?.includes("view=board"));
}

/**
 * Accessible first-sign-in tour. Focus stays in the popover; Escape / Skip / Done finish it.
 * Respects prefers-reduced-motion (no spotlight motion). Hand-built instead of driver.js so
 * self-hosted installs do not load a third-party tour script (#146).
 */
export function ProductTour({
  variant,
  autoStart,
  sampleJobId,
}: {
  variant: TourVariant;
  autoStart: boolean;
  sampleJobId: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const replay = searchParams.get("tour") === "1";
  const steps = useMemo(() => withSampleJob(tourStepsFor(variant), sampleJobId), [variant, sampleJobId]);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const finishing = useRef(false);
  const navigatedFor = useRef<string | null>(null);

  const view = useViewBox(open);

  const step = steps[index]!;
  const stepId = step.id;
  const stepHref = step.href;
  const stepSelector = step.selector;

  const finish = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    // Session flag so a soft navigation or failed action does not reopen the tour this tab.
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      /* Storage is optional. */
    }
    setOpen(false);
    try {
      await markTourSeenAction();
    } catch (err) {
      console.error("Could not save tour progress:", err);
    } finally {
      finishing.current = false;
    }
    if (replay) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("tour");
      const q = params.toString();
      router.replace(q ? `${pathname}?${q}` : pathname);
    } else {
      router.refresh();
    }
  }, [pathname, replay, router, searchParams]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    let seenLocally = false;
    try {
      seenLocally = sessionStorage.getItem(SEEN_KEY) === "1";
    } catch {
      /* ignore */
    }
    if (replay) {
      try {
        sessionStorage.removeItem(SEEN_KEY);
      } catch {
        /* ignore */
      }
      setOpen(true);
      setIndex(0);
      navigatedFor.current = null;
      return;
    }
    if (autoStart && !seenLocally) {
      setOpen(true);
      setIndex(0);
      navigatedFor.current = null;
    }
  }, [autoStart, replay]);

  useEffect(() => {
    if (!open || !stepHref) return;
    const onPath = pathMatches(stepHref, pathname);
    const boardOk = !needsBoardView(stepHref) || searchParams.get("view") === "board";
    if (onPath && boardOk) {
      navigatedFor.current = stepId;
      return;
    }
    if (navigatedFor.current === stepId) return;
    navigatedFor.current = stepId;
    const join = stepHref.includes("?") ? "&" : "?";
    router.push(replay ? `${stepHref}${join}tour=1` : stepHref);
  }, [open, stepId, stepHref, pathname, router, replay, searchParams]);

  useLayoutEffect(() => {
    if (!open) {
      setRect(null);
      return;
    }
    const measure = () => {
      const next = readRect(stepSelector);
      setRect((prev) => (sameRect(prev, next) ? prev : next));
    };
    measure();
    const id = window.setInterval(measure, 200);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, stepId, stepSelector, pathname]);

  useEffect(() => {
    if (!open) return;
    dialogRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [open, index]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        void finish();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (index < steps.length - 1) setIndex((i) => i + 1);
        else void finish();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (index > 0) setIndex((i) => i - 1);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, index, steps.length, finish]);

  if (!open) return null;

  const pad = 6;
  // The overlay sits at the visible area's corner; element rects are measured from the layout viewport.
  const offX = view?.left ?? 0;
  const offY = view?.top ?? 0;
  const highlight = rect
    ? {
        top: Math.max(0, rect.top - offY - pad),
        left: Math.max(0, rect.left - offX - pad),
        width: rect.width + pad * 2,
        height: rect.height + pad * 2,
      }
    : null;

  // Positions below are relative to the visible area (`view`), which equals the window unless zoomed.
  const areaW = view?.width ?? window.innerWidth;
  const areaH = view?.height ?? window.innerHeight;
  const popoverW = Math.min(areaW - 24, rect ? 320 : 352);

  // On a phone the spotlighted element is usually hidden or tiny, so the card always sits in the middle.
  const popoverStyle: React.CSSProperties = highlight && areaW >= 640
    ? {
        position: "absolute",
        top: Math.max(12, Math.min(highlight.top + highlight.height + 12, areaH - 220)),
        left: Math.max(12, Math.min(highlight.left, areaW - popoverW - 12)),
        width: popoverW,
        maxHeight: areaH - 24,
        overflowY: "auto",
        zIndex: 60,
      }
    : {
        position: "absolute",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: popoverW,
        maxHeight: areaH - 24,
        overflowY: "auto",
        zIndex: 60,
      };

  const last = index === steps.length - 1;

  return (
    <div
      className="fixed z-50 overflow-hidden"
      style={view ? { left: view.left, top: view.top, width: view.width, height: view.height } : { inset: 0 }}
      data-testid="product-tour"
      role="presentation"
    >
      <div className="absolute inset-0 bg-black/45" aria-hidden="true" onClick={() => void finish()} />
      {highlight && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-lg ring-2 ring-white"
          style={{
            top: highlight.top,
            left: highlight.left,
            width: highlight.width,
            height: highlight.height,
            boxShadow: "0 0 0 9999px rgba(0,0,0,0.45)",
            transition: reducedMotion ? undefined : "top 150ms ease, left 150ms ease, width 150ms ease, height 150ms ease",
            zIndex: 55,
          }}
        />
      )}

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)] shadow-xl"
        style={popoverStyle}
      >
        <p className="muted text-xs tabular-nums">
          Step {index + 1} of {steps.length}
        </p>
        <h2 id={titleId} className="mt-1 text-base font-semibold tracking-tight">
          {step.title}
        </h2>
        <p id={bodyId} className="mt-2 text-sm leading-relaxed">
          {step.body}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => void finish()} data-testid="tour-skip">
            Skip
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={index === 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            data-testid="tour-back"
          >
            Back
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (last) void finish();
              else setIndex((i) => i + 1);
            }}
            data-testid="tour-next"
          >
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
