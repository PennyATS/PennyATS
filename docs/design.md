# PennyATS design rules

## Light theme

The application canvas uses `--bg` (`#f5f8f5`). Content surfaces use `--surface` (`#ffffff`), a `--border` (`#dce6df`) outline, and a 12px corner radius. Text uses `--text` (`#1d2c24`), supporting text uses `--muted` (`#617267`), and actions use the dark green `--accent` (`#176b4d`). The top navigation uses a deeper green (`#0d2e24`). Keep the interface readable and keyboard accessible.

## Tables and reports

Never place a data table directly on the gray application canvas. Put it inside a distinct white card or give the table its own white, bordered, rounded surface. In reports, the section title, explanation, CSV action, empty state, and table belong in the same card.

Use row dividers within the surface. Keep dense tables horizontally scrollable on narrow screens rather than squeezing columns until values are unreadable. Apply this rule to new tables throughout the authenticated app, including jobs, candidates, settings, and reports.

## Surfaces for everything else

Nothing that holds content or takes an action sits directly on the gray canvas. Page sections, forms, lists, and timelines go in a `.card`; every button variant has its own background (`.btn` uses `--accent`, `.btn-secondary` uses `--surface` with a border). Headings and the canvas itself are the only things that sit on `--bg`.

Shared classes in `apps/web/src/app/globals.css`, so pages don't hand-roll these:

- `.card` with `.card-header`, `.card-title`, and `.card-note` for a section and its explanation.
- `.card-rows` for rows inside a card, separated by hairlines.
- `.inset` for a bordered area inside a card (for example a danger zone). Don't nest a `.card` inside a `.card`.
- `.btn-icon` for square, single-symbol buttons such as move arrows. Give them an `aria-label`.
- Disabled buttons explain why nearby (a short note or `title`), rather than only looking faded.

## Charts and data visualization

Charts are hand-built SVG and HTML components in `apps/web/src/components/charts.tsx` with pure math in `apps/web/src/lib/charts.ts` (no third-party charting packages).

- **Palette and tokens.** Single-series bars and sparklines use `--accent` unless paired side by side to compare distinct metrics. Multi-series charts assign `SERIES_COLORS` in fixed slot order and fold categories past eight into `"Other"` (`OTHER_COLOR`). Chart text always uses `--text` or `--muted` (never series colors) so contrast holds in both light and dark themes. Use `--chart-track` for bar tracks, `--chart-grid` for subtle reference lines, and `--chart-hover` for active row or column highlights.
- **Line charts.** Use `1.75px` non-scaling monotone curves (`monotoneLinePath`) with a subtle vertical gradient fill (`monotoneAreaPath`), minimal dashed horizontal gridlines (`--chart-grid`) over a solid zero baseline (`--border`), and no vertical gridlines or plot box borders. Thin X-axis labels with `axisTickIndices` so adjacent dates never collide on desktop or `375px` screens. Keep intermediate points clean at rest, show a restrained terminal marker with a direct end-of-line value label (`spreadEndLabels`), and reveal active point markers on hover or keyboard focus.
- **Bars, columns, and donuts.** Share one visual language: `4px` corner radii, `h-2.5` full-width horizontal tracks (so zero and small counts still read clearly and remain visible on `375px` viewports), vertical columns anchored flush on the zero baseline with rounded top caps (`roundedTopBarPath`), crisp `1.5px` slice/segment separators, and `11px`–`13px` `tabular-nums` figures.
- **Accessibility and motion.** Every chart sits inside a surface card and keeps a table view toggle (`ChartToggle`, or Home's widget `Table` / `Chart` switch). Colour is never the only signal: multi-series line charts pair colour with distinct dash patterns and marker shapes, legends and direct labels show values, SVGs provide `<desc>` / `aria-label` text alternatives, and tooltips work from both pointer hover and the keyboard (`Tab`, arrow keys, `Home`, `End`, `Escape`) without resizing surrounding sections. Gate hover and opacity transitions behind `.chart-motion` so `prefers-reduced-motion: reduce` disables them.
