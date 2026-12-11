import { NextResponse } from "next/server";
import { isDemoMode } from "@/lib/demo";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";
import { parseResumeForPrefill, readBoundedResumeUpload } from "@/lib/resume-parsing";

const prefillLimiter = createRateLimiter({
  limit: isDemoMode() ? 10 : 20,
  windowMs: 60 * 60 * 1000,
});

const NO_STORE = { "Cache-Control": "no-store" };
const EMPTY_PREFILL = { fullName: null, email: null, phone: null, linkedinUrl: null, profileUrls: [] };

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
