import { and, eq } from "drizzle-orm";

import { auditLog, candidateAliases, candidates } from "@pennyats/db";
import { getRouteUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { canSeeCandidate } from "@/lib/hiring";
import { resumeDownloadAllowed } from "@/lib/malware-scan";
import { storage } from "@/lib/storage";
import { isUuid } from "@/lib/validation";
import { safeResumeDownloadName } from "@/lib/resume-content";

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  rtf: "application/rtf",
};

/** Download a candidate's resume. Signed-in users with access to the candidate only. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getRouteUser();
  if (!user) return new Response("Not found", { status: 404 });
  if (!isUuid(id) || !(await canSeeCandidate(user, id))) return new Response("Not found", { status: 404 });

  // `?previous=<id>` downloads the resume of a profile that was merged into this one (#311).
  const previous = new URL(request.url).searchParams.get("previous");
  let alias: { key: string | null; name: string | null; scanStatus: string | null } | undefined;
  if (previous) {
    if (!isUuid(previous)) return new Response("Not found", { status: 404 });
    const [row] = await db().select({ key: candidateAliases.resumeKey, name: candidateAliases.resumeName, snapshot: candidateAliases.snapshot })
      .from(candidateAliases).where(and(eq(candidateAliases.id, previous), eq(candidateAliases.candidateId, id)));
    if (!row) return new Response("Not found", { status: 404 });
    const status = (row.snapshot as { resumeScanStatus?: unknown }).resumeScanStatus;
    alias = { key: row.key, name: row.name, scanStatus: typeof status === "string" ? status : null };
  }

  const [candidate] = alias ? [alias] : await db()
    .select({
      key: candidates.resumeKey,
      name: candidates.resumeName,
      scanStatus: candidates.resumeScanStatus,
    })
    .from(candidates)
    .where(eq(candidates.id, id));
  if (!candidate?.key) return new Response("Not found", { status: 404 });

  if (!resumeDownloadAllowed(candidate.scanStatus)) {
    await db().insert(auditLog).values({
      action: "resume_download_denied",
      actorId: user.id,
      data: { candidateId: id, status: candidate.scanStatus },
    });
    return new Response("Not found", { status: 404 });
  }

  const bytes = await storage.get(candidate.key);
  if (!bytes) return new Response("Not found", { status: 404 });

  const ext = candidate.key.split(".").pop() ?? "";
  const fileName = safeResumeDownloadName(candidate.name, ext);
  const asciiName = fileName.replace(/[^\x20-\x7e]/g, "_");
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      // Always download rather than render inline, so an uploaded file can't run in our origin.
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
