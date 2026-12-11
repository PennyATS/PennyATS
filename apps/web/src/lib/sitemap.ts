/** Pure sitemap builder (#333). XML-escapes every URL; lastmod is a date only. */
export type SitemapEntry = { loc: string; lastmod?: Date | string | null };

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function sitemapXml(entries: SitemapEntry[]): string {
  const rows = entries.map((entry) => {
    const lastmod = entry.lastmod ? new Date(entry.lastmod).toISOString().slice(0, 10) : null;
    return `  <url><loc>${escapeXml(entry.loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`;
}
