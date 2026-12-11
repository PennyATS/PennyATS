"use client";

import { useEffect, useState } from "react";

type Theme = "light" | "dark";
const storageKey = "pennyats:theme";

/** Flip between light and dark and remember the choice. Also used by the command palette. */
export function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  window.dispatchEvent(new Event("pennyats:theme-change"));
  try {
    localStorage.setItem(storageKey, next);
  } catch {
    // A session-only choice still works when storage is unavailable.
  }
}

export function ThemeToggle({ className = "", inMenu = false }: { className?: string; inMenu?: boolean }) {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const sync = () => setTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    sync();
    window.addEventListener("pennyats:theme-change", sync);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      try {
        if (localStorage.getItem(storageKey)) return;
      } catch {
        // The current page can still follow the system when storage is unavailable.
      }
      const next = media.matches ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      setTheme(next);
    };
    media.addEventListener("change", onSystemChange);
    return () => {
      media.removeEventListener("change", onSystemChange);
      window.removeEventListener("pennyats:theme-change", sync);
    };
  }, []);

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
      role={inMenu ? "menuitemcheckbox" : undefined}
      aria-checked={inMenu ? theme === "dark" : undefined}
      aria-pressed={inMenu ? undefined : theme === "dark"}
      className={`inline-flex min-h-8 items-center gap-2 rounded-md border border-current/30 px-2.5 text-xs font-medium text-current hover:bg-[var(--table-hover)] ${className}`}
    >
      <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
      <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
    </button>
  );
}
