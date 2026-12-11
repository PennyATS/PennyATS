import { NextResponse } from "next/server";
import { getRouteUser } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { createRateLimiter } from "@/lib/rate-limit";
import { parseResumeForPrefill, readBoundedResumeUpload } from "@/lib/resume-parsing";

const staffPrefillLimiter = createRateLimiter({
  limit: 60,
  windowMs: 60 * 60 * 1000,
});

const NO_STORE = { "Cache-Control": "no-store" };
const EMPTY_PREFILL = { fullName: null, email: null, phone: null, linkedinUrl: null, profileUrls: [] };

/**
 * Ephemeral resume prefill for signed-in recruiters on the Add Candidate form (#315).
 * Uses `getRouteUser()` so overdue MFA enrollment is enforced, then validates, scans,
 * and parses in a sandboxed worker; stores nothing.
 */
export async function POST(request: Request) {
  const user = await getRouteUser();
  if (!user) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE });
  }
  if (!can(user, "candidates.create") && !can(user, "candidates.edit")) {
    return NextResponse.json({ error: "You don't have permission to add candidates." }, { status: 403, headers: NO_STORE });
  }
  if (!staffPrefillLimiter(user.id)) {
    return NextResponse.json(
      {
        status: "failed",
        reason: "worker_error",
        message: "Too many resume prefill requests. You can still enter candidate details manually.",
        prefill: EMPTY_PREFILL,
      },
      { status: 429, headers: NO_STORE },
    );
  }

  const upload = await readBoundedResumeUpload(request);
  if (!upload.ok) {
    return NextResponse.json(
      {
        status: "failed",
        reason: upload.reason,
        message: upload.message,
        prefill: EMPTY_PREFILL,
      },
      { status: upload.httpStatus, headers: NO_STORE },
    );
  }

  const result = await parseResumeForPrefill(upload.fileName, upload.size, upload.bytes);
  return NextResponse.json(result, { status: 200, headers: NO_STORE });
}
