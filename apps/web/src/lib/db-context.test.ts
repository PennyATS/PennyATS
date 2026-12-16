import test from "node:test";
import assert from "node:assert/strict";
import { cache } from "react";
import { actorFlags, asSystem, bindActor, rlsSettings, withActor, withRequestScope } from "./db-context";

const adminActor = { id: "00000000-0000-4000-8000-000000000001", role: "admin" as const };
const recruiterActor = { id: "00000000-0000-4000-8000-000000000002", role: "recruiter" as const };

test("db-context shares AsyncLocalStorage and per-cache requestHolder on globalThis across bundles", () => {
  const g = globalThis as unknown as {
    pennyatsRlsStorage?: unknown;
    pennyatsRlsRequestHolders?: WeakMap<typeof cache, unknown>;
  };
  assert.ok(g.pennyatsRlsStorage, "pennyatsRlsStorage should be registered on globalThis");
  assert.ok(g.pennyatsRlsRequestHolders instanceof WeakMap, "pennyatsRlsRequestHolders should be a WeakMap on globalThis");
  assert.equal(typeof g.pennyatsRlsRequestHolders.get(cache), "function", "requestHolder should be keyed by React.cache");
  // A distinct cache implementation (e.g. non-RSC React) does not collide with the registered entry.
  const otherCache = (<T extends (...args: never[]) => unknown>(fn: T) => fn) as typeof cache;
  assert.equal(g.pennyatsRlsRequestHolders.get(otherCache), undefined);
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

test("withRequestScope starts clean, bindActor fills it, and asSystem overrides to system", async () => {
  await withActor(adminActor, async () => {
    await withRequestScope(async () => {
      assert.deepEqual(rlsSettings(), { actorId: null, flags: ["system"] });
      bindActor(recruiterActor);
      assert.equal(rlsSettings().actorId, recruiterActor.id);
      assert.ok(!rlsSettings().flags.includes("workflow_manage"));

      const sys = await asSystem(async () => rlsSettings());
      assert.deepEqual(sys, { actorId: null, flags: ["system"] });
    });
  });
});

test("a Server Action's withRequestScope keeps the user bound by an awaited auth helper (#379)", async () => {
  // Stands in for requireUser(): getCurrentUser() binds the user inside its own async call.
  const fakeRequireUser = async () => {
    await Promise.resolve();
    bindActor(recruiterActor);
    return recruiterActor;
  };

  // Without a scope the binding has nowhere to live, so later queries fall back to system.
  await fakeRequireUser();
  assert.deepEqual(rlsSettings(), { actorId: null, flags: ["system"] });

  // Inside the scope the store is shared, so queries after the await run as the user.
  const after = await withRequestScope(async () => {
    await fakeRequireUser();
    await Promise.resolve();
    const asUser = rlsSettings();
    const deliberate = await asSystem(async () => rlsSettings());
    return { asUser, deliberate, afterSystem: rlsSettings() };
  });
  assert.equal(after.asUser.actorId, recruiterActor.id);
  assert.deepEqual(after.deliberate, { actorId: null, flags: ["system"] });
  assert.equal(after.afterSystem.actorId, recruiterActor.id);
  assert.deepEqual(rlsSettings(), { actorId: null, flags: ["system"] });
});
