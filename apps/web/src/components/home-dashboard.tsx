"use client";

// Customizable Home (#209). The page renders every widget's content on the server with the
// user's own data scoping; this component only arranges it, runs edit mode, and saves the
// layout. Layout rules live in lib/home-layout.ts.

import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { saveHomeLayoutAction } from "@/app/(app)/(home)/actions";
import {
  HOME_WIDGETS,
  addWidget,
  canMove,
  findWidget,
  isDefaultLayout,
  moveWidget,
  removeWidget,
  sameLayout,
  setWidgetView,
  type HomeColumn,
  type HomeLayout,
  type HomeWidget,
  type HomeWidgetId,
  type HomeWidgetView,
  type MoveDirection,
} from "@/lib/home-layout";

export type HomeWidgetContent = {
  /** Small text or link on the right of the card header. */
  action?: React.ReactNode;
  subtitle?: string;
  /** Single-view widgets. */
  body?: React.ReactNode;
  /** Widgets with both views; both are built from the same rows. */
  table?: React.ReactNode;
  chart?: React.ReactNode;
  /** True when there's nothing to show; the default layout hides Application review then, as Home always has. */
  empty?: boolean;
  tour?: string;
};

type Props = {
  saved: HomeLayout | null;
  /** This person's default layout (tailored to their role, #105), used until they customize. */
  roleDefault: HomeLayout;
  widgets: Record<HomeWidgetId, HomeWidgetContent>;
  heading: React.ReactNode;
  newJob: React.ReactNode;
  setup: React.ReactNode;
};

const COLUMN_LABEL = ["main column", "side column"] as const;

