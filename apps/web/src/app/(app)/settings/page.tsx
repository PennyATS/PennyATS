import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { hasOrganizationSettings, settingsGroupsFor } from "@/lib/settings-nav";

export default async function SettingsHome() {
  const user = await requireUser();
  const groups = settingsGroupsFor(user);
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <p className="muted mt-1 max-w-2xl text-sm">
        {hasOrganizationSettings(user)
          ? "Your own account, and the workspace settings your role can change."
          : "Your own account. Workspace settings are managed by your admins."}
      </p>
      <div className="mt-6 space-y-8">
        {groups.map(({ group, pages }) => (
          <section key={group} aria-labelledby={`settings-${group}`}>
            <h2 id={`settings-${group}`} className="text-lg font-semibold">{group}</h2>
            <ul className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {pages.map((p) => (
                <li key={p.href}>
                  <Link href={p.href} className="card block h-full hover:shadow-[0_0_0_1px_var(--accent)]">
                    <span className="font-medium">{p.label}</span>
                    <span className="muted mt-1 block text-sm">{p.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
