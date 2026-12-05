import { listHiresPage, loadHire } from "@/lib/api/data";
import { hireError } from "@/lib/api/hire-errors";
import { ApiError, apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { createHireForApplication } from "@/lib/hires";
import { hireDetailsFromBody } from "@/lib/api/hire-body";

export const GET = apiHandler(routes.listHires, async ({ user, query }) => listHiresPage(user, query));

export const POST = apiHandler(routes.createHire, async ({ user, key, actorType, body }) => {
  const { application_id, ...details } = body;
  const result = await createHireForApplication(user, application_id, hireDetailsFromBody(details), { actorType, apiKeyId: key.id });
  if (!result.ok) throw hireError(result);
  if (!result.created) throw new ApiError("conflict", "A hire record already exists for this application.");
  return loadHire(user, result.hire.id);
});
