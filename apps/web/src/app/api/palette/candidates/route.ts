import { getCurrentUser } from "@/lib/auth";
import { paletteCandidates } from "@/lib/command-palette-data";
import { createRateLimiter } from "@/lib/rate-limit";

const headers = { "Cache-Control": "private, no-store" };
// Typing is debounced in the browser; this only stops a script from hammering search.
const allow = createRateLimiter({ limit: 120, windowMs: 60_000 });

/** Candidate search for the command palette: the Candidates page's first results for `?q=` (#249). */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in to continue." }, { status: 401, headers });
  if (!allow(user.id)) return Response.json({ error: "Too many searches. Wait a moment and try again." }, { status: 429, headers });
  const candidates = await paletteCandidates(user, new URL(request.url).searchParams.get("q") ?? "");
  if (!candidates) return Response.json({ error: "Your role doesn't include candidate search." }, { status: 403, headers });
  return Response.json({ candidates }, { headers });
}
