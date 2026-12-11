import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import {
  extractResumePrefill,
  mergePrefillValues,
  parseResumeInWorker,
  parseStatusMessage,
} from "./index";
import { buildDocx, buildPdf, buildPdf15WithObjStm, buildZip } from "./test-fixtures";

const minimalDocx = readFileSync(fileURLToPath(new URL("../fixtures/minimal.docx", import.meta.url)));

test("parses realistic PDF resumes (plain, FlateDecode, multi-page, URI links, Form XObjects, ToUnicode CMap, PDF 1.5 ObjStm)", async () => {
  // 1. Standard compressed multi-page PDF with URI annotation for LinkedIn
  const pdf = buildPdf({
    pages: [
      {
        compress: true,
        lines: [
          "MAYA LIN",
          "Senior Backend Engineer",
          "maya.lin@example.com | +1 (415) 555-0192",
          "San Francisco, CA",
          "Experience",
          "Built distributed PostgreSQL pipelines and Rust search indexes (2020-2024).",
        ],
        uriLinks: ["https://www.linkedin.com/in/maya-lin-eng", "https://github.com/mayalin-example"],
      },
      {
        compress: true,
        lines: ["Education", "B.S. Computer Science, State University"],
      },
    ],
  });

  const parsed = await parseResumeInWorker(pdf, "maya-lin.pdf");
  assert.equal(parsed.status, "parsed");
  assert.equal(parsed.reason, null);
  assert.equal(parsed.pageCount, 2);
  assert.ok(parsed.text?.includes("PostgreSQL pipelines"));
  assert.ok(parsed.text?.includes("State University"));
  assert.deepEqual(parsed.links, [
    "https://www.linkedin.com/in/maya-lin-eng",
    "https://github.com/mayalin-example",
  ]);

  const prefill = extractResumePrefill(parsed.text, parsed.links);
  assert.equal(prefill.fullName, "Maya Lin");
  assert.equal(prefill.email, "maya.lin@example.com");
  assert.equal(prefill.phone, "+1 (415) 555-0192");
  assert.equal(prefill.linkedinUrl, "https://www.linkedin.com/in/maya-lin-eng");
  assert.deepEqual(prefill.profileUrls, [
    "https://www.linkedin.com/in/maya-lin-eng",
    "https://github.com/mayalin-example",
  ]);

  // 2. PDF with ToUnicode CMap (2-byte Identity-H style codes) + Form XObject
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    "3 beginbfchar",
    "<0001> <004A>", // J
    "<0002> <006F>", // o
    "<0003> <0073>", // s
    "endbfchar",
    "1 beginbfrange",
    "<0004> <0006> [<00E9> <0020> <004C>]", // é, space, L
    "endbfrange",
    "end",
  ].join("\n");
  const unicodePdf = buildPdf({
    toUnicodeCMap: cmap,
    formXObjectStream: "BT /F1 11 Tf 72 700 Td <000100020003000400050006> Tj ET",
    pages: [
      {
        rawStream: "q /Fm1 Do Q",
      },
    ],
  });
  const parsedUni = await parseResumeInWorker(unicodePdf, "unicode.pdf");
  assert.equal(parsedUni.status, "parsed");
  assert.equal(parsedUni.text, "José L");

  // 3. PDF 1.5 with XRef stream + compressed ObjStm
  const pdf15 = buildPdf15WithObjStm([
    "Priya Nair",
    "priya.nair@example.com",
    "415-555-0148",
    "linkedin.com/in/priya-nair-dev",
    "Led Kubernetes platform reliability and Go microservices.",
  ]);
  const parsed15 = await parseResumeInWorker(pdf15, "priya-nair.pdf");
  assert.equal(parsed15.status, "parsed");
  assert.ok(parsed15.text?.includes("Kubernetes platform reliability"));
  const prefill15 = extractResumePrefill(parsed15.text, parsed15.links);
  assert.equal(prefill15.fullName, "Priya Nair");
  assert.equal(prefill15.email, "priya.nair@example.com");
  assert.equal(prefill15.phone, "415-555-0148");
  assert.equal(prefill15.linkedinUrl, "https://linkedin.com/in/priya-nair-dev");
});

