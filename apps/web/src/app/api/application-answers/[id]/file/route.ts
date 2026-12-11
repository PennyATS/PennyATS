import { eq } from "drizzle-orm";
import { applicationAnswers, applications } from "@pennyats/db";
import { getRouteUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { canSeeJob } from "@/lib/hiring";
import { can } from "@/lib/permissions";
import { resumeDownloadAllowed } from "@/lib/malware-scan";
import { storage } from "@/lib/storage";
import { isUuid } from "@/lib/validation";
import { safeResumeDownloadName } from "@/lib/resume-content";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getRouteUser();
  const { id } = await params;
  const missing = () => new Response("Not found", { status: 404 });
  if (!user || !isUuid(id)) return missing();
  const [row] = await db().select({ answer: applicationAnswers, jobId: applications.jobId }).from(applicationAnswers)
    .innerJoin(applications, eq(applications.id, applicationAnswers.applicationId)).where(eq(applicationAnswers.id, id));
  if (!row || !can(user, "candidates.view", { jobId: row.jobId }) || !(await canSeeJob(user, row.jobId))) return missing();
  const a = row.answer;
  if (!a.fileKey || !resumeDownloadAllowed(a.fileScanStatus)) return missing();
  const bytes = await storage.get(a.fileKey);
  if (!bytes) return missing();
  const name = safeResumeDownloadName(a.fileName, a.fileKey.split(".").pop() ?? "");
  return new Response(Buffer.from(bytes), { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
  } });
}
