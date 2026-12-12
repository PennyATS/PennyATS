import { listWorkflowRulesPage } from "@/lib/workflow-rules";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/routes";

export const GET = apiHandler(routes.listWorkflowRules, async ({ query }) => listWorkflowRulesPage(query));