test("parses realistic DOCX resumes including header contact info, hyperlinks, XML entities, and minimal.docx", async () => {
  const docx = buildDocx({
    headerLines: ["Devon O'Connor", "devon.oconnor@example.com | (206) 555-0174"],
    paragraphs: [
      "Staff Product Designer",
      "Designed accessible design systems & enterprise workflows (2019-2024).",
      "Portfolio & LinkedIn linked in header.",
    ],
    footerLines: ["Page 1 of 1"],
    hyperlinks: ["https://www.linkedin.com/in/devon-oconnor/", "https://dribbble.com/devon-example"],
  });

  const parsed = await parseResumeInWorker(docx, "devon-oconnor.docx");
  assert.equal(parsed.status, "parsed");
  assert.equal(parsed.reason, null);
  assert.ok(parsed.text?.includes("Devon O'Connor"));
  assert.ok(parsed.text?.includes("accessible design systems & enterprise workflows"));

  const prefill = extractResumePrefill(parsed.text, parsed.links);
  assert.equal(prefill.fullName, "Devon O'Connor");
  assert.equal(prefill.email, "devon.oconnor@example.com");
  assert.equal(prefill.phone, "(206) 555-0174");
  assert.equal(prefill.linkedinUrl, "https://www.linkedin.com/in/devon-oconnor");
  assert.deepEqual(prefill.profileUrls, [
    "https://www.linkedin.com/in/devon-oconnor",
    "https://dribbble.com/devon-example",
  ]);

  // Existing repo minimal.docx fixture has an empty <w:body/> and is cleanly recorded as unparsed.
  const minParsed = await parseResumeInWorker(minimalDocx, "minimal.docx");
  assert.equal(minParsed.status, "unparsed");
  assert.equal(minParsed.reason, "no_text_layer");

  // DOCX with tables, tabs, line breaks, and numeric entities
  const tableDocx = buildDocx({
    rawDocumentXml:
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Elena</w:t><w:tab/><w:t>Vargas</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:p><w:r><w:t>elena.vargas@example.com</w:t><w:br/><w:t>Caf&#xE9; Lead</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
      `</w:body></w:document>`,
  });
  const tableParsed = await parseResumeInWorker(tableDocx, "table.docx");
  assert.equal(tableParsed.status, "parsed");
  assert.ok(tableParsed.text?.includes("Elena\tVargas"));
  assert.ok(tableParsed.text?.includes("elena.vargas@example.com"));
  assert.ok(tableParsed.text?.includes("Café Lead"));

  // TXT parses cleanly; legacy .doc and .rtf are recorded as unparsed (unsupported_format), not errors.
  const txtParsed = await parseResumeInWorker(Buffer.from("Sam Chen\nsam.chen@example.com\n"), "sam.txt");
  assert.equal(txtParsed.status, "parsed");
  assert.equal(extractResumePrefill(txtParsed.text).email, "sam.chen@example.com");

  const docParsed = await parseResumeInWorker(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "legacy.doc");
  assert.equal(docParsed.status, "unparsed");
  assert.equal(docParsed.reason, "unsupported_format");
});

test("scanned PDFs with no text layer are recorded as unparsed, not failed", async () => {
  const scannedPdf = buildPdf({
    pages: [
      {
        // Image-only content stream (no BT/ET text operators).
        rawStream: "q 612 0 0 792 0 0 cm /Im0 Do Q",
      },
    ],
  });
  const result = await parseResumeInWorker(scannedPdf, "scanned.pdf");
  assert.equal(result.status, "unparsed");
  assert.equal(result.reason, "no_text_layer");
  assert.equal(result.text, null);
  assert.equal(result.pageCount, 1);
  assert.match(parseStatusMessage(result.status, result.reason) ?? "", /OCR is not included/i);
});

