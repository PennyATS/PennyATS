import { getAgencyPortalSettings, updateAgencyPortalSettings } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const GET = apiHandler(routes.getAgencySettings, async () => {
  const s = await getAgencyPortalSettings();
  return { ownership_days: s.ownershipDays };
});

export const PATCH = apiHandler(routes.updateAgencySettings, async (ctx) =>
  mapAgencyAdminErrors(async () => {
    const s = await updateAgencyPortalSettings(ctx.body.ownership_days, apiAuditActor(ctx));
    return { ownership_days: s.ownershipDays };
  }),
);
