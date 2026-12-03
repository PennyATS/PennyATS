// Customizable Home (#209). Pure layout model shared by the Home page, its editor, and the
// save action. No Next.js or database imports so it can be unit tested.
//
// A layout is two columns (main and side), matching the original Home grid, each an ordered
// list of widgets. A widget that supports both views carries its chosen view. A user with no
// saved layout gets DEFAULT_HOME_LAYOUT, which is the Home page as it was before #209.

export const HOME_WIDGET_IDS = ["interviews", "tasks", "pipeline", "activities", "review", "jobs"] as const;
export type HomeWidgetId = (typeof HOME_WIDGET_IDS)[number];
export type HomeWidgetView = "table" | "chart";
export type HomeWidget = { id: HomeWidgetId; view?: HomeWidgetView };
export type HomeColumn = 0 | 1;
export type HomeLayout = { version: 1; columns: [HomeWidget[], HomeWidget[]] };

export type HomeWidgetInfo = {
  title: string;
  description: string;
  /** Present when the widget has both a table and a chart view; the value is its default. */
  defaultView?: HomeWidgetView;
};

export const HOME_WIDGETS: Record<HomeWidgetId, HomeWidgetInfo> = {
  interviews: { title: "My interviews", description: "Your upcoming interviews, soonest first." },
  tasks: { title: "Tasks", description: "Interview feedback you still owe, with a link to submit it." },
  pipeline: {
    title: "Pipeline snapshot",
    description: "Active applications by stage across the jobs you can see.",
    defaultView: "chart",
  },
  activities: { title: "Activities", description: "Counts of applications to review, interviews to schedule, and overdue feedback." },
  review: {
    title: "Application review",
    description: "New applications waiting in each job's first stage.",
    defaultView: "table",
  },
  jobs: { title: "Jobs", description: "Open jobs with their active candidate counts." },
};

export const COLUMN_NAMES = ["main", "side"] as const;

export const DEFAULT_HOME_LAYOUT: HomeLayout = {
  version: 1,
  columns: [
    [{ id: "interviews" }, { id: "tasks" }, { id: "pipeline", view: "chart" }],
    [{ id: "activities" }, { id: "review", view: "table" }, { id: "jobs" }],
  ],
};

function isWidgetId(value: unknown): value is HomeWidgetId {
  return typeof value === "string" && (HOME_WIDGET_IDS as readonly string[]).includes(value);
}

function clone(layout: HomeLayout): HomeLayout {
  return { version: 1, columns: [layout.columns[0].map((w) => ({ ...w })), layout.columns[1].map((w) => ({ ...w }))] };
}

export function defaultHomeLayout(): HomeLayout {
  return clone(DEFAULT_HOME_LAYOUT);
}

/** Who a default Home is tailored for (#105), from permissions, never the role name. */
/**
 * Where Home sends someone whose role has no use for it (#105): an executive who sees summaries but
 * no candidates lands on the Executive dashboard. The page, the nav, and the Views rail all use
 * this, so nobody is offered a Home link that only bounces them.
 */
export function homeRedirect(permissions: readonly string[]): string | null {
  return permissions.includes("dashboards.executive") && !permissions.includes("candidates.view") ? "/dashboards/executive" : null;
}

export type HomeAudience = "hiring" | "coordinator" | "interviewer";

export function homeAudience(permissions: readonly string[]): HomeAudience {
  const has = (p: string) => permissions.includes(p);
  // Schedules interviews but gives no feedback: scheduling work first.
  if (has("interviews.schedule") && !has("scorecards.submit")) return "coordinator";
  // Sees only their own jobs and runs no pipeline: their interviews and feedback.
  if (!has("jobs.view_all") && !has("applications.move")) return "interviewer";
  return "hiring";
}

const AUDIENCE_LAYOUTS: Record<HomeAudience, HomeLayout> = {
  hiring: DEFAULT_HOME_LAYOUT,
  coordinator: {
    version: 1,
    columns: [
      [{ id: "activities" }, { id: "interviews" }, { id: "pipeline", view: "chart" }],
      [{ id: "review", view: "table" }, { id: "jobs" }],
    ],
  },
  interviewer: {
    version: 1,
    columns: [[{ id: "interviews" }, { id: "tasks" }], [{ id: "jobs" }]],
  },
};

/** The default Home for someone who never customized theirs, tailored to what they do (#105). */
export function homeLayoutFor(permissions: readonly string[]): HomeLayout {
  return clone(AUDIENCE_LAYOUTS[homeAudience(permissions)]);
}

/**
 * Read a stored or submitted layout. Unknown widgets and duplicates are dropped, views are
 * kept only on widgets that have both views (and filled with the default when missing).
 * Returns null when the value isn't a layout at all, so callers fall back to the default.
 */
