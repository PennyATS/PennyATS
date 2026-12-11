import assert from "node:assert/strict";
import { test } from "node:test";
import { EICAR_SIGNATURE } from "./malware-scan";
import { checkResumeContent } from "./resume-content";
import { parseApprovedResume, parseResumeForPrefill, readBoundedResumeUpload } from "./resume-parsing";
import { buildDocx, buildPdf, buildZip } from "./resume-parser/test-fixtures";

test("parseApprovedResume refuses quarantined or failed-scan files without parsing", async () => {
  const pdf = buildPdf({ pages: [{ lines: ["Alex Doe", "alex@example.com"] }] });
  const quarantined = await parseApprovedResume("resume.pdf", pdf, "quarantined");
  assert.equal(quarantined.status, "skipped");
  assert.equal(quarantined.reason, "scan_blocked");
  assert.equal(quarantined.text, null);

  const failedScan = await parseApprovedResume("resume.pdf", pdf, "failed");
  assert.equal(failedScan.status, "skipped");
  assert.equal(failedScan.reason, "scan_blocked");
  assert.equal(failedScan.text, null);

  const clean = await parseApprovedResume("resume.pdf", pdf, "clean");
  assert.equal(clean.status, "parsed");
  assert.ok(clean.text?.includes("Alex Doe"));
});

test("parseResumeForPrefill enforces validation, scan gating, and password-protected visibility", async () => {
  // 1. Valid PDF produces sensible prefill
  const pdf = buildPdf({
    pages: [
      {
        compress: true,
        lines: ["Taylor Brooks", "taylor.brooks@example.com", "+1 415-555-0188"],
        uriLinks: ["https://www.linkedin.com/in/taylor-brooks-dev"],
      },
    ],
  });
  const ok = await parseResumeForPrefill("taylor.pdf", pdf.length, pdf);
  assert.equal(ok.status, "parsed");
  assert.equal(ok.prefill.fullName, "Taylor Brooks");
  assert.equal(ok.prefill.email, "taylor.brooks@example.com");
  assert.equal(ok.prefill.phone, "+1 415-555-0188");
  assert.equal(ok.prefill.linkedinUrl, "https://www.linkedin.com/in/taylor-brooks-dev");

  // 2. Malware scan blocks EICAR payload before parsing when builtin scanner is enabled
  const prevScanner = process.env.PENNYATS_MALWARE_SCANNER;
  process.env.PENNYATS_MALWARE_SCANNER = "builtin";
  try {
    // Include the raw EICAR test signature as a PDF comment so pdfEscape does not alter its bytes.
    const eicarPdf = buildPdf({
      pages: [{ rawStream: `% ${EICAR_SIGNATURE}\nBT /F1 11 Tf 72 700 Td (Eicar Test) Tj ET` }],
    });
    const blocked = await parseResumeForPrefill("eicar.pdf", eicarPdf.length, eicarPdf);
    assert.equal(blocked.status, "skipped");
    assert.equal(blocked.reason, "scan_blocked");
    assert.equal(blocked.prefill.fullName, null);
  } finally {
    if (prevScanner === undefined) delete process.env.PENNYATS_MALWARE_SCANNER;
    else process.env.PENNYATS_MALWARE_SCANNER = prevScanner;
  }

  // 3. Password-protected DOCX fails visibly with password_protected reason
  const oleEncryptedDocx = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.from("EncryptionInfo EncryptedPackage", "utf16le"),
  ]);
  assert.match(checkResumeContent("locked.docx", oleEncryptedDocx) ?? "", /password-protected/i);
  const encRes = await parseResumeForPrefill("locked.docx", oleEncryptedDocx.length, oleEncryptedDocx);
  assert.equal(encRes.status, "failed");
  assert.equal(encRes.reason, "password_protected");
  assert.match(encRes.message ?? "", /password-protected/i);

  // 4. Encrypted ZIP flag DOCX also fails visibly
  const zipEnc = buildZip([
    { name: "[Content_Types].xml", content: "<Types/>", flags: 1 },
    { name: "word/document.xml", content: "<w:document/>", flags: 1 },
  ]);
  const zipEncRes = await parseResumeForPrefill("locked2.docx", zipEnc.length, zipEnc);
  assert.equal(zipEncRes.status, "failed");
  assert.equal(zipEncRes.reason, "password_protected");

  // 5. Huge file fails safely before parsing
  const smallDocx = buildDocx({ paragraphs: ["Jordan Kim", "jordan@example.com"] });
  const tooBig = await parseResumeForPrefill("huge.docx", 10 * 1024 * 1024, smallDocx, {
    maxFileBytes: 1024,
  });
  assert.equal(tooBig.status, "failed");
  assert.equal(tooBig.reason, "too_large");
});

test("readBoundedResumeUpload caps streaming multipart bodies before buffering", async () => {
  // Declared Content-Length over cap is rejected with 413 immediately
  const bigHeaderReq = new Request("http://localhost/careers/parse-resume", {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=----test",
      "content-length": String(50 * 1024 * 1024),
    },
    body: "small",
  });
  const headerDenied = await readBoundedResumeUpload(bigHeaderReq, 1024);
  assert.equal(headerDenied.ok, false);
  if (!headerDenied.ok) {
    assert.equal(headerDenied.httpStatus, 413);
    assert.equal(headerDenied.reason, "too_large");
  }

  // Streaming body without Content-Length that exceeds maxFileBytes + overhead is aborted with 413
  const oversizedChunk = new Uint8Array(300 * 1024);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(oversizedChunk);
      controller.close();
    },
  });
  const streamReq = new Request("http://localhost/careers/parse-resume", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=----test" },
    body: stream,
    // @ts-expect-error Node fetch Request supports duplex on ReadableStream bodies
    duplex: "half",
  });
  const streamDenied = await readBoundedResumeUpload(streamReq, 1024);
  assert.equal(streamDenied.ok, false);
  if (!streamDenied.ok) {
    assert.equal(streamDenied.httpStatus, 413);
    assert.equal(streamDenied.reason, "too_large");
  }

  // Valid multipart file within cap succeeds
  const form = new FormData();
  form.set("resume", new File(["hello resume"], "ok.txt", { type: "text/plain" }));
  const okReq = new Request("http://localhost/careers/parse-resume", { method: "POST", body: form });
  const okRes = await readBoundedResumeUpload(okReq, 4096);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.fileName, "ok.txt");
    assert.equal(Buffer.from(okRes.bytes).toString("utf8"), "hello resume");
  }
});
