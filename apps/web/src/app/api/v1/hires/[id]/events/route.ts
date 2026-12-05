import { loadHireEvents } from "@/lib/api/data";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const GET = apiHandler(routes.listHireEvents, async ({ user, params }) => loadHireEvents(user, params.id));
