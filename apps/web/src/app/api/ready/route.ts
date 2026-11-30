import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { checkReadiness } from "@/lib/readiness";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

/** Public readiness: component names and booleans only, with no exception text. */
export async function GET() {
  const result = await checkReadiness({
    database: () => db().execute(sql`select 1`),
    storage: () => storage.check(),
  });
  return Response.json(result, { status: result.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
