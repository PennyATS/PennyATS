import { getCareersBranding, LOGO_TYPES } from "@/lib/careers-branding";
import { extensionOf, storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

/** Public logo for careers pages. No auth — the logo is meant to be shown on /careers. */
export async function GET() {
  const { logoKey } = await getCareersBranding();
  if (!logoKey) return new Response("Not found", { status: 404 });
  const bytes = await storage.get(logoKey);
  if (!bytes) return new Response("Not found", { status: 404 });
  const type = LOGO_TYPES[extensionOf(logoKey)] ?? "application/octet-stream";
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=300",
    },
  });
}
