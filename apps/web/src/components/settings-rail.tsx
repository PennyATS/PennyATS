"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type RailGroup = { group: string; pages: { href: string; label: string }[] };

/** Left rail for every settings page (#100), grouped like the hub. */
export function SettingsRail({ groups }: { groups: RailGroup[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="space-y-5 lg:sticky lg:top-24">
      <Link
        href="/settings"
        aria-current={pathname === "/settings" ? "page" : undefined}
        className={`block rounded-md px-3 py-2 text-[13px] ${pathname === "/settings" ? "bg-[var(--surface)] font-semibold shadow-[0_0_0_1px_var(--border)]" : "text-[var(--muted)] hover:bg-[var(--table-hover)]"}`}
      >
        All settings
      </Link>
      {groups.map(({ group, pages }) => (
        <div key={group}>
          <div className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{group}</div>
          <ul className="flex gap-1 overflow-x-auto lg:flex-col">
            {pages.map((p) => {
              const active = pathname === p.href || pathname.startsWith(`${p.href}/`);
              return (
                <li key={p.href}>
                  <Link
                    href={p.href}
                    aria-current={active ? "page" : undefined}
                    className={`relative flex items-center whitespace-nowrap rounded-md px-3 py-2 text-[13px] ${
                      active ? "bg-[var(--surface)] font-semibold shadow-[0_0_0_1px_var(--border)]" : "text-[var(--muted)] hover:bg-[var(--table-hover)]"
                    }`}
                  >
                    {active && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-[3px] rounded-r bg-[var(--accent)]" />}
                    {p.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
