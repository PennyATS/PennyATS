import { setAgencyRecruiterActiveAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const PATCH = apiHandler(routes.updateAgencyRecruiter, async (ctx) =>
  mapAgencyAdminErrors(() =>
    setAgencyRecruiterActiveAdmin(ctx.params.id, ctx.params.recruiterId, ctx.body.active, apiAuditActor(ctx)),
  ),
);