test("hostile files: password-protected, malformed, huge, too many pages, decompression bombs, XXE, and timeouts fail safely", async () => {
  // 1. Password-protected PDF (/Encrypt)
  const encryptedPdf = buildPdf({
    encrypt: true,
    pages: [{ lines: ["Encrypted content"] }],
  });
  const encPdfRes = await parseResumeInWorker(encryptedPdf, "locked.pdf");
  assert.equal(encPdfRes.status, "failed");
  assert.equal(encPdfRes.reason, "password_protected");
  assert.equal(encPdfRes.text, null);

  // 2. Password-protected DOCX (OLE EncryptedPackage container + encrypted ZIP flag)
  const oleHeader = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const oleEncryptedDocx = Buffer.concat([oleHeader, Buffer.from("EncryptionInfo EncryptedPackage", "utf16le")]);
  const encDocxRes = await parseResumeInWorker(oleEncryptedDocx, "locked.docx");
  assert.equal(encDocxRes.status, "failed");
  assert.equal(encDocxRes.reason, "password_protected");

  const zipEncryptedDocx = buildZip([
    { name: "[Content_Types].xml", content: "<Types/>", flags: 1 },
    { name: "word/document.xml", content: "<w:document/>", flags: 1 },
  ]);
  const encZipRes = await parseResumeInWorker(zipEncryptedDocx, "locked-zip.docx");
  assert.equal(encZipRes.status, "failed");
  assert.equal(encZipRes.reason, "password_protected");

  // 3. Malformed / truncated PDF and DOCX
  const badPdf = await parseResumeInWorker(Buffer.from("%PDF-1.7\ngarbage without xref\n%%EOF"), "broken.pdf");
  assert.equal(badPdf.status, "failed");
  assert.equal(badPdf.reason, "malformed");

  const badDocx = await parseResumeInWorker(Buffer.from("PK\x03\x04corrupted"), "broken.docx");
  assert.equal(badDocx.status, "failed");
  assert.equal(badDocx.reason, "malformed");

  // 4. Huge file exceeding maxFileBytes
  const huge = await parseResumeInWorker(Buffer.alloc(2048, 0x41), "huge.pdf", { maxFileBytes: 1024 });
  assert.equal(huge.status, "failed");
  assert.equal(huge.reason, "too_large");

  // 5. PDF exceeding maxPages
  const manyPagesPdf = buildPdf({
    pages: Array.from({ length: 28 }, (_, i) => ({ lines: [`Page ${i + 1}`] })),
  });
  const manyPagesRes = await parseResumeInWorker(manyPagesPdf, "long.pdf", { maxPages: 25 });
  assert.equal(manyPagesRes.status, "failed");
  assert.equal(manyPagesRes.reason, "too_many_pages");

  // 6. DOCX ZIP bomb with forged uncompressed header size (actually inflates to 4 MB > 256 KB stream cap)
  const bombPayload = Buffer.alloc(4 * 1024 * 1024, 0x41);
  const zipBomb = buildZip([
    { name: "[Content_Types].xml", content: "<Types/>", compress: false },
    {
      name: "word/document.xml",
      content: bombPayload,
      compress: true,
      forgedUncompressedSize: 100, // lies about its expanded size!
    },
  ]);
  const zipBombRes = await parseResumeInWorker(zipBomb, "bomb.docx", {
    maxStreamBytes: 256 * 1024,
    maxTotalDecompressedBytes: 512 * 1024,
  });
  assert.equal(zipBombRes.status, "failed");
  assert.equal(zipBombRes.reason, "decompression_limit");

  // 7. PDF FlateDecode bomb (small compressed stream that expands past maxStreamBytes)
  const flateBombData = deflateSync(Buffer.alloc(3 * 1024 * 1024, 0x20));
  const flatePdf = Buffer.concat([
    Buffer.from(
      "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n" +
        `4 0 obj\n<< /Length ${flateBombData.length} /Filter /FlateDecode >>\nstream\n`,
      "latin1",
    ),
    flateBombData,
    Buffer.from(
      "\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
      "latin1",
    ),
  ]);
  const flateRes = await parseResumeInWorker(flatePdf, "flate-bomb.pdf", {
    maxStreamBytes: 256 * 1024,
    maxTotalDecompressedBytes: 512 * 1024,
  });
  assert.equal(flateRes.status, "failed");
  assert.equal(flateRes.reason, "decompression_limit");

  // 8. DOCX with XXE / billion-laughs <!ENTITY> declaration is rejected safely
  const xxeDocx = buildDocx({
    rawDocumentXml:
      `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&lol2;</w:t></w:r></w:p></w:body></w:document>`,
  });
  const xxeRes = await parseResumeInWorker(xxeDocx, "xxe.docx");
  assert.equal(xxeRes.status, "failed");
  assert.equal(xxeRes.reason, "malformed");

  // 9. Macro-enabled DOCX containing word/vbaproject.bin is rejected
  const macroDocx = buildDocx({
    paragraphs: ["Normal text"],
    extraEntries: [{ name: "word/vbaProject.bin", content: "macro bytes" }],
  });
  const macroRes = await parseResumeInWorker(macroDocx, "macro.docx");
  assert.equal(macroRes.status, "failed");
  assert.equal(macroRes.reason, "malformed");

  // 10. Hard timeout terminates worker cleanly
  const samplePdf = buildPdf({ pages: [{ lines: ["Alex Rivera", "alex@example.com"] }] });
  const timedOut = await parseResumeInWorker(samplePdf, "slow.pdf", { timeoutMs: 40, testDelayMs: 500 });
  assert.equal(timedOut.status, "failed");
  assert.equal(timedOut.reason, "timeout");
});