export function HomeDashboard({ saved, roleDefault, widgets, heading, newJob, setup }: Props) {
  const [layout, setLayout] = useState<HomeLayout>(() => saved ?? roleDefault);
  const [draft, setDraft] = useState<HomeLayout | null>(null);
  const [pickerColumn, setPickerColumn] = useState<HomeColumn | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const focusNext = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const editing = draft !== null;
  const shown = draft ?? layout;

  // Open and close the picker first: closing a modal dialog returns focus to its opener, so
  // the focus effect below must run after it to land on a newly added card.
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (pickerColumn !== null && !d.open) d.showModal();
    if (pickerColumn === null && d.open) d.close();
  }, [pickerColumn]);

  useEffect(() => {
    if (!focusNext.current) return;
    const el = document.querySelector<HTMLElement>(focusNext.current);
    focusNext.current = null;
    el?.focus();
  });

  function persist(next: HomeLayout | null, after: () => void, revert?: () => void) {
    setMessage(null);
    startTransition(async () => {
      try {
        const res = await saveHomeLayoutAction(next ? { version: 1, columns: next.columns } : null);
        if (res.ok) after();
        else {
          revert?.();
          setMessage({ tone: "error", text: res.error });
        }
      } catch {
        revert?.();
        setMessage({ tone: "error", text: "Couldn't save your Home layout. Check your connection and try again." });
      }
    });
  }

  function startEditing() {
    setMessage(null);
    setDraft(layout);
    focusNext.current = "[data-home-toolbar]";
  }

  function cancel() {
    setDraft(null);
    setPickerColumn(null);
    setMessage(null);
    focusNext.current = "[data-home-edit]";
  }

  function save() {
    if (!draft) return;
    const next = draft;
    persist(next, () => {
      setLayout(next);
      setDraft(null);
      setMessage({ tone: "ok", text: "Home saved." });
      focusNext.current = "[data-home-edit]";
    });
  }

  function reset() {
    const next = roleDefault;
    persist(null, () => {
      setLayout(next);
      setDraft(null);
      setMessage({ tone: "ok", text: "Home reset to the default layout." });
      focusNext.current = "[data-home-edit]";
    });
  }

  function move(id: HomeWidgetId, direction: MoveDirection) {
    if (!draft) return;
    const next = moveWidget(draft, id, direction);
    setDraft(next);
    // Keep focus on the control that was used. At the end of a column that button is disabled, so
    // focus the opposite move (never Remove, so a repeated key press can't delete the card).
    const opposite = direction === "up" ? "down" : "up";
    const control =
      direction === "other-column" || canMove(next, id, direction)
        ? direction
        : canMove(next, id, opposite)
          ? opposite
          : "other-column";
    focusNext.current = `[data-home-control="${id}:${control}"]`;
  }

  function remove(id: HomeWidgetId) {
    if (!draft) return;
    const at = findWidget(draft, id);
    setDraft(removeWidget(draft, id));
    focusNext.current = `[data-home-add="${at?.column ?? 0}"]`;
  }

  function add(id: HomeWidgetId) {
    if (!draft || pickerColumn === null) return;
    setDraft(addWidget(draft, id, pickerColumn));
    setPickerColumn(null);
    focusNext.current = `[data-home-widget="${id}"] h2`;
  }

  function changeView(id: HomeWidgetId, view: HomeWidgetView) {
    if (draft) {
      setDraft(setWidgetView(draft, id, view));
      return;
    }
    const before = layout;
    const next = setWidgetView(layout, id, view);
    if (sameLayout(before, next)) return;
    setLayout(next);
    persist(next, () => undefined, () => setLayout(before));
  }

  const hideEmptyReview = !editing && isDefaultLayout(shown, roleDefault);
  const visible = (w: HomeWidget) => !(hideEmptyReview && w.id === "review" && widgets.review.empty);
  const columns = shown.columns.map((column) => column.filter(visible));
  const total = shown.columns[0].length + shown.columns[1].length;
  const twoColumns = editing || (columns[0].length > 0 && columns[1].length > 0);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <Fragment key="heading">{heading}</Fragment>
        <div className="flex flex-wrap items-center gap-2">
          {!editing && (
            <button type="button" data-home-edit onClick={startEditing} className="btn btn-secondary min-h-9 px-4 text-[13px]">
              Edit Home
            </button>
          )}
          <Fragment key="new-job">{newJob}</Fragment>
        </div>
      </header>

      <Fragment key="setup">{setup}</Fragment>

      {editing && (
        <div
          role="region"
          aria-label="Edit Home"
          tabIndex={-1}
          data-home-toolbar
          className="dashboard-card flex flex-wrap items-center justify-between gap-3 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <p className="text-sm">
            <span className="font-semibold">Editing Home.</span>{" "}
            <span className="muted">Add widgets with +, move or remove cards, then save. Only you see your layout.</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={reset} disabled={pending} className="btn btn-secondary min-h-9 px-3 text-[13px]">Reset to default</button>
            <button type="button" onClick={cancel} disabled={pending} className="btn btn-secondary min-h-9 px-3 text-[13px]">Cancel</button>
            <button type="button" onClick={save} disabled={pending} className="btn min-h-9 px-4 text-[13px]">{pending ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}

      <p role="status" className={message ? `text-sm ${message.tone === "error" ? "text-[var(--error-text)]" : "muted"}` : "sr-only"}>
        {message?.text ?? ""}
      </p>

      {!editing && total === 0 ? (
        <section className="dashboard-card text-center" aria-label="No widgets">
          <p className="muted text-sm">Your Home has no widgets. Choose Edit Home to add some.</p>
        </section>
      ) : (
        <div className={`grid grid-cols-1 gap-5 ${twoColumns ? "xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" : ""}`}>
          {([0, 1] as const).map((c) =>
            !editing && columns[c].length === 0 ? null : (
              <div key={c} className="min-w-0 space-y-5" aria-label={editing ? `Home ${COLUMN_LABEL[c]}` : undefined} role={editing ? "group" : undefined}>
                {columns[c].map((w, index) => (
                  <WidgetCard
                    key={w.id}
                    widget={w}
                    content={widgets[w.id]}
                    editing={editing}
                    column={c}
                    first={index === 0}
                    last={index === columns[c].length - 1}
                    onMove={move}
                    onRemove={remove}
                    onView={changeView}
                    busy={pending && !editing}
                  />
                ))}
                {editing && (
                  <div className="flex min-h-24 items-center justify-center rounded-[10px] border-2 border-dashed border-[var(--border)] p-4">
                    <button
                      type="button"
                      data-home-add={c}
                      onClick={() => setPickerColumn(c)}
                      className="btn btn-secondary min-h-9 gap-1.5 px-4 text-[13px]"
                      aria-haspopup="dialog"
                    >
                      <span aria-hidden="true" className="text-base leading-none">+</span> Add widget to {COLUMN_LABEL[c]}
                    </button>
                  </div>
                )}
              </div>
            ),
          )}
        </div>
      )}

      <dialog
        ref={dialog}
        aria-labelledby="home-picker-title"
        onClose={() => setPickerColumn(null)}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-0 text-[var(--text)] shadow-xl backdrop:bg-black/40"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
          <h2 id="home-picker-title" className="text-[15px] font-semibold tracking-tight">
            Add a widget{pickerColumn !== null ? ` to the ${COLUMN_LABEL[pickerColumn]}` : ""}
          </h2>
          <button type="button" onClick={() => setPickerColumn(null)} className="btn btn-secondary !min-h-8 px-3 text-xs">Close</button>
        </div>
        <ul className="card-rows max-h-[70vh] overflow-y-auto px-5 py-3 text-sm">
          {(Object.keys(HOME_WIDGETS) as HomeWidgetId[]).map((id) => {
            const onPage = !!draft && !!findWidget(draft, id);
            return (
              <li key={id} className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium">{HOME_WIDGETS[id].title}</div>
                  <p className="muted text-xs">
                    {HOME_WIDGETS[id].description}
                    {HOME_WIDGETS[id].defaultView ? " Table or chart." : ""}
                  </p>
                </div>
                {onPage ? (
                  <span className="data-status shrink-0">On page</span>
                ) : (
                  <button type="button" onClick={() => add(id)} className="btn !min-h-8 shrink-0 px-3 text-xs" aria-label={`Add ${HOME_WIDGETS[id].title}`}>
                    Add
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </dialog>
    </div>
  );
}

function WidgetCard({
  widget,
  content,
  editing,
  column,
  first,
  last,
  onMove,
  onRemove,
  onView,
  busy,
}: {
  widget: HomeWidget;
  content: HomeWidgetContent;
  editing: boolean;
  column: HomeColumn;
  first: boolean;
  last: boolean;
  onMove: (id: HomeWidgetId, direction: MoveDirection) => void;
  onRemove: (id: HomeWidgetId) => void;
  onView: (id: HomeWidgetId, view: HomeWidgetView) => void;
  busy: boolean;
}) {
  const info = HOME_WIDGETS[widget.id];
  const view = widget.view ?? info.defaultView;
  const headingId = `home-widget-${widget.id}`;
  const control = (name: string) => ({ "data-home-control": `${widget.id}:${name}` });
  const body = info.defaultView ? (view === "table" ? content.table : content.chart) : content.body;

  return (
    <section
      className={`dashboard-card min-w-0 !p-0 ${editing ? "ring-1 ring-[var(--border)]" : ""}`}
      aria-labelledby={headingId}
      data-home-widget={widget.id}
      data-tour={content.tour}
    >
      {editing && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-dashed border-[var(--border)] bg-[var(--bg)] px-5 py-2" role="group" aria-label={`Arrange ${info.title}`}>
          <button type="button" {...control("up")} disabled={first} onClick={() => onMove(widget.id, "up")} className="btn btn-secondary !min-h-8 px-2.5 text-xs" aria-label={`Move ${info.title} up`}>
            ↑ Up
          </button>
          <button type="button" {...control("down")} disabled={last} onClick={() => onMove(widget.id, "down")} className="btn btn-secondary !min-h-8 px-2.5 text-xs" aria-label={`Move ${info.title} down`}>
            ↓ Down
          </button>
          <button
            type="button"
            {...control("other-column")}
            onClick={() => onMove(widget.id, "other-column")}
            className="btn btn-secondary !min-h-8 px-2.5 text-xs"
            aria-label={`Move ${info.title} to the ${COLUMN_LABEL[column === 0 ? 1 : 0]}`}
          >
            {column === 0 ? "→ Side" : "← Main"}
          </button>
          <button type="button" {...control("remove")} onClick={() => onRemove(widget.id)} className="btn btn-secondary !min-h-8 ml-auto px-2.5 text-xs" aria-label={`Remove ${info.title}`}>
            Remove
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0">
          <h2 id={headingId} tabIndex={-1} className="text-[15px] font-semibold tracking-tight outline-none">{info.title}</h2>
          {content.subtitle && <p className="mt-0.5 text-xs text-[var(--muted)]">{content.subtitle}</p>}
        </div>
        <div className="flex items-center gap-2">
          <Fragment key="action">{content.action}</Fragment>
          {info.defaultView && (
            <div role="group" aria-label={`Show ${info.title} as`} className="flex overflow-hidden rounded-md border border-[var(--border)] text-xs">
              {(["table", "chart"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  disabled={busy}
                  onClick={() => onView(widget.id, v)}
                  className="min-h-8 px-2.5 font-medium"
                  style={{ background: view === v ? "var(--soft-green)" : "var(--surface)", color: view === v ? "var(--strong-green)" : "var(--muted)" }}
                >
                  {v === "table" ? "Table" : "Chart"}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="px-5 py-4">{body}</div>
    </section>
  );
}
