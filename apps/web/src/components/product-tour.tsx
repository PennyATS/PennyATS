"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { markTourSeenAction } from "@/app/(app)/onboarding-actions";
import { tourStepsFor, type TourStep, type TourVariant } from "@/lib/product-tour";

type Rect = { top: number; left: number; width: number; height: number };

function readRect(selector: string | undefined): Rect | null {
  if (!selector || typeof document === "undefined") return null;
  const el = document.querySelector(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 && r.height < 2) return null;
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

function withSampleJob(steps: readonly TourStep[], sampleJobId: string | null): TourStep[] {
  return steps.map((step) => {
    if (step.id !== "pipeline" || !sampleJobId) return { ...step };
    return { ...step, href: `/jobs/${sampleJobId}?view=board` };
  });
}

function pathMatches(href: string | undefined, pathname: string): boolean {
  if (!href) return true;
  const path = href.split("?")[0]!;
  return pathname === path;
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
  const steps = withSampleJob(tourStepsFor(variant), sampleJobId);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const finishing = useRef(false);

  const step = steps[index]!;

  const finish = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    setOpen(false);
    try {
      await markTourSeenAction();
    } finally {
      finishing.current = false;
    }
    if (replay) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("tour");
      const q = params.toString();
      router.replace(q ? `${pathname}?${q}` : pathname);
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
    if (autoStart || replay) {
      setOpen(true);
      setIndex(0);
    }
  }, [autoStart, replay]);

  useEffect(() => {
    if (!open || !step.href) return;
    const onPath = pathMatches(step.href, pathname);
    const boardOk = !needsBoardView(step.href) || searchParams.get("view") === "board";
    if (onPath && boardOk) return;
    const join = step.href.includes("?") ? "&" : "?";
    router.push(replay ? `${step.href}${join}tour=1` : step.href);
  }, [open, step, pathname, router, replay, searchParams]);

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => setRect(readRect(step.selector));
    measure();
    const id = window.setInterval(measure, 200);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, step, pathname]);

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
  const highlight = rect
    ? {
        top: Math.max(0, rect.top - pad),
        left: Math.max(0, rect.left - pad),
        width: rect.width + pad * 2,
        height: rect.height + pad * 2,
      }
    : null;

  const popoverStyle: React.CSSProperties = highlight
    ? {
        position: "fixed",
        top: Math.min(highlight.top + highlight.height + 12, window.innerHeight - 220),
        left: Math.min(Math.max(12, highlight.left), window.innerWidth - 340),
        width: "min(20rem, calc(100vw - 1.5rem))",
        zIndex: 60,
      }
    : {
        position: "fixed",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: "min(22rem, calc(100vw - 1.5rem))",
        zIndex: 60,
      };

  const last = index === steps.length - 1;

  return (
    <div className="fixed inset-0 z-50" data-testid="product-tour" role="presentation">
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