test("prefill never overwrites fields the user already typed or edited, and ignores date ranges as phones", () => {
  const prefill = extractResumePrefill(
    [
      "RESUME",
      "Senior Software Engineer",
      "Jordan Alvarez",
      "jordan.alvarez@example.com",
      "Work History: 2020-2024",
      "Phone: +1 415-555-0199",
      "https://github.com/jalvarez-example",
    ].join("\n"),
    ["https://www.linkedin.com/in/jordan-alvarez"],
  );
  assert.equal(prefill.fullName, "Jordan Alvarez");
  assert.equal(prefill.email, "jordan.alvarez@example.com");
  assert.equal(prefill.phone, "+1 415-555-0199");
  assert.equal(prefill.linkedinUrl, "https://www.linkedin.com/in/jordan-alvarez");

  const merged = mergePrefillValues(
    { fullName: "Already Typed Name", email: "", phone: "", linkedinUrl: "" },
    new Set(["email"]), // user edited & cleared email while parse was in flight
    prefill,
  );
  assert.equal(merged.next.fullName, "Already Typed Name");
  assert.equal(merged.next.email, "");
  assert.equal(merged.next.phone, "+1 415-555-0199");
  assert.equal(merged.next.linkedinUrl, "https://www.linkedin.com/in/jordan-alvarez");
  assert.deepEqual(merged.applied, ["phone", "linkedinUrl"]);
});

test("performance guard: realistic PDF, DOCX, and hostile decompression bombs complete well within latency budgets", async () => {
  const largeLines = Array.from(
    { length: 60 },
    (_, i) => `Bullet ${i + 1}: Built resilient distributed services in TypeScript, Go, and PostgreSQL for team ${i % 7}.`,
  );
  const multiPagePdf = buildPdf({
    pages: Array.from({ length: 5 }, (_, p) => ({
      compress: true,
      lines: p === 0 ? ["Casey Morgan", "casey.morgan@example.com", "(415) 555-0133", ...largeLines] : largeLines,
    })),
  });
  const richDocx = buildDocx({
    headerLines: ["Casey Morgan", "casey.morgan@example.com"],
    paragraphs: Array.from({ length: 200 }, (_, i) => `Experience item ${i + 1}: Led infrastructure migrations and reliability reviews.`),
  });
  const bomb = buildZip([
    { name: "[Content_Types].xml", content: "<Types/>", compress: false },
    { name: "word/document.xml", content: Buffer.alloc(16 * 1024 * 1024, 0x42), compress: true, forgedUncompressedSize: 64 },
  ]);

  const t0 = performance.now();
  const pdfRes = await parseResumeInWorker(multiPagePdf, "five-page.pdf");
  const pdfMs = performance.now() - t0;
  assert.equal(pdfRes.status, "parsed");
  assert.equal(pdfRes.pageCount, 5);
  assert.ok(pdfMs < 1500, `5-page PDF parse took ${pdfMs.toFixed(0)}ms (budget: 1500ms)`);

  const t1 = performance.now();
  const docxRes = await parseResumeInWorker(richDocx, "long.docx");
  const docxMs = performance.now() - t1;
  assert.equal(docxRes.status, "parsed");
  assert.ok(docxMs < 1500, `Large DOCX parse took ${docxMs.toFixed(0)}ms (budget: 1500ms)`);

  const t2 = performance.now();
  const bombRes = await parseResumeInWorker(bomb, "bomb.docx");
  const bombMs = performance.now() - t2;
  assert.equal(bombRes.status, "failed");
  assert.equal(bombRes.reason, "decompression_limit");
  assert.ok(bombMs < 1500, `16 MB ZIP bomb took ${bombMs.toFixed(0)}ms to reject (budget: 1500ms)`);

  // Main-thread prefill ReDoS guard: adversarial trailing punctuation in giant URL finishes in < 50ms.
  const t3 = performance.now();
  const adversarial = `https://${".".repeat(50_000)}a\n${"1".repeat(50_000)}a`;
  const prefillRes = extractResumePrefill(adversarial);
  const prefillMs = performance.now() - t3;
  assert.equal(prefillRes.linkedinUrl, null);
  assert.ok(prefillMs < 100, `Adversarial prefill took ${prefillMs.toFixed(1)}ms (budget: 100ms)`);
});
