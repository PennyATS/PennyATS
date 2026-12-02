import assert from "node:assert/strict";
import { test } from "node:test";
import { emailAliasKey, normalizeEmail, normalizeName, normalizePhone, normalizeProfileUrl } from "./normalize";

test("emails are lowercased and trimmed; junk is rejected", () => {
  assert.equal(normalizeEmail("  Sam.Lee@Example.COM "), "sam.lee@example.com");
  assert.equal(normalizeEmail("not an email"), null);
  assert.equal(normalizeEmail(null), null);
});

test("gmail dots and plus tags fold only for gmail, and only into a weak alias key", () => {
  assert.equal(emailAliasKey("s.a.m+jobs@gmail.com"), "sam@gmail.com");
  assert.equal(emailAliasKey("sam@googlemail.com"), "sam@gmail.com");
  // Dots are significant elsewhere, so other domains are only lowercased.
  assert.equal(emailAliasKey("s.am@example.com"), "s.am@example.com");
});

test("phone numbers compare equal across formatting, country code, and extension", () => {
  const forms = ["(555) 010-0199", "555-010-0199", "+1 555 010 0199", "1.555.010.0199", "555 010 0199 ext. 42", "5550100199"];
  for (const f of forms) assert.equal(normalizePhone(f), "5550100199", f);
});

test("a different number never matches", () => {
  assert.notEqual(normalizePhone("555-010-0198"), normalizePhone("555-010-0199"));
});

test("placeholder, short, and overlong phone numbers are ignored", () => {
  for (const v of ["0000000000", "1111111", "1234567890", "12345", "", null, undefined, "1".repeat(20)]) {
    assert.equal(normalizePhone(v as string | null), null, String(v));
  }
});

test("profile URLs ignore scheme, case, www, trailing slash, query, and fragment", () => {
  const forms = [
    "https://www.linkedin.com/in/Sam-Lee/",
    "http://linkedin.com/in/sam-lee",
    "linkedin.com/in/sam-lee?utm_source=share&trk=abc",
    "https://uk.linkedin.com/in/sam-lee#about",
    "https://m.linkedin.com/in/SAM-LEE/",
  ];
  for (const f of forms) assert.equal(normalizeProfileUrl(f), "linkedin.com/in/sam-lee", f);
});

test("different profiles stay different", () => {
  assert.notEqual(normalizeProfileUrl("linkedin.com/in/sam-lee"), normalizeProfileUrl("linkedin.com/in/sam-lee-2"));
  assert.notEqual(normalizeProfileUrl("github.com/sam"), normalizeProfileUrl("gitlab.com/sam"));
});

test("a bare profile-site host is not a profile; invalid values are null", () => {
  assert.equal(normalizeProfileUrl("https://www.linkedin.com/"), null);
  assert.equal(normalizeProfileUrl("https://github.com"), null);
  assert.equal(normalizeProfileUrl("javascript:alert(1)"), null);
  assert.equal(normalizeProfileUrl("not a url"), null);
  assert.equal(normalizeProfileUrl(""), null);
});

test("github keeps only the user segment so repo links match the profile", () => {
  assert.equal(normalizeProfileUrl("https://github.com/Sam/some-repo"), "github.com/sam");
});

test("names ignore case, accents, punctuation, and order", () => {
  assert.equal(normalizeName("José  O'Brien"), normalizeName("obrien, jose"));
  assert.equal(normalizeName("   "), null);
});

test("hostile long inputs finish quickly and are rejected (no regex backtracking)", () => {
  const started = Date.now();
  assert.equal(normalizeEmail("a@" + "!.".repeat(50_000)), null);
  assert.equal(normalizeEmail("a".repeat(100_000) + "@b.co"), null);
  assert.equal(normalizePhone(" ".repeat(100_000) + "x"), null);
  assert.equal(normalizePhone("5551234567" + " ".repeat(50_000) + "x1"), null);
  assert.ok(Date.now() - started < 500, "normalizers must be linear in input size");
});

test("email shape: exactly one @, no spaces, a dotted domain", () => {
  assert.equal(normalizeEmail("a@b.co"), "a@b.co");
  assert.equal(normalizeEmail("a b@c.co"), null);
  assert.equal(normalizeEmail("a@@c.co"), null);
  assert.equal(normalizeEmail("@c.co"), null);
  assert.equal(normalizeEmail("a@.co"), null);
  assert.equal(normalizeEmail("a@c."), null);
  assert.equal(normalizeEmail("a@localhost"), null);
});

test("phone extensions with spacing still fold to the base number", () => {
  assert.equal(normalizePhone("555-123-4567 x 12"), "5551234567");
  assert.equal(normalizePhone("(555) 123-4567 ext. 9"), "5551234567");
  assert.equal(normalizePhone("5551234567 #45"), "5551234567");
});
