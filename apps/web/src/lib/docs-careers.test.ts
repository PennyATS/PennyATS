import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * Docs lint (#333): a proxy snippet in docs/careers.md may only claim to be tested if every directive
 * in it appears in the fixture the two-origin scenario actually runs. Snippets are tagged
 * "```caddy tested" or "```nginx tested". Only the directives that matter are compared, with port
 * numbers normalised, so the docs can say 3000 where the fixture says 3200.
 */
const root = path.resolve(__dirname, "../../../..");
const docs = readFileSync(path.join(root, "docs/careers.md"), "utf8").replace(/\r\n/g, "\n");
const FIXTURES = {
  caddy: readFileSync(path.join(root, "apps/web/tests/origins/Caddyfile"), "utf8").replace(/\r\n/g, "\n"),
  nginx: readFileSync(path.join(root, "apps/web/tests/origins/nginx.conf"), "utf8").replace(/\r\n/g, "\n"),
};
const DIRECTIVE = /^(handle|reverse_proxy|header_up|location|proxy_pass|proxy_http_version|proxy_set_header|client_max_body_size)\b/;

function directives(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:PORT").replace(/\s+/g, " "))
    .filter((line) => DIRECTIVE.test(line));
}

const blocks = [...docs.matchAll(/```(caddy|nginx) tested\n([\s\S]*?)```/g)].map((m) => ({ kind: m[1] as "caddy" | "nginx", body: m[2] }));

test("docs/careers.md has a tested Caddy and a tested Nginx snippet", () => {
  assert.deepEqual(blocks.map((b) => b.kind).sort(), ["caddy", "nginx"]);
});

for (const block of blocks) {
  test(`every directive in the ${block.kind} snippet is in the tested fixture`, () => {
    const fixture = new Set(directives(FIXTURES[block.kind]));
    const claimed = directives(block.body);
    assert.ok(claimed.length >= 2, "snippet has directives");
    for (const line of claimed) assert.ok(fixture.has(line), `not in the ${block.kind} fixture: ${line}`);
  });
}

test("untagged proxy snippets are not presented as tested", () => {
  const untagged = [...docs.matchAll(/```(caddy|nginx)\n/g)];
  for (const match of untagged) {
    const before = docs.slice(0, match.index);
    // The only untagged snippet is the careers-subdomain example, which the section says relies on host rules.
    assert.match(before.slice(before.lastIndexOf("## ")), /B\. Careers on its own subdomain/);
  }
});

test("every environment variable the docs name is in .env.example", () => {
  const example = readFileSync(path.join(root, ".env.example"), "utf8");
  for (const name of ["APP_URL", "PUBLIC_CAREERS_URL", "CAREERS_ASSET_PREFIX"]) {
    assert.ok(docs.includes(name), `${name} is documented`);
    assert.match(example, new RegExp(`^#? ?${name}=`, "m"), `${name} is in .env.example`);
  }
});
