import { getAgencyAdmin, updateAgencyAdmin } from "@/lib/agency-admin";
import { apiAuditActor, mapAgencyAdminErrors } from "@/lib/api/agency-errors";
import { apiHandler, notFound } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const GET = apiHandler(routes.getAgency, async (ctx) => {
  const agency = await getAgencyAdmin(ctx.params.id);
  if (!agency) throw notFound("Agency");
  return agency;
});

export const PATCH = apiHandler(routes.updateAgency, async (ctx) =>
  mapAgencyAdminErrors(() =>
    updateAgencyAdmin(
      ctx.params.id,
      {
        name: ctx.body.name,
        active: ctx.body.active,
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
