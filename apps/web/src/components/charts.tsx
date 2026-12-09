"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  OTHER_COLOR,
  SERIES_COLORS,
  arcPath,
  axisTickIndices,
  donutArcs,
  monotoneAreaPath,
  monotoneLinePath,
  niceTicks,
  roundedTopBarPath,
  spreadEndLabels,
} from "@/lib/charts";

/* Hand-built SVG & HTML charts with hover and keyboard tooltips. Text uses theme text tokens, never series colors. */

const SINGLE = "var(--accent)";
const SERIES_DASH = [undefined, "5 3", "2 2.5", "7 3 2 3", "4 2", "8 3", "3 3", "6 2 2 2"] as const;
const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1));

function useMeasuredWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = (w: number) => {
      const rounded = Math.max(220, Math.round(w));
      setWidth((prev) => (Math.abs(prev - rounded) >= 1 ? rounded : prev));
    };
    update(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      if (entries[0]) update(entries[0].contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function MarkerGlyph({
  cx,
  cy,
  r,
  color,
  shapeIndex = 0,
  shaped = false,
  strokeWidth = 1.75,
}: {
  cx: number;
  cy: number;
  r: number;
  color: string;
  shapeIndex?: number;
  shaped?: boolean;
  strokeWidth?: number;
}) {
  const kind = shaped ? shapeIndex % 4 : 0;
  if (kind === 1) {
    const d = r * 1.25;
    return (
      <polygon
        points={`${cx},${cy - d} ${cx + d},${cy} ${cx},${cy + d} ${cx - d},${cy}`}
        fill={color}
        stroke="var(--surface)"
        strokeWidth={strokeWidth}
      />
    );
  }
  if (kind === 2) {
    const s = r * 1.85;
    return (
      <rect
        x={cx - s / 2}
        y={cy - s / 2}
        width={s}
        height={s}
        rx={1}
        fill={color}
        stroke="var(--surface)"
        strokeWidth={strokeWidth}
      />
    );
  }
  if (kind === 3) {
    const d = r * 1.3;
    return (
      <polygon
        points={`${cx},${cy - d} ${cx + d},${cy + d * 0.85} ${cx - d},${cy + d * 0.85}`}
        fill={color}
        stroke="var(--surface)"
        strokeWidth={strokeWidth}
      />
    );
  }
  return <circle cx={cx} cy={cy} r={r} fill={color} stroke="var(--surface)" strokeWidth={strokeWidth} />;
}

function Swatch({ color, shapeIndex, shaped = false }: { color: string; shapeIndex?: number; shaped?: boolean }) {
  if (!shaped || shapeIndex === undefined) {
    return <span aria-hidden="true" className="inline-block size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />;
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0">
      <MarkerGlyph cx={6} cy={6} r={3.5} color={color} shapeIndex={shapeIndex} shaped strokeWidth={1} />
    </svg>
  );
}

function Tooltip({ x, y, children }: { x: number; y: number; children: React.ReactNode }) {
  if (typeof document === "undefined") return null;
  const half = 116;
  const clampedX = Math.max(half, Math.min(x, window.innerWidth - half));
  const clampedY = Math.max(56, y - 10);
  return createPortal(
    <div
      role="presentation"
      className="pointer-events-none fixed z-50 min-w-[9.5rem] -translate-x-1/2 -translate-y-full rounded-lg border px-3 py-2 text-xs shadow-lg"
      style={{
        left: clampedX,
        top: clampedY,
        maxWidth: "min(18rem, calc(100vw - 1rem))",
        background: "var(--surface)",
        borderColor: "var(--border)",
        color: "var(--text)",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

function Legend({
  items,
  shaped = false,
}: {
  items: { label: string; color: string; value?: string }[];
  shaped?: boolean;
}) {
  return (
    <ul className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-xs" aria-label="Legend">
      {items.map((item, i) => (
        <li key={item.label} className="flex min-w-0 max-w-full items-center gap-1.5">
          <Swatch color={item.color} shapeIndex={i} shaped={shaped && items.length > 1} />
          <span className="muted min-w-0 truncate" title={item.label}>{item.label}</span>
          {item.value !== undefined && <span className="shrink-0 font-medium tabular-nums">{item.value}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Horizontal bars, one series, ranked or in stage order. */
export function BarChart({ rows, unit = "" }: { rows: { label: string; value: number }[]; unit?: string }) {
  const [hover, setHover] = useState<{ row: number; x: number; y: number } | null>(null);
  if (rows.length === 0) return <p className="muted py-2 text-sm">No data for this period.</p>;
  const maxVal = Math.max(0, ...rows.map((r) => r.value));
  const max = maxVal > 0 ? Math.max(...niceTicks(maxVal)) : 1;
  const topValue = rows[0]?.value ?? 0;

  return (
    <div className="relative min-w-0">
      <ul className="space-y-1 text-[13px]" role="list">
        {rows.map((row, i) => {
          const active = hover?.row === i;
          const pctWidth = maxVal > 0 ? (row.value / max) * 100 : 0;
          return (
            <li
              key={row.label}
              tabIndex={0}
              aria-label={`${row.label}: ${fmt(row.value)}${unit}`}
              className="chart-motion grid grid-cols-[minmax(5.5rem,8.5rem)_minmax(4.5rem,1fr)_auto] items-center gap-3 rounded-md px-1.5 py-1 sm:grid-cols-[minmax(7.5rem,12rem)_1fr_auto]"
              style={{ background: active ? "var(--chart-hover)" : undefined }}
              onFocus={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setHover({ row: i, x: box.left + box.width / 2, y: box.top });
              }}
              onBlur={() => setHover(null)}
              onMouseMove={(e) => setHover({ row: i, x: e.clientX, y: e.currentTarget.getBoundingClientRect().top })}
              onMouseLeave={() => setHover(null)}
            >
              <span className="min-w-0 truncate font-normal" title={row.label}>
                {row.label}
              </span>
              <span
                className="block h-2.5 w-full overflow-hidden rounded-[4px]"
                style={{ background: "var(--chart-track)" }}
                aria-hidden="true"
              >
                <span
                  className="chart-motion block h-full rounded-[4px]"
                  style={{
                    width: `${pctWidth}%`,
                    minWidth: row.value > 0 ? 4 : 0,
                    background: SINGLE,
                    opacity: hover === null || active ? 1 : 0.55,
                  }}
                />
              </span>
              <span className="min-w-[3.25rem] text-right font-medium tabular-nums">
                {fmt(row.value)}
                {unit && <span className="muted font-normal">{unit}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {hover !== null && (
        <Tooltip x={hover.x} y={hover.y}>
          <div className="font-semibold [overflow-wrap:anywhere]">{rows[hover.row].label}</div>
          <div className="mt-1 flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5">
              <Swatch color={SINGLE} />
              <span className="muted">Value</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">
              {fmt(rows[hover.row].value)}
              {unit}
              {!unit && rows.length > 1 && topValue > 0 && hover.row > 0
                ? ` (${Math.round((rows[hover.row].value / topValue) * 100)}%)`
                : ""}
            </span>
          </div>
        </Tooltip>
      )}
    </div>
  );
}

/** Horizontal stacked bars: several series per row, with a legend. */
export function StackedBarChart({ rows, series }: { rows: { label: string; values: number[] }[]; series: string[] }) {
  const [hover, setHover] = useState<{ row: number; x: number; y: number } | null>(null);
  if (rows.length === 0) return <p className="muted py-2 text-sm">No data for this period.</p>;
  const max = Math.max(1, ...rows.map((r) => r.values.reduce((a, b) => a + b, 0)));
  const colors = series.map((_, i) => SERIES_COLORS[i]);

  return (
    <div className="relative min-w-0 space-y-3">
      <Legend items={series.map((label, i) => ({ label, color: colors[i] }))} />
      <ul className="space-y-1 text-[13px]">
        {rows.map((row, r) => {
          const total = row.values.reduce((a, b) => a + b, 0);
          const active = hover?.row === r;
          return (
            <li
              key={row.label}
              className="chart-motion grid grid-cols-[minmax(5.5rem,8.5rem)_minmax(4.5rem,1fr)_auto] items-center gap-3 rounded-md px-1.5 py-1 sm:grid-cols-[minmax(7.5rem,12rem)_1fr_auto]"
              style={{ background: active ? "var(--chart-hover)" : undefined }}
              tabIndex={0}
              aria-label={`${row.label}: ${series.map((name, i) => `${name} ${row.values[i]}`).join(", ")}`}
              onFocus={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setHover({ row: r, x: box.left + box.width / 2, y: box.top });
              }}
              onBlur={() => setHover(null)}
              onMouseMove={(e) => setHover({ row: r, x: e.clientX, y: e.currentTarget.getBoundingClientRect().top })}
              onMouseLeave={() => setHover(null)}
            >
              <span className="min-w-0 truncate" title={row.label}>
                {row.label}
              </span>
              <span
                className="block h-2.5 w-full overflow-hidden rounded-[4px]"
                style={{ background: "var(--chart-track)" }}
                aria-hidden="true"
              >
                {total > 0 && (
                  <span
                    className="chart-motion flex h-full gap-[1.5px] overflow-hidden rounded-[4px]"
                    style={{
                      width: `${(total / max) * 100}%`,
                      minWidth: 4,
                      background: "var(--surface)",
                      opacity: hover === null || active ? 1 : 0.55,
                    }}
                  >
                    {row.values.map((v, i) =>
                      v > 0 ? <span key={i} className="h-full min-w-[2px]" style={{ flex: v, background: colors[i] }} /> : null,
                    )}
                  </span>
                )}
              </span>
              <span className="min-w-[2.5rem] text-right font-medium tabular-nums">{total}</span>
            </li>
          );
        })}
      </ul>
      {hover !== null && (
        <Tooltip x={hover.x} y={hover.y}>
          <div className="flex items-baseline justify-between gap-4 font-semibold">
            <span className="min-w-0 [overflow-wrap:anywhere]">{rows[hover.row].label}</span>
            <span className="shrink-0 tabular-nums">{rows[hover.row].values.reduce((a, b) => a + b, 0)}</span>
          </div>
          <div className="mt-1 space-y-0.5">
            {series.map((s, i) => (
              <div key={s} className="flex items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Swatch color={colors[i]} />
                  <span className="muted min-w-0 [overflow-wrap:anywhere]">{s}</span>
                </span>
                <span className="shrink-0 font-medium tabular-nums">{rows[hover.row].values[i]}</span>
              </div>
            ))}
          </div>
        </Tooltip>
      )}
    </div>
  );
}

/** Donut for parts of a whole. Pass rows already folded to at most 8 slices. */
export function DonutChart({ rows, centerLabel }: { rows: { label: string; value: number }[]; centerLabel: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (rows.length === 0) return <p className="muted py-2 text-sm">No data for this period.</p>;
  const total = rows.reduce((a, r) => a + r.value, 0);
  const arcs = donutArcs(rows.map((r) => r.value));
  const nonZeroCount = arcs.filter((a) => a.share > 0).length;
  const color = (i: number) => (rows[i].label === "Other" ? OTHER_COLOR : SERIES_COLORS[i]);
  const pct = (v: number) => `${total > 0 ? Math.round((v / total) * 100) : 0}%`;
  const shown = hover;

  return (
    <div className="mx-auto grid min-w-0 max-w-lg grid-cols-1 items-center gap-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
      <svg
        viewBox="0 0 160 160"
        className="mx-auto size-40 shrink-0 sm:mx-0 sm:size-44"
        role="img"
        aria-label={rows.map((r) => `${r.label} ${r.value} (${pct(r.value)})`).join(", ")}
      >
        {arcs.map((a, i) =>
          a.share > 0 ? (
            <path
              key={rows[i].label}
              d={arcPath(80, 80, shown === i ? 74 : 71, 49, a.start, a.end)}
              fill={color(i)}
              stroke="var(--surface)"
              strokeWidth={nonZeroCount > 1 ? 1.5 : 0}
              className="chart-motion cursor-pointer"
              style={{ opacity: shown === null || shown === i ? 1 : 0.42 }}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <title>{`${rows[i].label}: ${rows[i].value} (${pct(rows[i].value)})`}</title>
            </path>
          ) : null,
        )}
        <text x="80" y="79" textAnchor="middle" className="fill-current text-[20px] font-semibold tabular-nums">
          {shown === null ? total.toLocaleString() : rows[shown].value.toLocaleString()}
        </text>
        <text x="80" y="96" textAnchor="middle" className="text-[10px]" fill="var(--muted)">
          {shown === null ? centerLabel : pct(rows[shown].value)}
        </text>
      </svg>
      <ul className="min-w-0 space-y-1 text-[13px]" aria-label="Legend">
        {rows.map((r, i) => {
          const active = shown === i;
          return (
            <li
              key={r.label}
              tabIndex={0}
              aria-label={`${r.label}: ${r.value} (${pct(r.value)})`}
              className="chart-motion flex min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5"
              style={{ background: active ? "var(--chart-hover)" : undefined }}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <Swatch color={color(i)} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{r.label}</span>
              <span className="shrink-0 font-medium tabular-nums">{r.value.toLocaleString()}</span>
              <span className="muted w-10 shrink-0 text-right text-xs tabular-nums">{pct(r.value)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Line chart over ordered labels (e.g. months). One y-axis; several series share it. */
export function LineChart({
  labels,
  series,
  height = 200,
  width = 520,
  color,
  unit = "",
}: {
  labels: string[];
  series: { name: string; values: number[] }[];
  height?: number;
  /** Initial / fallback drawing width before ResizeObserver measures the container. */
  width?: number;
  /** One series only: its color (defaults to the first categorical slot). */
  color?: string;
  unit?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [tooltip, setTooltip] = useState<{ x: number; y: number } | null>(null);
  const id = useId().replace(/:/g, "");
  const { ref, width: W } = useMeasuredWidth(width);

  if (labels.length === 0 || series.length === 0) {
    return <p className="muted py-2 text-sm">No data for this period.</p>;
  }

  const H = height;
  const multi = series.length > 1;
  const stroke = (i: number) => (!multi && color ? color : SERIES_COLORS[i % SERIES_COLORS.length]);
  const allValues = series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.max(1, ...allValues), 3);
  const top = ticks[ticks.length - 1];

  const lastIdx = labels.length - 1;
  const endTexts = series.map((s) => `${fmt(s.values[lastIdx] ?? 0)}${unit}`);
  const maxEndChars = Math.max(2, ...endTexts.map((t) => t.length));
  const maxTickChars = Math.max(1, String(top).length);

  const pad = {
    l: Math.max(28, maxTickChars * 7 + 12),
    r: Math.max(30, Math.ceil(maxEndChars * 6.8) + 14),
    t: 12,
    b: 26,
  };
  const plotW = Math.max(60, W - pad.l - pad.r);
  const plotH = Math.max(60, H - pad.t - pad.b);

  const x = (i: number) => pad.l + (labels.length === 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
  const y = (v: number) => pad.t + (1 - Math.max(0, v) / top) * plotH;

  const tickIndices = axisTickIndices(labels.length, Math.max(3, Math.floor(plotW / 64) + 1));
  const rawEndYs = series.map((s) => y(s.values[lastIdx] ?? 0));
  const endLabelYs = spreadEndLabels(rawEndYs, 13, pad.t + 4, H - pad.b - 2);

  const anchorTooltipAt = (idx: number, svgEl: SVGSVGElement) => {
    const box = svgEl.getBoundingClientRect();
    const minPlotY = Math.min(...series.map((s) => y(s.values[idx] ?? 0)));
    setHover(idx);
    setTooltip({
      x: box.left + (x(idx) / W) * box.width,
      y: box.top + (minPlotY / H) * box.height,
    });
  };

  const shortTick = (s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s);

  return (
    <div ref={wrapRefFix(ref)} className="relative min-w-0 w-full space-y-2.5 overflow-hidden">
      {multi && (
        <Legend
          shaped
          items={series.map((s, i) => ({
            label: s.name,
            color: stroke(i),
            value: `${fmt(s.values[lastIdx] ?? 0)}${unit}`,
          }))}
        />
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        className="block w-full select-none rounded-md"
        role="img"
        aria-labelledby={hover === null ? `${id}-desc` : undefined}
        aria-label={
          hover === null
            ? undefined
            : `${labels[hover]}: ${series.map((s) => `${s.name} ${fmt(s.values[hover] ?? 0)}${unit}`).join(", ")}`
        }
        tabIndex={0}
        onFocus={(e) => anchorTooltipAt(lastIdx, e.currentTarget)}
        onBlur={() => {
          setHover(null);
          setTooltip(null);
        }}
        onKeyDown={(e) => {
          let next: number | null = null;
          if (e.key === "ArrowLeft") next = Math.max(0, (hover ?? lastIdx) - 1);
          else if (e.key === "ArrowRight") next = Math.min(lastIdx, (hover ?? 0) + 1);
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = lastIdx;
          else if (e.key === "Escape") {
            setHover(null);
            setTooltip(null);
            return;
          }
          if (next === null) return;
          e.preventDefault();
          anchorTooltipAt(next, e.currentTarget);
        }}
        onMouseLeave={() => {
          setHover(null);
          setTooltip(null);
        }}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / Math.max(1, box.width)) * W;
          const step = labels.length > 1 ? plotW / (labels.length - 1) : 1;
          const idx = Math.max(0, Math.min(lastIdx, Math.round((px - pad.l) / step)));
          anchorTooltipAt(idx, e.currentTarget);
        }}
      >
        <desc id={`${id}-desc`}>
          {series.map((s) => `${s.name} (${labels[0]} to ${labels[lastIdx]}): ${s.values.join(", ")}`).join(". ")}
        </desc>
        <defs>
          {series.map((_, si) => (
            <linearGradient key={si} id={`${id}-area-${si}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke(si)} stopOpacity={multi ? 0.08 : 0.16} />
              <stop offset="100%" stopColor={stroke(si)} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>

        {/* Horizontal reference hairlines + solid baseline */}
        {ticks.map((t) => {
          const ty = y(t);
          const isZero = t === 0;
          return (
            <g key={t}>
              <line
                x1={pad.l}
                x2={W - pad.r}
                y1={ty}
                y2={ty}
                stroke={isZero ? "var(--border)" : "var(--chart-grid)"}
                strokeWidth={1}
                strokeDasharray={isZero ? undefined : "2 3"}
                vectorEffect="non-scaling-stroke"
              />
              <text x={pad.l - 8} y={ty + 3.5} textAnchor="end" className="text-[11px] tabular-nums" fill="var(--muted)">
                {fmt(t)}
              </text>
            </g>
          );
        })}

        {/* Non-colliding X-axis labels */}
        {tickIndices.map((idx) => {
          const anchor =
            labels.length === 1 ? "middle" : idx === 0 ? "start" : idx === lastIdx ? "end" : "middle";
          return (
            <text
              key={`${idx}-${labels[idx]}`}
              x={x(idx)}
              y={H - 6}
              textAnchor={anchor}
              className="text-[11px] tabular-nums"
              fill="var(--muted)"
            >
              {shortTick(labels[idx])}
            </text>
          );
        })}

        {/* Active vertical guide */}
        {hover !== null && (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={pad.t}
            y2={H - pad.b}
            stroke="var(--border)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}

        {/* Area fills first, then crisp strokes and markers */}
        {series.map((s, si) => {
          const pts = s.values.map((v, i) => ({ x: x(i), y: y(v) }));
          const area = monotoneAreaPath(pts, y(0));
          return area ? <path key={`area-${s.name}`} d={area} fill={`url(#${id}-area-${si})`} /> : null;
        })}

        {series.map((s, si) => {
          const pts = s.values.map((v, i) => ({ x: x(i), y: y(v) }));
          const line = monotoneLinePath(pts);
          const endPt = pts[lastIdx];
          const activePt = hover !== null ? pts[hover] : null;
          return (
            <g key={s.name}>
              {pts.length >= 2 && (
                <path
                  d={line}
                  fill="none"
                  stroke={stroke(si)}
                  strokeWidth={1.75}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  strokeDasharray={multi ? SERIES_DASH[si % SERIES_DASH.length] : undefined}
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {endPt && hover !== lastIdx && (
                <MarkerGlyph
                  cx={endPt.x}
                  cy={endPt.y}
                  r={labels.length === 1 ? 3.5 : 2.5}
                  color={stroke(si)}
                  shapeIndex={si}
                  shaped={multi}
                  strokeWidth={1.5}
                />
              )}
              {endPt && (
                <text
                  x={endPt.x + 7}
                  y={endLabelYs[si] + 3.5}
                  textAnchor="start"
                  className="text-[11px] font-medium tabular-nums"
                  fill="var(--text)"
                >
                  {endTexts[si]}
                </text>
              )}
              {activePt && (
                <g>
                  <circle cx={activePt.x} cy={activePt.y} r={6.5} fill={stroke(si)} opacity={0.18} />
                  <MarkerGlyph
                    cx={activePt.x}
                    cy={activePt.y}
                    r={3.5}
                    color={stroke(si)}
                    shapeIndex={si}
                    shaped={multi}
                    strokeWidth={2}
                  />
                </g>
              )}
            </g>
          );
        })}
      </svg>

      {hover !== null && tooltip && (
        <Tooltip x={tooltip.x} y={tooltip.y}>
          <div className="font-semibold [overflow-wrap:anywhere]">{labels[hover]}</div>
          <div className="mt-1 space-y-0.5">
            {series.map((s, i) => (
              <div key={s.name} className="flex items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Swatch color={stroke(i)} shapeIndex={i} shaped={multi} />
                  <span className="muted min-w-0 [overflow-wrap:anywhere]">{s.name}</span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {fmt(s.values[hover] ?? 0)}
                  {unit}
                </span>
              </div>
            ))}
          </div>
        </Tooltip>
      )}
    </div>
  );
}

function wrapRefFix(ref: React.RefObject<HTMLDivElement | null>) {
  return ref;
}

/** Graph / table switch for a report section. Remembers the choice per section in this browser. */
export function ChartToggle({ id, graph, table }: { id: string; graph: React.ReactNode; table: React.ReactNode }) {
  const [mode, setMode] = useState<"graph" | "table">("graph");
  const key = `pennyats:report-view:${id}`;
  useEffect(() => {
    try {
      if (localStorage.getItem(key) === "table") setMode("table");
    } catch {
      /* Storage is optional. */
    }
  }, [key]);
  const pick = (next: "graph" | "table") => {
    setMode(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* Storage is optional. */
    }
  };
  const icon = (which: "graph" | "table") => (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {which === "graph" ? (
        <path d="M4 19V5M4 19h16M8 15l3.5-4 3 2.5L19 8" />
      ) : (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18M3 15h18M9 4v16" />
        </>
      )}
    </svg>
  );
  return (
    <div>
      <div
        role="group"
        aria-label="View as"
        className="absolute right-5 top-4 flex overflow-hidden rounded-lg border p-0.5 sm:right-6 sm:top-5"
        style={{ borderColor: "var(--border)", background: "var(--bg)" }}
      >
        {(["graph", "table"] as const).map((which) => {
          const active = mode === which;
          return (
            <button
              key={which}
              type="button"
              aria-pressed={active}
              aria-label={which === "graph" ? "Show graph" : "Show table"}
              title={which === "graph" ? "Graph" : "Table"}
              onClick={() => pick(which)}
              className="chart-motion flex size-7 items-center justify-center rounded-[6px]"
              style={{
                background: active ? "var(--surface)" : "transparent",
                color: active ? "var(--accent)" : "var(--muted)",
                boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.06)" : undefined,
              }}
            >
              {icon(which)}
            </button>
          );
        })}
      </div>
      {mode === "graph" ? graph : table}
    </div>
  );
}

/** Vertical stacked columns over ordered labels (e.g. hires per month by department). */
export function ColumnChart({
  labels,
  series,
  height = 220,
  width = 640,
}: {
  labels: string[];
  series: { name: string; values: number[] }[];
  height?: number;
  width?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [tooltip, setTooltip] = useState<{ x: number; y: number } | null>(null);
  const id = useId().replace(/:/g, "");
  const { ref, width: W } = useMeasuredWidth(width);

  if (labels.length === 0 || series.length === 0) {
    return <p className="muted py-2 text-sm">No data for this period.</p>;
  }

  const H = height;
  const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const ticks = niceTicks(Math.max(1, ...totals), 3);
  const top = ticks[ticks.length - 1];
  const maxTickChars = Math.max(1, String(top).length);
  const pad = { l: Math.max(28, maxTickChars * 7 + 12), r: 10, t: 18, b: 26 };
  const plotW = Math.max(80, W - pad.l - pad.r);
  const plotH = Math.max(60, H - pad.t - pad.b);

  const band = plotW / labels.length;
  const barW = Math.max(6, Math.min(32, band * 0.56));
  const y = (v: number) => pad.t + (1 - Math.max(0, v) / top) * plotH;
  const color = (i: number) => (series[i].name === "Other" ? OTHER_COLOR : SERIES_COLORS[i % SERIES_COLORS.length]);
  const tickSet = new Set(axisTickIndices(labels.length, Math.max(3, Math.floor(plotW / 54))));
  const lastIdx = labels.length - 1;

  const anchorAt = (idx: number, svgEl: SVGSVGElement) => {
    const box = svgEl.getBoundingClientRect();
    const cx = pad.l + band * idx + band / 2;
    const barTop = totals[idx] > 0 ? y(totals[idx]) : y(0) - 12;
    setHover(idx);
    setTooltip({
      x: box.left + (cx / W) * box.width,
      y: box.top + (barTop / H) * box.height,
    });
  };

  const shortColTick = (s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s);

  return (
    <div ref={ref} className="relative min-w-0 w-full space-y-3 overflow-hidden">
      <Legend
        items={series.map((s, i) => ({
          label: s.name,
          color: color(i),
          value: String(s.values.reduce((a, b) => a + b, 0)),
        }))}
      />
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        className="block w-full select-none rounded-md"
        role="img"
        aria-labelledby={hover === null ? `${id}-desc` : undefined}
        aria-label={
          hover === null
            ? undefined
            : `${labels[hover]}: total ${totals[hover]}${
                totals[hover] > 0
                  ? ` (${series
                      .filter((s) => (s.values[hover] ?? 0) > 0)
                      .map((s) => `${s.name} ${s.values[hover]}`)
                      .join(", ")})`
                  : ""
              }`
        }
        tabIndex={0}
        onFocus={(e) => {
          const lastNonZero = totals.findLastIndex((t) => t > 0);
          anchorAt(lastNonZero >= 0 ? lastNonZero : lastIdx, e.currentTarget);
        }}
        onBlur={() => {
          setHover(null);
          setTooltip(null);
        }}
        onKeyDown={(e) => {
          let next: number | null = null;
          if (e.key === "ArrowLeft") next = Math.max(0, (hover ?? lastIdx) - 1);
          else if (e.key === "ArrowRight") next = Math.min(lastIdx, (hover ?? 0) + 1);
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = lastIdx;
          else if (e.key === "Escape") {
            setHover(null);
            setTooltip(null);
            return;
          }
          if (next === null) return;
          e.preventDefault();
          anchorAt(next, e.currentTarget);
        }}
        onMouseLeave={() => {
          setHover(null);
          setTooltip(null);
        }}
      >
        <desc id={`${id}-desc`}>
          {labels.map((l, i) => `${l}: ${totals[i]}`).join(", ")}
        </desc>

        {ticks.map((t) => {
          const ty = y(t);
          const isZero = t === 0;
          return (
            <g key={t}>
              <line
                x1={pad.l}
                x2={W - pad.r}
                y1={ty}
                y2={ty}
                stroke={isZero ? "var(--border)" : "var(--chart-grid)"}
                strokeWidth={1}
                strokeDasharray={isZero ? undefined : "2 3"}
                vectorEffect="non-scaling-stroke"
              />
              <text x={pad.l - 8} y={ty + 3.5} textAnchor="end" className="text-[11px] tabular-nums" fill="var(--muted)">
                {fmt(t)}
              </text>
            </g>
          );
        })}

        {labels.map((label, i) => {
          const cx = pad.l + band * i + band / 2;
          const nonZeroSeries = series
            .map((s, si) => ({ name: s.name, value: s.values[i] ?? 0, si }))
            .filter((item) => item.value > 0);
          let acc = 0;
          const active = hover === i;
          return (
            <g
              key={label}
              onMouseMove={(e) => {
                const svgEl = e.currentTarget.ownerSVGElement;
                if (svgEl) anchorAt(i, svgEl);
              }}
            >
              <rect
                x={cx - band / 2 + 1}
                y={pad.t}
                width={Math.max(2, band - 2)}
                height={plotH}
                rx={4}
                fill={active ? "var(--chart-hover)" : "transparent"}
                className="chart-motion"
              />
              {nonZeroSeries.map((seg, idx) => {
                const yBottom = y(acc);
                acc += seg.value;
                const yTop = y(acc);
                const isTop = idx === nonZeroSeries.length - 1;
                const gapBottom = idx > 0 ? 1.5 : 0;
                const segHeight = Math.max(1.5, yBottom - gapBottom - yTop);
                const d = roundedTopBarPath(cx - barW / 2, yTop, barW, segHeight, isTop ? 4 : 0);
                return (
                  <path
                    key={seg.name}
                    d={d}
                    fill={color(seg.si)}
                    className="chart-motion"
                    style={{ opacity: hover === null || active ? 1 : 0.6 }}
                  />
                );
              })}
              {totals[i] > 0 && (
                <text
                  x={cx}
                  y={y(totals[i]) - 5}
                  textAnchor="middle"
                  className="text-[11px] font-medium tabular-nums"
                  fill={active ? "var(--text)" : "var(--muted)"}
                >
                  {totals[i]}
                </text>
              )}
              {tickSet.has(i) && (
                <text x={cx} y={H - 6} textAnchor="middle" className="text-[11px] tabular-nums" fill="var(--muted)">
                  {shortColTick(label)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {hover !== null && tooltip && (
        <Tooltip x={tooltip.x} y={tooltip.y}>
          <div className="flex items-baseline justify-between gap-4 font-semibold">
            <span className="min-w-0 [overflow-wrap:anywhere]">{labels[hover]}</span>
            <span className="shrink-0 tabular-nums">{totals[hover]}</span>
          </div>
          {totals[hover] === 0 ? (
            <div className="muted mt-0.5">No hires recorded</div>
          ) : (
            <div className="mt-1 space-y-0.5">
              {series.map((s, i) =>
                (s.values[hover] ?? 0) > 0 ? (
                  <div key={s.name} className="flex items-center justify-between gap-4">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Swatch color={color(i)} />
                      <span className="muted min-w-0 [overflow-wrap:anywhere]">{s.name}</span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">{s.values[hover]}</span>
                  </div>
                ) : null,
              )}
            </div>
          )}
        </Tooltip>
      )}
    </div>
  );
}
