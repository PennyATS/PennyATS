import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { createRateLimiter } from "@/lib/rate-limit";
import { parseResumeForPrefill } from "@/lib/resume-parsing";

const staffPrefillLimiter = createRateLimiter({
  limit: 60,
  windowMs: 60 * 60 * 1000,
});

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Ephemeral resume prefill for signed-in recruiters on the Add Candidate form (#315).
 * Validates, scans, and parses in a sandboxed worker; stores nothing.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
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
        prefill: { fullName: null, email: null, phone: null, linkedinUrl: null, profileUrls: [] },
      },
      { status: 429, headers: NO_STORE },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      {
        status: "failed",
        reason: "malformed",
        message: "Upload a resume file to prefill candidate details.",
        prefill: { fullName: null, email: null, phone: null, linkedinUrl: null, profileUrls: [] },
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const file = form.get("resume");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      {
        status: "failed",
        reason: "malformed",
        message: "Choose a non-empty resume file.",
        prefill: { fullName: null, email: null, phone: null, linkedinUrl: null, profileUrls: [] },
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await parseResumeForPrefill(file.name, file.size, bytes);
  return NextResponse.json(result, { status: 200, headers: NO_STORE });
}
