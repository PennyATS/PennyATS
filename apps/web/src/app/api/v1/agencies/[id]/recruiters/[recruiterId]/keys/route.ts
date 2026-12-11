import { createAgencyApiKeyAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const POST = apiHandler(routes.createAgencyApiKey, async (ctx) =>
  mapAgencyAdminErrors(() =>
    createAgencyApiKeyAdmin(
      ctx.params.id,
      ctx.params.recruiterId,
      { name: ctx.body.name, expiresInDays: ctx.body.expires_in_days },
      apiAuditActor(ctx),
    ),
  ),
);
