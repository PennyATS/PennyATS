import { headers } from "next/headers";
import { and, asc, eq } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { domainFindings } from "@/lib/domain-check";
import { getOrigins, jobPublicUrl, normalizeAssetPrefix, publicUrl, staffUrl } from "@/lib/origins";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function DomainSettingsPage() {
  await requireUser("settings.manage");
  const origins = getOrigins();
  const h = await headers();
  const seen = {
    host: h.get("host"),
    forwardedHost: h.get("x-forwarded-host"),
    forwardedProto: h.get("x-forwarded-proto"),
    forwardedFor: h.get("x-forwarded-for"),
  };
  const [sample] = await db()
    .select({ slug: jobs.slug })
    .from(jobs)
    .where(and(eq(jobs.status, "open"), eq(jobs.confidential, false)))
    .orderBy(asc(jobs.slug))
    .limit(1);
  const assetPrefix = normalizeAssetPrefix(process.env.CAREERS_ASSET_PREFIX);
  const findings = domainFindings({ origins, seen, assetPrefix });
  const problems = findings.filter((f) => f.level === "problem");
  const notes = findings.filter((f) => f.level === "note");

  const rows: [string, string][] = [
    ["Staff origin (APP_URL)", origins.staff ?? "Not set"],
    ["Public origin (PUBLIC_CAREERS_URL)", origins.public ? `${origins.public}${origins.split ? "" : " (same as the staff origin)"}` : "Not set"],
    ["Mode", origins.split ? "Two origins: careers is served on the public origin, the app on the staff origin" : "One origin"],
    ["Asset prefix (CAREERS_ASSET_PREFIX)", assetPrefix || "None"],
  ];
  const links: [string, string][] = [
    ["Careers page", publicUrl("/careers")],
    ["Sample job posting URL (used in JobPosting data and canonical tags)", jobPublicUrl(sample?.slug ?? "example-role")],
    ["Sitemap", publicUrl("/careers/sitemap.xml")],
    ["Staff invite and reset links start with", staffUrl("/invite/")],
    ["Candidate scheduling links start with", publicUrl("/book/")],
  ];
  const headerRows: [string, string][] = [
    ["Host", seen.host ?? "Not received"],
    ["X-Forwarded-Host", seen.forwardedHost ?? "Not received"],
    ["X-Forwarded-Proto", seen.forwardedProto ?? "Not received"],
    ["X-Forwarded-For", seen.forwardedFor ?? "Not received"],
  ];

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Domain check</h1>
      <p className="muted mt-1 text-sm">
        Which addresses this workspace uses, and what your proxy is sending. Setup steps are in docs/careers.md.
      </p>

      <section className="card mt-6 space-y-2 text-sm" aria-labelledby="problems-heading">
        <h2 id="problems-heading" className="font-semibold">Things to fix</h2>
        {problems.length === 0 ? (
          <p>No problems found for this request.</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5">
            {problems.map((f) => <li key={f.text}>{f.text}</li>)}
          </ul>
        )}
        {notes.length > 0 && (
          <>
            <h3 className="pt-2 font-medium">Notes</h3>
            <ul className="muted list-disc space-y-1 pl-5">
              {notes.map((f) => <li key={f.text}>{f.text}</li>)}
            </ul>
          </>
        )}
      </section>

      <Table title="Configured addresses" rows={rows} />
      <Table title="Links PennyATS will generate" rows={links} />
      <Table title="Headers this request arrived with" rows={headerRows} />
      <p className="muted mt-3 text-xs">
        Open this page through your staff address. The headers shown are the ones PennyATS received for this page view, so they show what your proxy sends for staff traffic.
      </p>
    </div>
  );
}

function Table({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <section className="card mt-4 text-sm">
      <h2 className="font-semibold">{title}</h2>
      <dl className="mt-2 space-y-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="muted">{label}</dt>
            <dd className="break-all font-mono text-xs">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
