import { deflateRawSync, deflateSync } from "node:zlib";

/**
 * Synthetic PDF and DOCX fixture builders for unit and integration tests (#315).
 * Uses only fictional names, `@example.com` emails, and `555` numbers.
 */

type ZipEntrySpec = {
  name: string;
  content: Buffer | string;
  compress?: boolean;
  /** Optional forged uncompressed size in headers (for zip-bomb testing). */
  forgedUncompressedSize?: number;
  /** Optional ZIP general-purpose bit flag (bit 0 = encrypted). */
  flags?: number;
};

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZip(entries: ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, "utf8");
    const compress = entry.compress ?? true;
    const data = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;
    const flags = entry.flags ?? 0;
    const crc = crc32(raw);
    const uncompSize = entry.forgedUncompressedSize ?? raw.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(uncompSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(uncompSize, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildDocx(opts: {
  paragraphs?: string[];
  headerLines?: string[];
  footerLines?: string[];
  hyperlinks?: string[];
  rawDocumentXml?: string;
  extraEntries?: ZipEntrySpec[];
}): Buffer {
  const toXml = (lines: string[]) =>
    lines.map((line) => `<w:p><w:r><w:t>${escapeXml(line)}</w:t></w:r></w:p>`).join("");

  const docXml =
    opts.rawDocumentXml ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>${toXml(opts.paragraphs ?? [])}</w:body></w:document>`;

  const entries: ZipEntrySpec[] = [
    {
      name: "[Content_Types].xml",
      content:
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `</Types>`,
    },
    { name: "word/document.xml", content: docXml },
  ];

  if (opts.headerLines?.length) {
    entries.push({
      name: "word/header1.xml",
      content:
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${toXml(opts.headerLines)}</w:hdr>`,
    });
  }

  if (opts.footerLines?.length) {
    entries.push({
      name: "word/footer1.xml",
      content:
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${toXml(opts.footerLines)}</w:ftr>`,
    });
  }

  if (opts.hyperlinks?.length) {
    const relItems = opts.hyperlinks
      .map(
        (href, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(href)}" TargetMode="External"/>`,
      )
      .join("");
    entries.push({
      name: "word/_rels/document.xml.rels",
      content:
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relItems}</Relationships>`,
    });
  }

  if (opts.extraEntries) entries.push(...opts.extraEntries);
  return buildZip(entries);
}

function pdfEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export type PdfPageSpec = {
  lines?: string[];
  /** Custom raw PDF content stream operators (overrides `lines`). */
  rawStream?: string;
  compress?: boolean;
  uriLinks?: string[];
};

export function buildPdf(opts: {
  pages: PdfPageSpec[];
  encrypt?: boolean;
  /** Optional custom ToUnicode CMap stream applied to /F1. */
  toUnicodeCMap?: string;
  /** Optional Form XObject referenced as /Fm1. */
  formXObjectStream?: string;
}): Buffer {
  const objects: Array<{ id: number; body: Buffer }> = [];
  let nextId = 1;
  const alloc = () => nextId++;

  const catalogId = alloc(); // 1
  const pagesId = alloc(); // 2
  const fontId = alloc(); // 3
  const cmapId = opts.toUnicodeCMap ? alloc() : null;
  const formId = opts.formXObjectStream ? alloc() : null;
  const encryptId = opts.encrypt ? alloc() : null;

  const pageIds: number[] = [];

  for (const page of opts.pages) {
    const pageId = alloc();
    const contentId = alloc();
    pageIds.push(pageId);

    const annotIds: number[] = [];
    for (const uri of page.uriLinks ?? []) {
      const annotId = alloc();
      annotIds.push(annotId);
      objects.push({
        id: annotId,
        body: Buffer.from(`<< /Type /Annot /Subtype /Link /A << /S /URI /URI (${pdfEscape(uri)}) >> >>`, "latin1"),
      });
    }

    const streamStr =
      page.rawStream ??
      [
        "BT",
        "/F1 11 Tf",
        "72 740 Td",
        ...(page.lines ?? []).flatMap((line, idx) =>
          idx === 0 ? [`(${pdfEscape(line)}) Tj`] : ["0 -16 Td", `(${pdfEscape(line)}) Tj`],
        ),
        "ET",
      ].join("\n");

    const rawBytes = Buffer.from(streamStr, "latin1");
    const payload = page.compress ? deflateSync(rawBytes) : rawBytes;
    const filterPart = page.compress ? " /Filter /FlateDecode" : "";
    objects.push({
      id: contentId,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${payload.length}${filterPart} >>\nstream\n`, "latin1"),
        payload,
        Buffer.from("\nendstream", "latin1"),
      ]),
    });

    const xObjPart = formId ? ` /XObject << /Fm1 ${formId} 0 R >>` : "";
    const annotsPart = annotIds.length ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
    objects.push({
      id: pageId,
      body: Buffer.from(
        `<< /Type /Page /Parent ${pagesId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >>${xObjPart} >> /Contents ${contentId} 0 R${annotsPart} >>`,
        "latin1",
      ),
    });
  }

  objects.push({
    id: catalogId,
    body: Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, "latin1"),
  });
  objects.push({
    id: pagesId,
    body: Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`, "latin1"),
  });
  objects.push({
    id: fontId,
    body: Buffer.from(
      `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding${cmapId ? ` /ToUnicode ${cmapId} 0 R` : ""} >>`,
      "latin1",
    ),
  });

  if (cmapId && opts.toUnicodeCMap) {
    const cmapBytes = deflateSync(Buffer.from(opts.toUnicodeCMap, "latin1"));
    objects.push({
      id: cmapId,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${cmapBytes.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
        cmapBytes,
        Buffer.from("\nendstream", "latin1"),
      ]),
    });
  }

  if (formId && opts.formXObjectStream) {
    const formBytes = Buffer.from(opts.formXObjectStream, "latin1");
    objects.push({
      id: formId,
      body: Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Form /Resources << /Font << /F1 ${fontId} 0 R >> >> /Length ${formBytes.length} >>\nstream\n`,
          "latin1",
        ),
        formBytes,
        Buffer.from("\nendstream", "latin1"),
      ]),
    });
  }

  if (encryptId) {
    objects.push({
      id: encryptId,
      body: Buffer.from(`<< /Filter /Standard /V 2 /R 3 /Length 128 /P -3904 >>`, "latin1"),
    });
  }

  objects.sort((a, b) => a.id - b.id);
  const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n", "latin1")];
  const offsets = new Map<number, number>();
  let pos = chunks[0].length;

  for (const obj of objects) {
    offsets.set(obj.id, pos);
    const header = Buffer.from(`${obj.id} 0 obj\n`, "latin1");
    const footer = Buffer.from("\nendobj\n", "latin1");
    chunks.push(header, obj.body, footer);
    pos += header.length + obj.body.length + footer.length;
  }

  const xrefOffset = pos;
  const maxId = objects[objects.length - 1]?.id ?? 0;
  const xrefLines = [`xref`, `0 ${maxId + 1}`, `0000000000 65535 f `];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id);
    xrefLines.push(off !== undefined ? `${String(off).padStart(10, "0")} 00000 n ` : `0000000000 65535 f `);
  }
  const encryptPart = encryptId ? ` /Encrypt ${encryptId} 0 R` : "";
  const trailer =
    `${xrefLines.join("\n")}\n` +
    `trailer\n<< /Size ${maxId + 1} /Root ${catalogId} 0 R${encryptPart} >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, "latin1"));

  return Buffer.concat(chunks);
}

/** Build a PDF 1.5+ file using an XRef stream and an ObjStm compressed object stream. */
export function buildPdf15WithObjStm(lines: string[]): Buffer {
  // Object 1 (Catalog) and Object 2 (Pages) live inside ObjStm (object 5).
  const obj1 = `<< /Type /Catalog /Pages 2 0 R >>`;
  const obj2 = `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`;
  const objStmHeader = `1 0 2 ${obj1.length + 1} `;
  const objStmRaw = Buffer.from(`${objStmHeader}${obj1}\n${obj2}`, "latin1");
  const objStmPayload = deflateSync(objStmRaw);

  const contentRaw = Buffer.from(
    [
      "BT",
      "/F1 11 Tf",
      "72 740 Td",
      ...lines.flatMap((line, i) => (i === 0 ? [`(${pdfEscape(line)}) Tj`] : ["0 -16 Td", `(${pdfEscape(line)}) Tj`])),
      "ET",
    ].join("\n"),
    "latin1",
  );
  const contentPayload = deflateSync(contentRaw);

  const chunks: Buffer[] = [Buffer.from("%PDF-1.5\n", "latin1")];
  let pos = chunks[0].length;
  const offsets: Record<number, number> = {};

  const pushObj = (id: number, body: Buffer) => {
    offsets[id] = pos;
    const h = Buffer.from(`${id} 0 obj\n`, "latin1");
    const f = Buffer.from("\nendobj\n", "latin1");
    chunks.push(h, body, f);
    pos += h.length + body.length + f.length;
  };

  // 3: Page, 4: Content, 5: ObjStm, 6: Font
  pushObj(3, Buffer.from(`<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 6 0 R >> >> /Contents 4 0 R >>`, "latin1"));
  pushObj(
    4,
    Buffer.concat([
      Buffer.from(`<< /Length ${contentPayload.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      contentPayload,
      Buffer.from("\nendstream", "latin1"),
    ]),
  );
  pushObj(
    5,
    Buffer.concat([
      Buffer.from(`<< /Type /ObjStm /N 2 /First ${objStmHeader.length} /Length ${objStmPayload.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      objStmPayload,
      Buffer.from("\nendstream", "latin1"),
    ]),
  );
  pushObj(6, Buffer.from(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`, "latin1"));

  // 7: XRef stream with /W [1 4 2]
  const xrefOffset = pos;
  const rows: Buffer[] = [];
  const entry = (type: number, f2: number, f3: number) => {
    const b = Buffer.alloc(7);
    b.writeUInt8(type, 0);
    b.writeUInt32BE(f2, 1);
    b.writeUInt16BE(f3, 5);
    return b;
  };
  rows.push(entry(0, 0, 65535)); // 0: free
  rows.push(entry(2, 5, 0)); // 1: in ObjStm 5, index 0
  rows.push(entry(2, 5, 1)); // 2: in ObjStm 5, index 1
  rows.push(entry(1, offsets[3], 0)); // 3
  rows.push(entry(1, offsets[4], 0)); // 4
  rows.push(entry(1, offsets[5], 0)); // 5
  rows.push(entry(1, offsets[6], 0)); // 6
  rows.push(entry(1, xrefOffset, 0)); // 7

  const xrefData = deflateSync(Buffer.concat(rows));
  pushObj(
    7,
    Buffer.concat([
      Buffer.from(
        `<< /Type /XRef /Size 8 /Root 1 0 R /W [1 4 2] /Length ${xrefData.length} /Filter /FlateDecode >>\nstream\n`,
        "latin1",
      ),
      xrefData,
      Buffer.from("\nendstream", "latin1"),
    ]),
  );

  chunks.push(Buffer.from(`startxref\n${xrefOffset}\n%%EOF\n`, "latin1"));
  return Buffer.concat(chunks);
}
