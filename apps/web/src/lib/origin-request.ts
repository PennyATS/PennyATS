import { headers } from "next/headers";
import { ORIGIN_KIND_HEADER, type RequestKind } from "./origins";

/**
 * Which origin the current request arrived on, as decided by the middleware (#333). The middleware
 * overwrites this header on every request it handles, so a client cannot choose its own kind.
 */
export async function requestOriginKind(): Promise<RequestKind> {
  const value = (await headers()).get(ORIGIN_KIND_HEADER);
  return value === "public" || value === "staff" ? value : "single";
}
