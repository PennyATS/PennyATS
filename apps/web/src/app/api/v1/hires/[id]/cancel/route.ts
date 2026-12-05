import { loadHire } from "@/lib/api/data";
import { hireError } from "@/lib/api/hire-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { cancelHire } from "@/lib/hires";

export const POST = apiHandler(routes.cancelHire, async ({ user, key, actorType, params, body }) => {
  const result = await cancelHire(user, params.id, body.reason_code, body.note, { actorType, apiKeyId: key.id });
  if (!result.ok) throw hireError(result);
  return loadHire(user, params.id);
});
