import assert from "node:assert/strict";
import { test } from "node:test";
import { sitemapXml } from "./sitemap";

test("sitemap lists each URL with an escaped loc and a date-only lastmod", () => {
  const xml = sitemapXml([
    { loc: "https://acme.com/careers" },
    { loc: "https://acme.com/careers/a&b", lastmod: new Date("2026-12-01T10:00:00Z") },
  ]);
  assert.match(xml, /<loc>https:\/\/acme\.com\/careers<\/loc><\/url>/);
  assert.match(xml, /<loc>https:\/\/acme\.com\/careers\/a&amp;b<\/loc><lastmod>2026-12-01<\/lastmod>/);
  assert.match(xml, /^<\?xml/);
});
