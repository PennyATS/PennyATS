import { homeRedirect } from "./home-layout";
import { can, type Actor, type Permission } from "./permissions";
import { settingsPagesFor } from "./settings-nav";

/*
 * The command palette (#249): what it offers and how it matches what you type. Pure, so the
 * client component and the unit tests share it. Each destination lists the permission its page
 * checks with `requireUser(...)`; hiding an entry is only a convenience, the pages and the
 * palette's data endpoints refuse on their own.
 */

export type PaletteGroup = "Go to" | "Actions";

/** Things the palette does itself rather than open a page. */
export type PaletteAction = "add-candidate" | "toggle-theme" | "shortcuts" | "sign-out";

export type PaletteCommand = {
  id: string;
  group: PaletteGroup;
  label: string;
  /** Shown after the label in muted text. */
  hint?: string;
  /** Extra words that match, such as "pipeline" for the jobs dashboard. */
  keywords?: string[];
  href?: string;
  action?: PaletteAction;
};

type Destination = Omit<PaletteCommand, "group" | "id"> & { href: string; permission?: Permission };

const DESTINATIONS: readonly Destination[] = [
  { href: "/dashboards/executive", label: "Executive dashboard", hint: "Dashboards", keywords: ["hires", "summary"], permission: "dashboards.executive" },
  { href: "/dashboards/jobs", label: "Jobs dashboard", hint: "Dashboards", keywords: ["pipelines", "stages"] },
  { href: "/jobs", label: "All jobs", hint: "Jobs", keywords: ["openings", "roles", "requisitions"] },
  { href: "/careers", label: "Careers page", hint: "Jobs", keywords: ["public", "apply"] },
  { href: "/candidates", label: "All candidates", hint: "Candidates", keywords: ["people", "applicants", "search"], permission: "candidates.view" },
  { href: "/candidates?status=active", label: "Active candidates", hint: "Candidates", keywords: ["pipeline"], permission: "candidates.view" },
  { href: "/candidates?status=rejected", label: "Archived candidates", hint: "Candidates", keywords: ["rejected"], permission: "candidates.view" },
  { href: "/integrity", label: "Integrity review", hint: "Candidates", keywords: ["observations"], permission: "integrity.view" },
  { href: "/templates", label: "Email templates", hint: "Candidates", keywords: ["messages"], permission: "templates.manage" },
  { href: "/hires", label: "Hires", hint: "Onboarding", keywords: ["day 1", "onboarding", "new hires"], permission: "onboarding.view" },
  { href: "/reports", label: "Hiring reports", hint: "Reports", keywords: ["analytics", "funnel", "sources", "time to hire"], permission: "reports.view" },
  { href: "/notifications", label: "Notifications", hint: "Inbox", keywords: ["inbox", "alerts"] },
  { href: "/settings", label: "All settings", hint: "Settings", keywords: ["preferences", "admin"] },
];

/** Everything the palette offers this person when nothing has been typed or a query matches. */
export function paletteCommands(user: Actor & { permissions: readonly Permission[] }): PaletteCommand[] {
  const go: PaletteCommand[] = [
    ...(homeRedirect(user.permissions) ? [] : [{ id: "go:/", group: "Go to" as const, label: "Home", hint: "Dashboards", keywords: ["start", "dashboard"], href: "/" }]),
    ...DESTINATIONS.filter((d) => !d.permission || can(user, d.permission)).map(({ permission: _, ...d }) => ({ ...d, id: `go:${d.href}`, group: "Go to" as const })),
    ...settingsPagesFor(user).map((p) => ({
      id: `go:${p.href}`,
      group: "Go to" as const,
      label: p.label,
      hint: "Settings",
      keywords: ["settings", ...p.description.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3)],
      href: p.href,
    })),
  ];
  const actions: PaletteCommand[] = [
    ...(can(user, "jobs.create") ? [{ id: "do:new-job", label: "New job", keywords: ["create", "opening", "requisition"], href: "/jobs/new" }] : []),
    ...(can(user, "candidates.create")
      ? [
          { id: "do:add-candidate", label: "Add candidate…", hint: "Choose a job", keywords: ["new", "create", "person"], action: "add-candidate" as const },
          { id: "do:import", label: "Import candidates", hint: "CSV", keywords: ["upload", "csv", "migrate"], href: "/candidates/import" },
        ]
      : []),
    ...(can(user, "templates.manage") ? [{ id: "do:new-template", label: "New email template", keywords: ["create", "message"], href: "/templates/new" }] : []),
    ...(can(user, "users.invite") ? [{ id: "do:invite", label: "Invite a teammate", keywords: ["user", "people", "add"], href: "/settings/users" }] : []),
    { id: "do:tour", label: "Take the tour", keywords: ["help", "walkthrough", "onboarding"], href: "/?tour=1" },
    { id: "do:theme", label: "Switch light or dark mode", keywords: ["theme", "dark", "light", "appearance"], action: "toggle-theme" as const },
    { id: "do:shortcuts", label: "Keyboard shortcuts", hint: "?", keywords: ["help", "keys", "hotkeys"], action: "shortcuts" as const },
    { id: "do:sign-out", label: "Sign out", keywords: ["log out", "logout", "exit"], action: "sign-out" as const },
  ].map((a) => ({ ...a, group: "Actions" as const }));
  return [...go, ...actions];
}

