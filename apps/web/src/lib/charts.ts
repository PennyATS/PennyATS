/** Chart math, kept pure so it can be tested. Rendering is in components/charts.tsx. */

/**
 * Categorical colors in fixed order (validated for color-vision deficiency on a light
 * surface). Series take slots in order and are never cycled: past 8, fold into "Other".
 */
export const SERIES_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"] as const;
export const OTHER_COLOR = "#a3a29c";

/** Round axis maximum and tick values: 0, step, 2·step… covering `max`. */
export function niceTicks(max: number, target = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const ticks: number[] = [];
  for (let v = 0; v < max + step * 1e-9; v += step) ticks.push(Number(v.toFixed(10)));
  if (ticks[ticks.length - 1] < max) ticks.push(Number((ticks[ticks.length - 1] + step).toFixed(10)));
  return ticks;
}

/** Keep the biggest `keep` slices and sum the rest into "Other" (only when there's more than one left over). */
export function foldOther<T extends { label: string; value: number }>(rows: T[], keep = 7): { label: string; value: number }[] {
  const sorted = [...rows].filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (sorted.length <= keep + 1) return sorted.map(({ label, value }) => ({ label, value }));
  const head = sorted.slice(0, keep).map(({ label, value }) => ({ label, value }));
  return [...head, { label: "Other", value: sorted.slice(keep).reduce((sum, r) => sum + r.value, 0) }];
}

export type Arc = { start: number; end: number; share: number };

/** Angles (radians, clockwise from 12 o'clock) for each value's slice. */
export function donutArcs(values: number[]): Arc[] {
  const total = values.reduce((a, b) => a + Math.max(0, b), 0);
  if (total === 0) return values.map(() => ({ start: 0, end: 0, share: 0 }));
  let at = 0;
  return values.map((v) => {
    const share = Math.max(0, v) / total;
    const arc = { start: at, end: at + share * 2 * Math.PI, share };
    at = arc.end;
    return arc;
  });
}

/** SVG path for a donut slice centered at (cx, cy). */
export function arcPath(cx: number, cy: number, outer: number, inner: number, start: number, end: number): string {
  // A full circle can't be one arc; nudge it just short.
  const sweep = Math.min(end - start, 2 * Math.PI - 1e-4);
  const e = start + sweep;
  const pt = (r: number, a: number) => `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`;
  const large = sweep > Math.PI ? 1 : 0;
  return `M ${pt(outer, start)} A ${outer} ${outer} 0 ${large} 1 ${pt(outer, e)} L ${pt(inner, e)} A ${inner} ${inner} 0 ${large} 0 ${pt(inner, start)} Z`;
}

export type Point = { x: number; y: number };

const coord = (n: number) => Number(n.toFixed(2));

/**
 * Fritsch–Carlson monotone cubic Hermite path through ordered `(x, y)` points.
 * Preserves local extrema and flat runs without overshooting zero or peaks.
 */
export function monotoneLinePath(points: readonly Point[]): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M ${coord(points[0].x)} ${coord(points[0].y)}`;
  if (n === 2) return `M ${coord(points[0].x)} ${coord(points[0].y)} L ${coord(points[1].x)} ${coord(points[1].y)}`;

  const dx: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const h = points[i + 1].x - points[i].x;
    dx.push(h);
    d.push(h > 0 ? (points[i + 1].y - points[i].y) / h : 0);
  }

  const m = new Array<number>(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (d[i - 1] === 0 || d[i] === 0 || d[i - 1] > 0 !== d[i] > 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const hypot = Math.hypot(a, b);
    if (hypot > 3) {
      const scale = 3 / hypot;
      m[i] = scale * a * d[i];
      m[i + 1] = scale * b * d[i];
    }
  }

  let path = `M ${coord(points[0].x)} ${coord(points[0].y)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i] / 3;
    const cx1 = coord(points[i].x + h);
    const cy1 = coord(points[i].y + m[i] * h);
    const cx2 = coord(points[i + 1].x - h);
    const cy2 = coord(points[i + 1].y - m[i + 1] * h);
    path += ` C ${cx1} ${cy1}, ${cx2} ${cy2}, ${coord(points[i + 1].x)} ${coord(points[i + 1].y)}`;
  }
  return path;
}

