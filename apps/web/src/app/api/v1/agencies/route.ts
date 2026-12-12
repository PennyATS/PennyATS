import { createAgencyAdmin, getAgencyPortalSettings, listAgenciesAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const GET = apiHandler(routes.listAgencies, async () => {
  const [settings, data] = await Promise.all([getAgencyPortalSettings(), listAgenciesAdmin()]);
  return { ownership_days: settings.ownershipDays, data };
});

export const POST = apiHandler(routes.createAgency, async (ctx) =>
  mapAgencyAdminErrors(() =>
    createAgencyAdmin(
      {
        name: ctx.body.name,
        feeBasis: ctx.body.fee_basis,
        feeRate: ctx.body.fee_rate,
        feeCurrency: ctx.body.fee_currency,
        feeEffectiveDate: ctx.body.fee_effective_date,
        feeTerms: ctx.body.fee_terms,
      },
      apiAuditActor(ctx),
    ),
  ),
);
