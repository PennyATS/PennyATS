import { inviteAgencyRecruiterAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const POST = apiHandler(routes.inviteAgencyRecruiter, async (ctx) =>
  mapAgencyAdminErrors(() =>
    inviteAgencyRecruiterAdmin(
      ctx.params.id,
      { email: ctx.body.email, name: ctx.body.name },
      apiAuditActor(ctx),
    ),
  ),
);
