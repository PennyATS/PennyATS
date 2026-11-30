export const dynamic = "force-dynamic";

/** Process liveness only. Dependency health belongs to /api/ready. */
export async function GET() {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
