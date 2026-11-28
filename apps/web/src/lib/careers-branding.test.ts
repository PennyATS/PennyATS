import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_CAREERS_ACCENT,
  checkAccentContrast,
  contrastRatio,
  parseAccent,
  readBranding,
} from "./careers-branding";

test("parseAccent only accepts #RRGGBB", () => {
  assert.equal(parseAccent("#176B4D"), "#176b4d");
  assert.equal(parseAccent("176b4d"), null);
  assert.equal(parseAccent("#fff"), null);
  assert.equal(parseAccent("red"), null);
});

test("default accent passes AA contrast on white and for white text", () => {
  const check = checkAccentContrast(DEFAULT_CAREERS_ACCENT);
  assert.equal(check.ok, true);
  assert.ok(check.onWhite >= 4.5);
  assert.ok(check.whiteOnAccent >= 4.5);
});

test("light yellow fails contrast checks", () => {
  const check = checkAccentContrast("#f5e6a0");
  assert.equal(check.ok, false);
  assert.match(check.message, /does not meet accessible contrast/);
});

test("black on white is high contrast", () => {
  assert.ok(contrastRatio("#000000", "#ffffff") > 20);
});

test("readBranding drops bad values", () => {
  assert.deepEqual(readBranding(null), { accent: DEFAULT_CAREERS_ACCENT, logoKey: null });
  assert.deepEqual(readBranding({ accent: "nope", logoKey: 3 }), {
    accent: DEFAULT_CAREERS_ACCENT,
    logoKey: null,
  });
  assert.deepEqual(readBranding({ accent: "#112233", logoKey: "abc.png" }), {
    accent: "#112233",
    logoKey: "abc.png",
  });
});
