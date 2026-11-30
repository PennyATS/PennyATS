import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkResumeContent, safeResumeDownloadName } from "./resume-content";

const bytes = (value: string) => new TextEncoder().encode(value);
const docx = readFileSync(fileURLToPath(new URL("./fixtures/minimal.docx", import.meta.url)));

test("resume content must match its advertised format", () => {
  assert.equal(checkResumeContent("resume.pdf", bytes("%PDF-1.7\nsynthetic\n%%EOF")), null);
  assert.equal(checkResumeContent("resume.docx", docx), null);
  assert.equal(checkResumeContent("resume.rtf", bytes("{\\rtf1\\ansi synthetic}")), null);
  assert.equal(checkResumeContent("resume.txt", bytes("Synthetic candidate resume\n")), null);
  assert.match(checkResumeContent("resume.pdf", bytes("<script>alert(1)</script>")) ?? "", /does not match/);
  assert.match(checkResumeContent("resume.docx", bytes("PK\u0003\u0004not a Word document")) ?? "", /does not match/);
  assert.match(checkResumeContent("resume.txt", bytes("text\u0000binary")) ?? "", /does not match/);
  assert.match(checkResumeContent("resume.rtf", bytes("<html>not RTF</html>")) ?? "", /does not match/);
  assert.match(checkResumeContent("resume.doc", bytes("not an OLE file")) ?? "", /does not match/);
});

test("download filenames contain no path segments or header controls", () => {
  assert.equal(safeResumeDownloadName("../../folder/resume.pdf", "pdf"), "resume.pdf");
  assert.equal(safeResumeDownloadName("C:\\private\\name\r\n.pdf", "pdf"), "name.pdf");
  assert.equal(safeResumeDownloadName("\u202e", "pdf"), "resume.pdf");
  assert.equal(safeResumeDownloadName(null, "pdf"), "resume.pdf");
});
