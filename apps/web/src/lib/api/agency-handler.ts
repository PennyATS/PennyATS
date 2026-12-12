/**
 * Route handler wrapper for external agency REST endpoints (/api/v1/agency/*).
 * Authenticates ONLY `pata_` agency API keys bound to an active recruiter in an active agency.
 * Never populates employee actor context or accepts client-supplied agency IDs as proof.
 */
import { lookupAgencyApiKey, type AgencyRecruiterSession } from "../agency-auth";
import { recordAgencyAudit, type AgencyAuditActor } from "../agency-audit";
import { withRequestScope } from "../db-context";
import { DEMO_LIMITS, isDemoMode } from "../demo";
import { createRateLimiter } from "../rate-limit";
import { agentName, ApiError, errorResponse } from "./handler";
import { bearerToken } from "./keys";

const NO_STORE = { "Cache-Control": "no-store" };
const perMinute = isDemoMode()
  ? DEMO_LIMITS.apiPerMinute
  : Math.max(1, Number(process.env.API_RATE_LIMIT_PER_MINUTE) || 300);
const allowAgencyKey = createRateLimiter({ limit: perMinute, windowMs: 60_000 });
const allowBadAgencyAuth = createRateLimiter({ limit: 30, windowMs: 60_000 });

export type AgencyApiContext = {
  request: Request;
  recruiter: AgencyRecruiterSession;
  key: { id: string; name: string; prefix: string };
  auditActor: AgencyAuditActor;
  params: Record<string, string | string[]>;
};

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export function agencyApiHandler(
  operation: string,
  fn: (ctx: AgencyApiContext) => Promise<unknown>,
  status: 200 | 201 = 200,
) {
  return (request: Request, context: { params: Promise<Record<string, string | string[]>> }): Promise<Response> =>
    withRequestScope(() => handle(request, context));

  async function handle(request: Request, context: { params: Promise<Record<string, string | string[]>> }): Promise<Response> {
    const agent = agentName(request.headers.get("x-pennyats-agent"));
    const channel = agent ? "mcp" : "rest";
    const baseActor: AgencyAuditActor = {
      actorId: null,
      actorType: agent ? "agency_agent" : "agency_api_key",
      channel,
      agent,
    };

    try {
      const token = bearerToken(request.headers.get("authorization"));
      if (!token) {
        return errorResponse("unauthorized", "Send an agency API key as `Authorization: Bearer <key>`.", undefined, {
          "WWW-Authenticate": 'Bearer realm="pennyats-agency"',
        });
      }

      const ip = clientIp(request);
      const found = await lookupAgencyApiKey(token);
      if (!found.ok) {
        if (!allowBadAgencyAuth(ip)) {
          return errorResponse("rate_limited", "Too many failed attempts.", undefined, { "Retry-After": "60" });
        }
        await recordAgencyAudit({
          actor: baseActor,
          action: "agency_access_denied",
          operation,
          outcome: "denied",
          agencyId: found.agencyId ?? null,
          recruiterId: found.recruiterId ?? null,
          resourceType: "agency_api",
          resourceId: found.keyId ?? null,
          meta: { reason: found.reason },
        });
        const message =
          found.reason === "expired"
            ? "This agency API key has expired."
            : found.reason === "revoked"
              ? "This agency API key was revoked."
              : found.reason === "inactive"
                ? "This agency recruiter or agency is inactive."
                : "Invalid agency API key.";
        return errorResponse("unauthorized", message, undefined, {
          "WWW-Authenticate": 'Bearer realm="pennyats-agency", error="invalid_token"',
        });
      }

      if (!allowAgencyKey(found.key.id)) {
        return errorResponse("rate_limited", `Rate limit is ${perMinute} requests a minute per key.`, undefined, {
          "Retry-After": "60",
        });
      }

      const params = await context.params;
      const result = await fn({
        request,
        recruiter: found.recruiter,
        key: found.key,
        auditActor: baseActor,
        params,
      });
      if (result instanceof Response) return result;
      return Response.json(result, { status, headers: NO_STORE });
    } catch (err) {
      if (err instanceof ApiError) {
        return errorResponse(err.code, err.message, err.details);
      }
      console.error(`Agency API ${operation} failed:`, err);
      return errorResponse("internal", "Something went wrong on our end.");
    }
  }
}
