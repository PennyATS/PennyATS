import { loadHire } from "@/lib/api/data";
import { hireError } from "@/lib/api/hire-errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";
import { startHire } from "@/lib/hires";

export const POST = apiHandler(routes.startHire, async ({ user, key, actorType, params }) => {
  const result = await startHire(user, params.id, { actorType, apiKeyId: key.id });
  if (!result.ok) throw hireError(result);
  return loadHire(user, params.id);
});
