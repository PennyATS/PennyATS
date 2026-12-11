import { test } from "node:test";
import assert from "node:assert/strict";
import type { ApplicationQuestion } from "@pennyats/db";
import { parseApplicationAnswers, validateQuestions } from "./application-question-rules";

const q: ApplicationQuestion = { id: "00000000-0000-4000-8000-000000000001", type: "short_text", label: "Why this role?", help_text: "", required: true, options: [] };
const form = (...values: (string | File)[]) => { const f = new FormData(); for (const v of values) f.append(`question_${q.id}`, v); return f; };

test("required answers reject absent and whitespace-only submissions with a field error", () => {
  for (const f of [form(), form("   ")]) assert.equal(parseApplicationAnswers([q], f).fieldErrors?.[q.id], "Please answer this question.");
  assert.deepEqual(parseApplicationAnswers([{ ...q, required: false }], form()).answers, []);
});
test("text is bounded, remains plain text, and cannot be submitted multiple times", () => {
  assert.ok(parseApplicationAnswers([q], form("x".repeat(501))).error);
  assert.ok(parseApplicationAnswers([q], form("first", "second")).error);
  const text = "<script>alert('x')</script>";
  assert.deepEqual(parseApplicationAnswers([q], form(text)).answers?.[0].values, [text]);
  assert.ok(parseApplicationAnswers([{ ...q, type: "long_text" }], form("x".repeat(10001))).error);
});
test("choice validation rejects forged and duplicate options and accepts No as a required answer", () => {
  assert.deepEqual(parseApplicationAnswers([{ ...q, type: "yes_no" }], form("No")).answers?.[0].values, ["No"]);
  const select = { ...q, type: "multi_select" as const, options: ["A", "B"] };
  assert.ok(parseApplicationAnswers([select], form("C")).error);
  assert.ok(parseApplicationAnswers([select], form("A", "A")).error);
  assert.deepEqual(parseApplicationAnswers([select], form("A", "B")).answers?.[0].values, ["A", "B"]);
});
test("files must be real uploads of allowed types and total size includes the resume", () => {
  const fileQ = { ...q, type: "file" as const };
  assert.ok(parseApplicationAnswers([fileQ], form("fake-key.pdf")).error);
  assert.ok(parseApplicationAnswers([fileQ], form(new File(["x"], "payload.exe"))).error);
  const file = new File(["Portfolio"], "portfolio.txt");
  assert.equal(parseApplicationAnswers([fileQ], form(file)).answers?.[0].file?.name, "portfolio.txt");
  const f = form(new File([new Uint8Array(3 * 1024 * 1024)], "a.txt"));
  f.append("resume", new File([new Uint8Array(3 * 1024 * 1024)], "resume.txt"));
  assert.ok(parseApplicationAnswers([fileQ], f).error);
});
test("question configuration rejects malformed, duplicate and excessive definitions", () => {
  assert.deepEqual(validateQuestions([q]).questions, [q]);
  assert.deepEqual(validateQuestions([{ ...q, type: "single_select", options: [" A ", "", "B", "  "] }]).questions?.[0].options, ["A", "B"]);
  assert.deepEqual(validateQuestions([{ ...q, type: "short_text", options: ["", "leftover"] }]).questions?.[0].options, []);
  for (const input of [null, [q, q], Array(21).fill(q), [{ ...q, label: " " }], [{ ...q, type: "html" }], [{ ...q, type: "single_select", options: ["A", " A "] }]]) {
    assert.ok(validateQuestions(input).error);
  }
});
