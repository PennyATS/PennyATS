import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arcPath,
  axisTickIndices,
  donutArcs,
  foldOther,
  monotoneAreaPath,
  monotoneLinePath,
  monthLabel,
  monthRange,
  niceTicks,
  roundedTopBarPath,
  shortDateLabel,
  spreadEndLabels,
} from "./charts";

test("niceTicks covers the max with round steps", () => {
  assert.deepEqual(niceTicks(47), [0, 20, 40, 60]);
  assert.deepEqual(niceTicks(4), [0, 1, 2, 3, 4]);
  assert.deepEqual(niceTicks(0), [0, 1]);
  assert.deepEqual(niceTicks(100), [0, 25, 50, 75, 100]);
});

test("foldOther keeps the top slices and sums the rest", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ label: `r${i}`, value: 10 - i }));
  const folded = foldOther(rows, 3);
  assert.deepEqual(folded.map((r) => r.label), ["r0", "r1", "r2", "Other"]);
  assert.equal(folded[3].value, 7 + 6 + 5 + 4 + 3 + 2 + 1);
  // A single leftover isn't worth an "Other".
  assert.equal(foldOther(rows.slice(0, 4), 3).length, 4);
  assert.equal(foldOther([{ label: "zero", value: 0 }]).length, 0);
});

test("donutArcs split the circle by share", () => {
  const arcs = donutArcs([1, 1, 2]);
  assert.equal(arcs[0].share, 0.25);
  assert.ok(Math.abs(arcs[2].end - 2 * Math.PI) < 1e-9);
  assert.deepEqual(donutArcs([0, 0]).map((a) => a.share), [0, 0]);
  assert.match(arcPath(50, 50, 40, 25, 0, 2 * Math.PI), /^M /);
});

test("monthRange fills gaps and monthLabel / shortDateLabel format deterministically", () => {
  assert.deepEqual(monthRange(new Date("2025-11-20Z"), new Date("2026-02-01Z")), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.equal(monthLabel("2026-03"), "Mar 26");
  assert.equal(shortDateLabel(new Date("2026-10-08T00:00:00Z")), "Oct 8");
});

test("monotoneLinePath and monotoneAreaPath handle sparse points and never overshoot bounds", () => {
  assert.equal(monotoneLinePath([]), "");
  assert.equal(monotoneAreaPath([{ x: 10, y: 50 }], 180), "");
  assert.equal(monotoneLinePath([{ x: 10, y: 50 }]), "M 10 50");
  assert.equal(monotoneLinePath([{ x: 0, y: 100 }, { x: 50, y: 20 }]), "M 0 100 L 50 20");

  // Series with zeros, peaks, and flat runs (SVG Y: 180 is baseline 0, 20 is peak).
  const pts = [0, 1, 0, 2, 1, 1, 0, 4, 1].map((v, i) => ({ x: i * 40, y: 180 - v * 40 }));
  const line = monotoneLinePath(pts);
  assert.match(line, /^M 0 180 C /);
  // Every control point Y must stay within [20, 180] (no overshoot below zero or above max).
  const segments = line.slice(2).split(" C ").slice(1);
  segments.forEach((seg, i) => {
    const nums = seg.split(/[, ]+/).map(Number);
    const [, cy1, , cy2, , y1] = nums;
    const minY = Math.min(pts[i].y, pts[i + 1].y);
    const maxY = Math.max(pts[i].y, pts[i + 1].y);
    assert.ok(cy1 >= minY - 1e-6 && cy1 <= maxY + 1e-6, `cy1 ${cy1} outside [${minY}, ${maxY}]`);
    assert.ok(cy2 >= minY - 1e-6 && cy2 <= maxY + 1e-6, `cy2 ${cy2} outside [${minY}, ${maxY}]`);
    assert.equal(y1, pts[i + 1].y);
  });

  const area = monotoneAreaPath(pts, 180);
  assert.ok(area.endsWith("L 320 180 L 0 180 Z"));
});

test("axisTickIndices spaces labels cleanly without crowding the final label", () => {
  assert.deepEqual(axisTickIndices(0), []);
  assert.deepEqual(axisTickIndices(4, 6), [0, 1, 2, 3]);
  // 10 months with max 6 ticks replaces penultimate 8 with 9 rather than crowding 8 and 9.
  const ten = axisTickIndices(10, 6);
  assert.equal(ten[0], 0);
  assert.equal(ten[ten.length - 1], 9);
  assert.ok(ten[ten.length - 1] - ten[ten.length - 2] >= 2);

  const twelve = axisTickIndices(12, 5);
  assert.deepEqual(twelve, [0, 3, 6, 9, 11]);
});

test("spreadEndLabels separates overlapping Y coordinates within bounds", () => {
  assert.deepEqual(spreadEndLabels([80], 13, 12, 170), [80]);
  const spread = spreadEndLabels([100, 102, 101], 14, 12, 170);
  const sorted = [...spread].sort((a, b) => a - b);
  assert.ok(sorted[1] - sorted[0] >= 14 - 1e-6);
  assert.ok(sorted[2] - sorted[1] >= 14 - 1e-6);
  assert.ok(sorted.every((y) => y >= 12 && y <= 170));
});

test("roundedTopBarPath anchors flat at baseline with rounded top corners", () => {
  assert.equal(roundedTopBarPath(10, 20, 0, 40), "");
  assert.equal(roundedTopBarPath(10, 20, 24, 0), "");
  const topCap = roundedTopBarPath(10, 20, 20, 50, 4);
  assert.match(topCap, /^M 10 70 L 10 24 Q 10 20 14 20/);
  assert.ok(topCap.endsWith("L 30 70 Z"));
  const flatCap = roundedTopBarPath(10, 20, 20, 50, 0);
  assert.equal(flatCap, "M 10 20 H 30 V 70 H 10 Z");
});
