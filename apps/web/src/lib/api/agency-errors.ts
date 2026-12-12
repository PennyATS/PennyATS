import { AgencyAdminError } from "../agency-admin";
import type { AgencyAuditActor } from "../agency-audit";
import { ApiError, type ApiContext } from "./handler";
import type { ApiRoute } from "./routes";

export function apiAuditActor<R extends ApiRoute>(ctx: ApiContext<R>): AgencyAuditActor {
  return {
    actorId: ctx.user.id,
    actorType: ctx.actorType,
    channel: ctx.actorType === "agent" ? "mcp" : "rest",
    agent: ctx.agent,
  };
}

export async function mapAgencyAdminErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AgencyAdminError) {
      throw new ApiError(err.code, err.message);
    }
    throw err;
  }
}