export function parseHomeLayout(raw: unknown): HomeLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const columns = (raw as { columns?: unknown }).columns;
  if (!Array.isArray(columns) || columns.length !== 2) return null;
  const seen = new Set<HomeWidgetId>();
  const out: [HomeWidget[], HomeWidget[]] = [[], []];
  for (const c of [0, 1] as const) {
    const column = columns[c];
    if (!Array.isArray(column)) return null;
    for (const entry of column.slice(0, HOME_WIDGET_IDS.length * 2)) {
      const id = entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined;
      if (!isWidgetId(id) || seen.has(id)) continue;
      seen.add(id);
      const fallback = HOME_WIDGETS[id].defaultView;
      if (!fallback) {
        out[c].push({ id });
        continue;
      }
      const view = (entry as { view?: unknown }).view;
      out[c].push({ id, view: view === "table" || view === "chart" ? view : fallback });
    }
  }
  return { version: 1, columns: out };
}

export function sameLayout(a: HomeLayout, b: HomeLayout): boolean {
  return JSON.stringify(a.columns) === JSON.stringify(b.columns);
}

export function isDefaultLayout(layout: HomeLayout, base: HomeLayout = DEFAULT_HOME_LAYOUT): boolean {
  return sameLayout(layout, base);
}

export function findWidget(layout: HomeLayout, id: HomeWidgetId): { column: HomeColumn; index: number } | null {
  for (const column of [0, 1] as const) {
    const index = layout.columns[column].findIndex((w) => w.id === id);
    if (index >= 0) return { column, index };
  }
  return null;
}

/** Widgets not on the page, in catalog order. */
export function hiddenWidgets(layout: HomeLayout): HomeWidgetId[] {
  return HOME_WIDGET_IDS.filter((id) => !findWidget(layout, id));
}

export function addWidget(layout: HomeLayout, id: HomeWidgetId, column: HomeColumn): HomeLayout {
  if (findWidget(layout, id)) return layout;
  const next = clone(layout);
  const view = HOME_WIDGETS[id].defaultView;
  next.columns[column].push(view ? { id, view } : { id });
  return next;
}

export function removeWidget(layout: HomeLayout, id: HomeWidgetId): HomeLayout {
  const at = findWidget(layout, id);
  if (!at) return layout;
  const next = clone(layout);
  next.columns[at.column].splice(at.index, 1);
  return next;
}

export type MoveDirection = "up" | "down" | "other-column";

/** Whether a move would change anything, so the editor can disable the button. */
export function canMove(layout: HomeLayout, id: HomeWidgetId, direction: MoveDirection): boolean {
  const at = findWidget(layout, id);
  if (!at) return false;
  if (direction === "up") return at.index > 0;
  if (direction === "down") return at.index < layout.columns[at.column].length - 1;
  return true;
}

/** Move a widget one place within its column, or to the end of the other column. */
export function moveWidget(layout: HomeLayout, id: HomeWidgetId, direction: MoveDirection): HomeLayout {
  if (!canMove(layout, id, direction)) return layout;
  const at = findWidget(layout, id)!;
  const next = clone(layout);
  const column = next.columns[at.column];
  const [widget] = column.splice(at.index, 1);
  if (direction === "other-column") {
    next.columns[at.column === 0 ? 1 : 0].push(widget);
  } else {
    column.splice(direction === "up" ? at.index - 1 : at.index + 1, 0, widget);
  }
  return next;
}

export function setWidgetView(layout: HomeLayout, id: HomeWidgetId, view: HomeWidgetView): HomeLayout {
  const at = findWidget(layout, id);
  if (!at || !HOME_WIDGETS[id].defaultView) return layout;
  const next = clone(layout);
  next.columns[at.column][at.index] = { id, view };
  return next;
}

/** Rows for a widget with both views. Table and chart render from this so totals agree. */
export type WidgetRow = { key: string; label: string; value: number; href?: string };

export function widgetTotal(rows: readonly WidgetRow[]): number {
  return rows.reduce((sum, row) => sum + row.value, 0);
}

/** Stages that link to a filtered candidate list; "Other stages" has no single stage to filter by. */
export function pipelineRows(snapshot: readonly { label: string; total: number }[]): WidgetRow[] {
  return snapshot.map((stage) => ({
    key: stage.label,
    label: stage.label,
    value: stage.total,
    href: stage.label === "Other stages" ? undefined : `/candidates?status=active&stage=${encodeURIComponent(stage.label)}`,
  }));
}

/** Application review shows the busiest jobs; the total still counts every job. */
export const REVIEW_ROW_LIMIT = 6;

export function reviewRows(byJob: readonly { jobId: string; job: string; n: number }[]): WidgetRow[] {
  return byJob.slice(0, REVIEW_ROW_LIMIT).map((r) => ({ key: r.jobId, label: r.job, value: r.n, href: `/jobs/${r.jobId}?view=board` }));
}
