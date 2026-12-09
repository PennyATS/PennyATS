import { and, asc, eq } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { db } from "@/lib/db";
import { getOrigins, jobPublicUrl, publicUrl } from "@/lib/origins";
import { sitemapXml } from "@/lib/sitemap";

export const dynamic = "force-dynamic";

/**
 * Sitemap of the careers page and every open, non-confidential job (#333). It lives under /careers
 * so a main site that forwards only /careers* serves it at acme.com/careers/sitemap.xml. URLs always
 * use the public origin, even when this is fetched from the staff host.
 */
export async function GET() {
  if (!getOrigins().public) return new Response("Not found", { status: 404 });
  const open = await db()
    .select({ slug: jobs.slug, updatedAt: jobs.updatedAt })
    .from(jobs)
    .where(and(eq(jobs.status, "open"), eq(jobs.confidential, false)))
    .orderBy(asc(jobs.slug));
  const xml = sitemapXml([
    { loc: publicUrl("/careers") },
    ...open.map((job) => ({ loc: jobPublicUrl(job.slug), lastmod: job.updatedAt })),
  ]);
  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
