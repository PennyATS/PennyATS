import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { db } from "@/lib/db";
import { publicUrl } from "@/lib/origins";

// Reads live job data on every request (and keeps the build from needing a database).
export const dynamic = "force-dynamic";

export async function generateMetadata() {
  // Canonical is always the public origin, so the staff host never competes with it in search (#333).
  return { title: "Careers", alternates: { canonical: publicUrl("/careers") } };
}

export default async function CareersPage() {
  const open = await db()
    .select({ slug: jobs.slug, title: jobs.title, department: jobs.department, location: jobs.location })
    .from(jobs)
    .where(and(eq(jobs.status, "open"), eq(jobs.confidential, false)))
    .orderBy(asc(jobs.department), asc(jobs.title));

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Open roles</h1>
      {open.length === 0 ? (
        <p className="muted mt-4 text-sm">No open roles right now. Check back soon.</p>
      ) : (
        <ul className="mt-6 space-y-3">
          {open.map((job) => (
            <li key={job.slug}>
              <Link
                href={`/careers/${job.slug}`}
                className="card block min-h-14 space-y-1 hover:border-[color:var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--accent)]"
              >
                <span className="font-medium">{job.title}</span>
                <span className="muted block text-sm">
                  {[job.department, job.location].filter(Boolean).join(" · ")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
