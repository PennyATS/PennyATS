import { loadHire } from "@/lib/api/data";
import { hireDetailsFromBody } from "@/lib/api/hire-body";
import { hireError } from "@/lib/api/hire-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { updateHireDetails } from "@/lib/hires";

export const GET = apiHandler(routes.getHire, async ({ user, params }) => loadHire(user, params.id));

export const PATCH = apiHandler(routes.updateHire, async ({ user, key, actorType, params, body }) => {
  const result = await updateHireDetails(user, params.id, hireDetailsFromBody(body), { actorType, apiKeyId: key.id });
  if (!result.ok) throw hireError(result);
  return loadHire(user, params.id);
});
