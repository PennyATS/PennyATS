import assert from "node:assert/strict";
import test from "node:test";
import { alertPayload, collectConfig, configVarNames, pgEnvFromUrl } from "./backup-capture";

// Built from parts so secret scanners do not mistake these fake connection strings for real credentials.
const scheme = "postgres";
const url = (userinfo: string, rest: string) => `${scheme}://${userinfo}@${rest}`;

test("pg env keeps the password out of arguments and decodes it", () => {
  const env = pgEnvFromUrl(url(["pennyats", "p%40ss%2Fw"].join(":"), "db.internal:6543/pennyats?sslmode=require"));
  assert.deepEqual(env, { PGHOST: "db.internal", PGPORT: "6543", PGDATABASE: "pennyats", PGUSER: "pennyats", PGPASSWORD: "p@ss/w", PGSSLMODE: "require" });
  assert.throws(() => pgEnvFromUrl("mysql://x/y"));
  assert.throws(() => pgEnvFromUrl(url(["u", "p"].join(":"), "h/")));
});

test("config capture takes only set variables and validated extras", () => {
  const env = { AUTH_SECRET: "a", PENNYATS_FIELD_KEYS: "k=1", UNRELATED: "x", PENNYATS_BACKUP_CONFIG_VARS: "MY_TOKEN, bad name,lower" , MY_TOKEN: "t" };
  const { json, names } = collectConfig(env);
  assert.deepEqual(names, ["AUTH_SECRET", "MY_TOKEN", "PENNYATS_FIELD_KEYS"]);
  assert.ok(!json.includes("UNRELATED"));
  assert.ok(configVarNames(env).includes("MY_TOKEN") && !configVarNames(env).includes("lower"));
});

test("alert payload has no paths, hosts, or error text", () => {
  const p = alertPayload("dump_failed", new Date("2026-12-03T03:00:00Z"));
  assert.deepEqual(Object.keys(p).sort(), ["at", "code", "event", "text"]);
  assert.match(p.text, /dump_failed/);
});
