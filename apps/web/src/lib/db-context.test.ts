import test from "node:test";
import assert from "node:assert/strict";
import { actorFlags, asSystem, bindActor, rlsSettings, withActor, withRequestScope } from "./db-context";

const adminActor = { id: "00000000-0000-4000-8000-000000000001", role: "admin" as const };
const recruiterActor = { id: "00000000-0000-4000-8000-000000000002", role: "recruiter" as const };

test("db-context shares AsyncLocalStorage and requestHolder on globalThis across bundles", () => {
  const g = globalThis as unknown as {
    pennyatsRlsStorage?: unknown;
    pennyatsRlsRequestHolder?: unknown;
  };
  assert.ok(g.pennyatsRlsStorage, "pennyatsRlsStorage should be registered on globalThis");
  assert.equal(typeof g.pennyatsRlsRequestHolder, "function", "pennyatsRlsRequestHolder should be registered on globalThis");
});

test("actorFlags grants workflow_manage only to roles with settings.manage", () => {
  const adminFlags = actorFlags(adminActor);
  const recruiterFlags = actorFlags(recruiterActor);
  assert.ok(adminFlags?.flags.includes("workflow_manage"));
  assert.ok(!recruiterFlags?.flags.includes("workflow_manage"));
});

test("withActor binds actor and flags for the duration of an async callback (server actions / API routes)", async () => {
  assert.deepEqual(rlsSettings(), { actorId: null, flags: ["system"] });

  const inside = await withActor(adminActor, async () => {
    await Promise.resolve();
    return rlsSettings();
  });

  assert.equal(inside.actorId, adminActor.id);
  assert.ok(inside.flags.includes("workflow_manage"));
  assert.deepEqual(rlsSettings(), { actorId: null, flags: ["system"] });
});

test("withRequestScope + bindActor binds the actor, and asSystem overrides to system", async () => {
  await withRequestScope(async () => {
    bindActor(adminActor);
    assert.equal(rlsSettings().actorId, adminActor.id);
    assert.ok(rlsSettings().flags.includes("workflow_manage"));

    const sys = await asSystem(async () => rlsSettings());
    assert.deepEqual(sys, { actorId: null, flags: ["system"] });
  });
});
