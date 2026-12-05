import { loadHire } from "@/lib/api/data";
import { hireError } from "@/lib/api/hire-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { changeHireStatus } from "@/lib/hires";

export const POST = apiHandler(routes.setHireStatus, async ({ user, key, actorType, params, body }) => {
  const result = await changeHireStatus(user, params.id, body.status, body.reason, { actorType, apiKeyId: key.id });
  if (!result.ok) throw hireError(result);
  return loadHire(user, params.id);
});
