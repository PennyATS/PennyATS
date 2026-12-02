import assert from "node:assert/strict";
import { test } from "node:test";
import { readIntegrityConfig } from "./config";
import { hashClientIp } from "./events";
import { escapeLike } from "./lookup";

// All values here are synthetic. 192.0.2.0/24 and 2001:db8::/32 are reserved for documentation.

test("a network address is hashed with a secret, never stored raw, and is stable for the same secret", () => {
  const env = { AUTH_SECRET: "test-secret-one" } as unknown as NodeJS.ProcessEnv;
  const a = hashClientIp("192.0.2.10", env);
  assert.match(a ?? "", /^[0-9a-f]{32}$/);
  assert.equal(a, hashClientIp(" 192.0.2.10 ", env));
  assert.notEqual(a, hashClientIp("192.0.2.11", env));
  assert.ok(!(a ?? "").includes("192.0.2.10"));
  // A different secret gives a different hash, so the hash cannot be matched without the key.
  assert.notEqual(a, hashClientIp("192.0.2.10", { AUTH_SECRET: "test-secret-two" } as unknown as NodeJS.ProcessEnv));
  assert.notEqual(a, hashClientIp("192.0.2.10", { INTEGRITY_HASH_SECRET: "test-secret-one" } as unknown as NodeJS.ProcessEnv));
});

test("with no secret, or no known address, nothing is stored", () => {
  assert.equal(hashClientIp("192.0.2.10", {} as NodeJS.ProcessEnv), null);
  const env = { AUTH_SECRET: "s" } as unknown as NodeJS.ProcessEnv;
  assert.equal(hashClientIp("unknown", env), null);
  assert.equal(hashClientIp("", env), null);
  assert.equal(hashClientIp(null, env), null);
  assert.equal(hashClientIp("x".repeat(65), env), null);
});

test("INTEGRITY_HASH_SECRET takes precedence over AUTH_SECRET", () => {
  const both = { AUTH_SECRET: "a", INTEGRITY_HASH_SECRET: "b" } as unknown as NodeJS.ProcessEnv;
  const onlyB = { INTEGRITY_HASH_SECRET: "b" } as unknown as NodeJS.ProcessEnv;
  assert.equal(hashClientIp("2001:db8::1", both), hashClientIp("2001:db8::1", onlyB));
});

test("saved rule thresholds are clamped to the range the rule allows, and unknown names are dropped", () => {
  const config = readIntegrityConfig({
    "submission.rate": { enabled: true, params: { perEmailMax: 0, windowHours: 9999, perNetworkMax: 12.6, nonsense: 5, extra: "x" } },
    "phone.shared": { params: { perEmailMax: 3 } },
    "not.a.rule": { params: { a: 1 } },
  });
  assert.deepEqual(config["submission.rate"], { enabled: true, params: { perEmailMax: 1, windowHours: 168, perNetworkMax: 13 } });
  // A rule with no tunable thresholds ignores params entirely.
  assert.equal(config["phone.shared"], undefined);
  assert.equal(config["not.a.rule"], undefined);
});

test("malformed params never break reading the configuration", () => {
  for (const params of [null, 5, "x", [], [1, 2]]) {
    assert.deepEqual(readIntegrityConfig({ "submission.rate": { enabled: false, params } }), { "submission.rate": { enabled: false } });
  }
  assert.deepEqual(readIntegrityConfig({ "submission.rate": { params: { perEmailMax: Number.NaN } } }), {});
});

test("LIKE wildcards in a value are matched literally", () => {
  assert.equal(escapeLike("ana_ortega"), "ana\\_ortega");
  assert.equal(escapeLike("100%"), "100\\%");
  assert.equal(escapeLike("a\\b"), "a\\\\b");
  assert.equal(escapeLike("plain-slug"), "plain-slug");
});
