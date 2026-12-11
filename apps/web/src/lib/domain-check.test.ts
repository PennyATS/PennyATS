import assert from "node:assert/strict";
import { test } from "node:test";
import { domainFindings } from "./domain-check";
import { getOrigins } from "./origins";

const ok = { host: "ats.acme.com", forwardedHost: null, forwardedProto: "https", forwardedFor: "203.0.113.5" };

test("a healthy two-origin setup has no problems", () => {
  const findings = domainFindings({ origins: getOrigins({ APP_URL: "https://ats.acme.com", PUBLIC_CAREERS_URL: "https://acme.com" }), seen: ok, assetPrefix: "/careers-assets" });
  assert.deepEqual(findings.filter((f) => f.level === "problem"), []);
});

test("missing forwarded headers and a mismatched host are called out", () => {
  const findings = domainFindings({
    origins: getOrigins({ APP_URL: "https://ats.acme.com" }),
    seen: { host: "10.0.0.4:3000", forwardedHost: null, forwardedProto: null, forwardedFor: null },
    assetPrefix: "",
  });
  const text = findings.map((f) => f.text).join("\n");
  assert.match(text, /opened this page as 10\.0\.0\.4:3000/);
  assert.match(text, /X-Forwarded-Proto/);
  assert.match(text, /X-Forwarded-For/);
});

test("http arriving for an https origin and plain-http configuration are problems", () => {
  const findings = domainFindings({
    origins: getOrigins({ APP_URL: "http://ats.acme.com", PUBLIC_CAREERS_URL: "https://acme.com", NODE_ENV: "production" }),
    seen: { ...ok, forwardedProto: "http" },
    assetPrefix: "",
  });
  assert.ok(findings.some((f) => /plain http/.test(f.text)));
  const httpsStaff = domainFindings({ origins: getOrigins({ APP_URL: "https://ats.acme.com" }), seen: { ...ok, forwardedProto: "http" }, assetPrefix: "" });
  assert.ok(httpsStaff.some((f) => /arrived as http/.test(f.text)));
});

test("an unset APP_URL and configuration errors are problems", () => {
  const findings = domainFindings({ origins: getOrigins({ PUBLIC_CAREERS_URL: "https://acme.com" }), seen: ok, assetPrefix: "" });
  assert.ok(findings.filter((f) => f.level === "problem").length >= 2);
});
