import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReadiness } from "./readiness";

test("readiness reports component failure without exposing a thrown secret", async () => {
  const healthy = await checkReadiness({ database: async () => 1, storage: async () => undefined });
  assert.deepEqual(healthy, { ok: true, checks: { database: true, storage: true } });

  const degraded = await checkReadiness({
    database: async () => { throw new Error("sensitive connection details"); },
    storage: async () => { throw new Error("private candidate path"); },
  });
  assert.deepEqual(degraded, { ok: false, checks: { database: false, storage: false } });
  assert.equal(JSON.stringify(degraded).includes("sensitive"), false);
  assert.equal(JSON.stringify(degraded).includes("candidate"), false);
});
