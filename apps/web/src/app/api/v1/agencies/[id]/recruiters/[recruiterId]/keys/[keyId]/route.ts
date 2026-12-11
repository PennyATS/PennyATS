import { revokeAgencyApiKeyAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const DELETE = apiHandler(routes.revokeAgencyApiKey, async (ctx) =>
  mapAgencyAdminErrors(() =>
    revokeAgencyApiKeyAdmin(ctx.params.id, ctx.params.recruiterId, ctx.params.keyId, apiAuditActor(ctx)),
  ),
);
