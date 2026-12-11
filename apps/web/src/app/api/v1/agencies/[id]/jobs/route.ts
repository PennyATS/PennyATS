import { assignAgencyJobAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const POST = apiHandler(routes.assignAgencyJob, async (ctx) =>
  mapAgencyAdminErrors(() => assignAgencyJobAdmin(ctx.params.id, ctx.body.job_id, apiAuditActor(ctx))),
);
