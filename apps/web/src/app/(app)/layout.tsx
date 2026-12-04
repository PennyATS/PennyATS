import { Suspense } from "react";
import { asc, eq, inArray } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { ProductTour } from "@/components/product-tour";
import { TopNav } from "@/components/top-nav";
import { TimeZoneProvider } from "@/components/local-time";
import Link from "next/link";
import { daysUntil } from "@/lib/account-security";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { visibleJobIds } from "@/lib/hiring";
import { getOnboarding } from "@/lib/onboarding";
import { loadNotifications } from "@/lib/notifications";
import { tourVariantForRole } from "@/lib/product-tour";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Pages and server actions also check auth themselves; a layout check alone isn't enough.
  // The layout lets people who must enroll in two-factor sign-in reach Account security; every page
  // and action sends them there itself once the grace period is over (`requireUser`, #234).
  const user = await requireUser(undefined, { allowMfaEnrollment: true });
  const [inbox, onboarding, ids] = await Promise.all([
    loadNotifications(user.id, 8),
    getOnboarding(user.id),
    visibleJobIds(user),
  ]);

  let sampleJobId: string | null = null;
  if (ids === null || ids.length > 0) {
    const [row] = await db()
      .select({ id: jobs.id })
      .from(jobs)
      .where(ids ? inArray(jobs.id, ids) : eq(jobs.status, "open"))
      .orderBy(asc(jobs.createdAt))
      .limit(1);
    sampleJobId = row?.id ?? null;
    if (!sampleJobId && ids === null) {
      const [any] = await db().select({ id: jobs.id }).from(jobs).orderBy(asc(jobs.createdAt)).limit(1);
      sampleJobId = any?.id ?? null;
    }
  }

  return (
    <div className="flex min-h-screen flex-col">
      <TimeZoneProvider timeZone={user.timeZone}>
      <TopNav
        user={{ name: user.name, avatarColor: user.avatarColor, role: user.role, roleName: user.roleName, permissions: user.permissions }}
        notifications={{
          unread: inbox.unread,
          rows: inbox.rows.map((n) => ({ id: n.id, text: n.text, read: n.read, at: n.createdAt.toISOString() })),
        }}
      />
      {user.mfaEnrollment && !user.mfaEnrollment.overdue && (
        <div role="status" className="border-b border-[var(--border)] bg-[var(--surface)] px-6 py-2 text-sm md:px-10">
          Your workspace requires two-factor sign-in
          {user.mfaEnrollment.deadline ? ` within ${daysUntil(new Date(user.mfaEnrollment.deadline), new Date())} days` : ""}.{" "}
          <Link href="/settings/security" className="link font-medium">Set it up now</Link>
        </div>
      )}
      <main className="min-w-0 flex-1 p-6 md:p-10">{children}</main>
      </TimeZoneProvider>
      <Suspense fallback={null}>
        <ProductTour
          variant={tourVariantForRole(user.role)}
          autoStart={!onboarding.tourSeenAt}
          sampleJobId={sampleJobId}
        />
      </Suspense>
    </div>
  );
}
