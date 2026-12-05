import { Suspense } from "react";
import { asc, eq, inArray } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { ProductTour } from "@/components/product-tour";
import { AssistantWidget } from "@/components/assistant-widget";
import { TopNav } from "@/components/top-nav";
import { TimeZoneProvider } from "@/components/local-time";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { visibleJobIds } from "@/lib/hiring";
import { getOnboarding } from "@/lib/onboarding";
import { loadNotifications } from "@/lib/notifications";
import { tourVariantForRole } from "@/lib/product-tour";
import { isAiFeatureOn } from "@/lib/ai";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Pages and server actions also check auth themselves; a layout check alone isn't enough.
  const user = await requireUser();
  const [inbox, onboarding, ids, assistantOn] = await Promise.all([
    loadNotifications(user.id, 8),
    getOnboarding(user.id),
    visibleJobIds(user),
    isAiFeatureOn("assistant"),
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
      <main className="min-w-0 flex-1 p-6 md:p-10">{children}</main>
      </TimeZoneProvider>
      <Suspense fallback={null}>
        <ProductTour
          variant={tourVariantForRole(user.role)}
          autoStart={!onboarding.tourSeenAt}
          sampleJobId={sampleJobId}
        />
      </Suspense>
      {assistantOn && <AssistantWidget />}
    </div>
  );
}
