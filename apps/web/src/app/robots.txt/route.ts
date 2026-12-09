import { requestOriginKind } from "@/lib/origin-request";
import { getOrigins, normalizeAssetPrefix } from "@/lib/origins";

export const dynamic = "force-dynamic";

/**
 * robots.txt follows the origin that answered (#333). The staff origin disallows everything. The
 * public origin allows /careers and points at the sitemap. With one origin, careers is allowed and
 * the signed-in app is not. When a main site forwards only /careers*, its own robots.txt applies
 * and should link to the sitemap (docs/careers.md).
 */
export async function GET() {
  const kind = await requestOriginKind();
  const origins = getOrigins();
  const assetPrefix = normalizeAssetPrefix(process.env.CAREERS_ASSET_PREFIX);
  const lines =
    kind === "staff"
      ? ["User-agent: *", "Disallow: /"]
      : ["User-agent: *", "Allow: /careers", "Allow: /_next/static/", ...(assetPrefix ? [`Allow: ${assetPrefix}/_next/static/`] : []), "Disallow: /", ...(origins.public ? [``, `Sitemap: ${origins.public}/careers/sitemap.xml`] : [])];
  return new Response(`${lines.join("\n")}\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
