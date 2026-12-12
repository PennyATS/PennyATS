import { revokeAgencyJobAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const DELETE = apiHandler(routes.revokeAgencyJob, async (ctx) =>
  mapAgencyAdminErrors(() => revokeAgencyJobAdmin(ctx.params.id, ctx.params.jobId, apiAuditActor(ctx))),
);
