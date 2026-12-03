// Shared Playwright test with a distinct client IP for every test (#230).
//
// The server rate limits sign-in and applying by client IP, and counts in memory for as long as
// the process lives. `next dev` recompiles reset those counts by accident; a production server
// (what CI runs, and what self-hosters run) keeps them, so specs that sign in as the same user or
// apply to several jobs would lock each other out. Giving each test its own `x-forwarded-for`
// keeps the limiters switched on for the app, and the specs that test lockout still pin an IP.
import { test as base, type Browser, type BrowserContextOptions } from "@playwright/test";

export * from "@playwright/test";

// Random start so a rerun against a long-lived server does not reuse addresses.
let counter = Math.floor(Math.random() * 0xff_ff_ff);

/** A fresh private-range address. Each call returns one nobody has used in this process. */
export function uniqueClientIp(): string {
  counter = (counter + 1) % 0x1_00_00_00;
  return `10.${(counter >> 16) & 255}.${(counter >> 8) & 255}.${counter & 255}`;
}

/** `browser.newContext()` with its own client IP, for specs that sign in several people at once. */
export function newClientContext(browser: Browser, options: BrowserContextOptions = {}) {
  return browser.newContext({
    ...options,
    extraHTTPHeaders: { "x-forwarded-for": uniqueClientIp(), ...options.extraHTTPHeaders },
  });
}

export const test = base.extend({
  extraHTTPHeaders: async ({}, use) => {
    await use({ "x-forwarded-for": uniqueClientIp() });
  },
});