/** Lowercase without accents, so "jose" finds "José". */
export function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

/**
 * How well `query` matches `label` (plus extra keywords), 0 for no match. Every word typed must
 * appear somewhere; matches at the start of the label or of a word rank above ones mid-word.
 */
export function matchScore(query: string, label: string, keywords: readonly string[] = []): number {
  const q = normalize(query);
  if (!q) return 1;
  const name = normalize(label);
  const haystack = `${name} ${keywords.map(normalize).join(" ")}`;
  const words = haystack.split(/[^a-z0-9]+/).filter(Boolean);
  let score = name.startsWith(q) ? 100 : name.includes(q) ? 40 : 0;
  for (const token of q.split(/\s+/)) {
    if (!haystack.includes(token)) return 0;
    score += words.some((w) => w.startsWith(token)) ? 10 : 1;
  }
  return score;
}

/** Items matching the query, best first; ties keep their original order. */
export function rankMatches<T>(items: readonly T[], query: string, text: (item: T) => { label: string; keywords?: readonly string[] }): T[] {
  if (!normalize(query)) return [...items];
  return items
    .map((item, index) => {
      const t = text(item);
      return { item, index, score: matchScore(query, t.label, t.keywords) };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((m) => m.item);
}

/** Fewer than this many characters doesn't search candidates (too broad to be useful). */
export const CANDIDATE_QUERY_MIN = 2;
export const CANDIDATE_RESULT_LIMIT = 8;
export const CANDIDATE_DEBOUNCE_MS = 180;

type KeyLike = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };

/** Ctrl+K on Windows and Linux, Cmd+K on macOS. Either works everywhere. */
export function isPaletteShortcut(e: KeyLike): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";
}

/** "?" opens the shortcut list. Callers skip it while someone is typing. */
export function isShortcutsKey(e: KeyLike): boolean {
  return e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey;
}

export type Shortcut = { keys: string[][]; description: string };

/** Every keyboard shortcut in the app, for the "?" sheet. `mod` is shown as ⌘ or Ctrl. */
export function shortcutGroups(mac: boolean): { title: string; shortcuts: Shortcut[] }[] {
  const mod = mac ? "⌘" : "Ctrl";
  return [
    {
      title: "Anywhere",
      shortcuts: [
        { keys: [[mod, "K"]], description: "Open the command palette" },
        { keys: [["?"]], description: "Show keyboard shortcuts" },
      ],
    },
    {
      title: "Command palette",
      shortcuts: [
        { keys: [["↑"], ["↓"]], description: "Move between results" },
        { keys: [["Enter"]], description: "Open the highlighted result" },
        { keys: [["Tab"]], description: "Stays inside the palette" },
        { keys: [["Esc"]], description: "Close, or go back from choosing a job" },
      ],
    },
    {
      title: "Candidate profile",
      shortcuts: [
        { keys: [["j"], ["↓"]], description: "Next candidate in the list" },
        { keys: [["k"], ["↑"]], description: "Previous candidate in the list" },
      ],
    },
    {
      title: "Menus, drawers, and the tour",
      shortcuts: [
        { keys: [["↑"], ["↓"]], description: "Move through a menu" },
        { keys: [["←"], ["→"]], description: "Previous or next tour step" },
        { keys: [["Esc"]], description: "Close a menu, drawer, or the tour" },
      ],
    },
  ];
}
