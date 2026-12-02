import { expect, test } from "@playwright/test";

test("public health endpoints expose only availability and readiness is live", async ({ request }) => {
  const live = await request.get("/api/live");
  expect(live.status()).toBe(200);
  expect(await live.json()).toEqual({ ok: true });
  expect(live.headers()["cache-control"]).toBe("no-store");

  const ready = await request.get("/api/ready");
  expect(ready.status()).toBe(200);
  expect(await ready.json()).toEqual({
    ok: true,
    checks: { database: true, storage: true, scanner: true, backup: true, jobs: true },
  });
  expect(ready.headers()["cache-control"]).toBe("no-store");
});
