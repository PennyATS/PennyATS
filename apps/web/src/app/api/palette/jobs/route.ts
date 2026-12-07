import { getCurrentUser } from "@/lib/auth";
import { paletteJobs } from "@/lib/command-palette-data";

const headers = { "Cache-Control": "private, no-store" };

/** Open jobs for the command palette, limited to what the signed-in person can see (#249). */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in to continue." }, { status: 401, headers });
  return Response.json({ jobs: await paletteJobs(user) }, { headers });
}
