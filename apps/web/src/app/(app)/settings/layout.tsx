import { SettingsRail } from "@/components/settings-rail";
import { requireUser } from "@/lib/auth";
import { settingsGroupsFor } from "@/lib/settings-nav";

/** Every settings page shares this rail (#100). Each page still checks its own permission. */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const groups = settingsGroupsFor(user).map(({ group, pages }) => ({ group, pages: pages.map(({ href, label }) => ({ href, label })) }));
  return (
    <div className="grid gap-6 lg:grid-cols-[12.5rem_minmax(0,1fr)]">
      <SettingsRail groups={groups} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
