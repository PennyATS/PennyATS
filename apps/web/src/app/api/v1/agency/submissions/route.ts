import { z } from "zod";
import { submitAgencyCandidate } from "@/lib/agency-submissions";
import { agencyApiHandler } from "@/lib/api/agency-handler";
import { ApiError } from "@/lib/api/handler";

const SubmitBody = z.strictObject({
  job_id: z.string().max(64),
  full_name: z.string().max(200),
  email: z.string().max(254),
  phone: z.string().max(40).nullable().optional(),
  linkedin_url: z.string().max(500).nullable().optional(),
  location: z.string().max(120).nullable().optional(),
});

export const POST = agencyApiHandler(
  "agency.submissions.create",
  async (ctx) => {
    let raw: unknown;
    try {
      raw = await ctx.request.json();
    } catch {
      throw new ApiError("invalid_request", "Send a JSON body with Content-Type: application/json.");
    }
    const parsed = SubmitBody.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", "Invalid request body.");
    }

    const res = await submitAgencyCandidate({
      recruiter: ctx.recruiter,
      actor: ctx.auditActor,
      input: {
        jobId: parsed.data.job_id,
        fullName: parsed.data.full_name,
        email: parsed.data.email,
        phone: parsed.data.phone ?? null,
        linkedinUrl: parsed.data.linkedin_url ?? null,
        location: parsed.data.location ?? null,
      },
    });

    if (res.ok) return res.receipt;
    if (res.kind === "validation") throw new ApiError("invalid_request", res.error);
    if (res.kind === "rate_limited") throw new ApiError("rate_limited", res.error);
    if (res.kind === "denied") throw new ApiError("forbidden", res.error);
    return Response.json(res.receipt, { status: 409, headers: { "Cache-Control": "no-store" } });
  },
  201,
);
