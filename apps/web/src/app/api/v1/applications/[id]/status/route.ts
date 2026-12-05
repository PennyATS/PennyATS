import { loadApplication } from "@/lib/api/data";
import { ApiError, apiHandler, notFound } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { rejectionReasonText } from "@/lib/candidate-review";
import { getRejectionReasons } from "@/lib/org-lists-data";
import { getApplicationFor } from "@/lib/hiring";
import { hireDetailsFromBody } from "@/lib/api/hire-body";
import { parseHireDetails } from "@/lib/hire-rules";
import { can, statusPermission } from "@/lib/permissions";
import { HireOpenError, setApplicationStatus } from "@/lib/pipeline";

export const POST = apiHandler(routes.setApplicationStatus, async ({ user, key, actorType, params, body }) => {
  const app = await getApplicationFor(user, params.id);
  if (!app) throw notFound("Application");
  if (app.status === body.status) throw new ApiError("conflict", `The application is already ${body.status}.`);
  // Same rules as the app: rejections use the standard list, other closes keep free text.
  const reasons = await getRejectionReasons();
  const reason =
    body.status === "rejected"
      ? rejectionReasonText(body.reason?.trim() ?? null, body.note ?? null, reasons)
      : body.status === "active"
        ? null
        : body.reason?.trim() || null;
  if (body.status === "rejected" && !reason) {
    throw new ApiError("invalid_request", "Rejecting needs a standard reason.", { allowed_reasons: reasons });
  }
  // Hiring and rejecting are separate from moving (the app checks the same with statusPermission).
  if (!can(user, statusPermission(body.status), { jobId: app.jobId })) {
    throw new ApiError("forbidden", `The key's user does not have the ${statusPermission(body.status)} permission on this job.`);
  }
  let hireDetails = null;
  if (body.status === "hired" && body.hire) {
    const parsed = parseHireDetails(hireDetailsFromBody(body.hire));
    if (!parsed.ok) throw new ApiError("invalid_request", parsed.error);
    hireDetails = parsed.value;
  }
  let changed;
  try {
    changed = await setApplicationStatus(user, app.id, body.status, reason, { hireDetails, via: { actorType, apiKeyId: key.id } });
  } catch (err) {
    if (err instanceof HireOpenError) throw new ApiError("conflict", err.message);
    throw err;
  }
  if (!changed) throw new ApiError("conflict", "The application changed. Try again.");
  return loadApplication(user, app.id);
});