/** Closed area path beneath `points` down to `baselineY`. */
export function monotoneAreaPath(points: readonly Point[], baselineY: number): string {
  if (points.length < 2) return "";
  const base = coord(baselineY);
  return `${monotoneLinePath(points)} L ${coord(points[points.length - 1].x)} ${base} L ${coord(points[0].x)} ${base} Z`;
}

/**
 * Evenly spaced X-axis label indices in `[0, count - 1]`, always ending on `count - 1`
 * without crowding the penultimate tick against the final label.
 */
export function axisTickIndices(count: number, maxTicks = 6): number[] {
  if (count <= 0) return [];
  const cap = Math.max(2, Math.floor(maxTicks));
  if (count <= cap) return Array.from({ length: count }, (_, i) => i);
  const step = Math.ceil((count - 1) / (cap - 1));
  const out: number[] = [];
  for (let i = 0; i < count; i += step) out.push(i);
  const last = count - 1;
  if (out[out.length - 1] !== last) {
    if (last - out[out.length - 1] < Math.ceil(step * 0.65)) out[out.length - 1] = last;
    else out.push(last);
  }
  return out;
}

/** Nudges direct end-of-line label Y positions apart so multi-series labels never collide. */
export function spreadEndLabels(ys: readonly number[], minGap: number, minY: number, maxY: number): number[] {
  if (ys.length <= 1) return ys.map((y) => Math.max(minY, Math.min(maxY, y)));
  const indexed = ys.map((y, idx) => ({ idx, y: Math.max(minY, Math.min(maxY, y)) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < indexed.length; i += 1) {
    if (indexed[i].y - indexed[i - 1].y < minGap) {
      indexed[i].y = indexed[i - 1].y + minGap;
    }
  }
  if (indexed[indexed.length - 1].y > maxY) {
    indexed[indexed.length - 1].y = maxY;
    for (let i = indexed.length - 2; i >= 0; i -= 1) {
      if (indexed[i + 1].y - indexed[i].y < minGap) {
        indexed[i].y = Math.max(minY, indexed[i + 1].y - minGap);
      }
    }
  }
  const out = new Array<number>(ys.length);
  for (const item of indexed) out[item.idx] = item.y;
  return out;
}

/** SVG path for a vertical column segment with rounded top corners and a flat bottom. */
export function roundedTopBarPath(x: number, y: number, width: number, height: number, radius = 4): string {
  if (width <= 0 || height <= 0) return "";
  const r = Math.max(0, Math.min(radius, width / 2, height));
  if (r === 0) {
    return `M ${coord(x)} ${coord(y)} H ${coord(x + width)} V ${coord(y + height)} H ${coord(x)} Z`;
  }
  const x0 = coord(x);
  const x1 = coord(x + width);
  const y0 = coord(y);
  const y1 = coord(y + height);
  const xr0 = coord(x + r);
  const xr1 = coord(x + width - r);
  const yr = coord(y + r);
  return `M ${x0} ${y1} L ${x0} ${yr} Q ${x0} ${y0} ${xr0} ${y0} L ${xr1} ${y0} Q ${x1} ${y0} ${x1} ${yr} L ${x1} ${y1} Z`;
}

/** "2026-03" style month keys from the first to the last date, inclusive, with no gaps. */
export function monthRange(from: Date, to: Date): string[] {
  const out: string[] = [];
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth();
  const endKey = to.getUTCFullYear() * 12 + to.getUTCMonth();
  while (y * 12 + m <= endKey && out.length < 240) {
    out.push(`${y}-${String(m + 1).padStart(2, "0")}`);
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  return out;
}

export function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "2026-03" → "Mar 26". */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${String(y).slice(2)}`;
}

/** Deterministic UTC short date label ("Oct 8") for weekly buckets. */
export function shortDateLabel(date: Date): string {
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", " Oct", "Nov", "Dec"][date.getUTCMonth()].trim()} ${date.getUTCDate()}`;
}
