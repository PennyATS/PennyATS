import { ApiError } from "./handler";
import type { HireFailure } from "../hires";

const CODES = { not_found: "not_found", forbidden: "forbidden", invalid: "invalid_request", conflict: "conflict" } as const;

/** Turn a failed hire operation into the API's error response. */
export function hireError(failure: HireFailure): ApiError {
  return new ApiError(CODES[failure.code], failure.message);
}
