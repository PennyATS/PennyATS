import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_HOME_LAYOUT,
  HOME_WIDGET_IDS,
  addWidget,
  canMove,
  defaultHomeLayout,
  hiddenWidgets,
  isDefaultLayout,
  moveWidget,
  parseHomeLayout,
  pipelineRows,
  removeWidget,
  reviewRows,
  setWidgetView,
  widgetTotal,
} from "./home-layout";

test("the default layout is the original Home: every widget, two columns", () => {
  const ids = DEFAULT_HOME_LAYOUT.columns.flat().map((w) => w.id);
  assert.deepEqual(ids, ["interviews", "tasks", "pipeline", "activities", "review", "jobs"]);
  assert.deepEqual([...ids].sort(), [...HOME_WIDGET_IDS].sort());
  assert.deepEqual(hiddenWidgets(defaultHomeLayout()), []);
  assert.ok(isDefaultLayout(defaultHomeLayout()));
});

test("defaultHomeLayout returns a copy that edits can't leak into", () => {
  const a = defaultHomeLayout();
  a.columns[0].pop();
  assert.equal(DEFAULT_HOME_LAYOUT.columns[0].length, 3);
});

test("parse rejects non-layouts so callers fall back to the default", () => {
  for (const raw of [null, undefined, 1, "x", [], {}, { columns: [[]] }, { columns: [[], "x"] }]) {
    assert.equal(parseHomeLayout(raw), null, JSON.stringify(raw));
  }
});

test("parse drops unknown widgets and duplicates, and fixes views", () => {
  const parsed = parseHomeLayout({
    columns: [
      [{ id: "tasks", view: "chart" }, { id: "nope" }, { id: "pipeline", view: "sideways" }, "junk"],
      [{ id: "tasks" }, { id: "review", view: "chart" }],
    ],
  });
  assert.deepEqual(parsed, {
    version: 1,
    columns: [
      [{ id: "tasks" }, { id: "pipeline", view: "chart" }],
      [{ id: "review", view: "chart" }],
    ],
  });
});

test("parse round-trips the default", () => {
  assert.deepEqual(parseHomeLayout(JSON.parse(JSON.stringify(DEFAULT_HOME_LAYOUT))), DEFAULT_HOME_LAYOUT);
});

test("remove, then add through the picker puts the widget at the end of the chosen column", () => {
  let layout = removeWidget(defaultHomeLayout(), "tasks");
  assert.deepEqual(hiddenWidgets(layout), ["tasks"]);
  assert.ok(!isDefaultLayout(layout));
  layout = addWidget(layout, "tasks", 1);
  assert.deepEqual(layout.columns[1].map((w) => w.id), ["activities", "review", "jobs", "tasks"]);
  assert.equal(addWidget(layout, "tasks", 0), layout, "adding a widget that is already on the page is a no-op");
});

test("adding a two-view widget gives it its default view", () => {
  const layout = addWidget(removeWidget(defaultHomeLayout(), "review"), "review", 0);
  assert.deepEqual(layout.columns[0].at(-1), { id: "review", view: "table" });
});

test("move up, down, and across columns", () => {
  let layout = defaultHomeLayout();
  assert.equal(canMove(layout, "interviews", "up"), false);
  assert.equal(canMove(layout, "pipeline", "down"), false);
  layout = moveWidget(layout, "pipeline", "up");
  assert.deepEqual(layout.columns[0].map((w) => w.id), ["interviews", "pipeline", "tasks"]);
  layout = moveWidget(layout, "interviews", "down");
  assert.deepEqual(layout.columns[0].map((w) => w.id), ["pipeline", "interviews", "tasks"]);
  layout = moveWidget(layout, "pipeline", "other-column");
  assert.deepEqual(layout.columns[0].map((w) => w.id), ["interviews", "tasks"]);
  assert.deepEqual(layout.columns[1].at(-1), { id: "pipeline", view: "chart" });
  assert.equal(moveWidget(layout, "interviews", "up"), layout, "a blocked move changes nothing");
});

test("views only change on widgets that have both views", () => {
  const layout = setWidgetView(defaultHomeLayout(), "pipeline", "table");
  assert.deepEqual(layout.columns[0][2], { id: "pipeline", view: "table" });
  assert.equal(setWidgetView(layout, "tasks", "chart"), layout);
});

test("table and chart rows share one total", () => {
  const pipeline = pipelineRows([
    { label: "Applied", total: 7 },
    { label: "Other stages", total: 3 },
    { label: "Offer", total: 0 },
  ]);
  assert.equal(widgetTotal(pipeline), 10);
  assert.equal(pipeline[0].href, "/candidates?status=active&stage=Applied");
  assert.equal(pipeline[1].href, undefined, "Other stages has no single stage to link to");
  assert.equal(widgetTotal([]), 0);

  const byJob = Array.from({ length: 8 }, (_, i) => ({ jobId: `j${i}`, job: `Job ${i}`, n: 8 - i }));
  const review = reviewRows(byJob);
  assert.equal(review.length, 6);
  assert.equal(review[0].href, "/jobs/j0?view=board");
});
