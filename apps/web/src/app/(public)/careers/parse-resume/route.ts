import { NextResponse } from "next/server";
import { isDemoMode } from "@/lib/demo";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";
import { parseResumeForPrefill } from "@/lib/resume-parsing";

const prefillLimiter = createRateLimiter({
  limit: isDemoMode() ? 10 : 20,
  windowMs: 60 * 60 * 1000,
});

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Ephemeral resume prefill for the public careers apply form (#315).
 * Runs under `/careers/` so split-origin public careers deployments allow it with same-site
 * Origin enforcement (#333). Validates, scans, and parses in a sandboxed worker; stores nothing.
 */
export async function POST(request: Request) {
  const ip = await clientIp();
  if (!prefillLimiter(ip)) {
    return NextResponse.json(
      {
        status: "failed",
        reason: "worker_error",
        message: "Too many resume prefill requests. You can still fill in your details manually.",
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
        message: "Upload a resume file to prefill your details.",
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
