/**
 * Sandboxed pure-local resume text extractor (#315).
 *
 * Runs inside a Node worker_threads Worker with an empty environment (`env: {}`),
 * V8 heap limits, and a hard wall-clock termination timer. Makes zero network,
 * filesystem, or database calls and uses only Node built-ins (`node:zlib`, `node:worker_threads`).
 */
import { inflateRawSync, inflateSync } from "node:zlib";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

const DEFAULT_LIMITS = {
  maxFileBytes: 5 * 1024 * 1024,
  maxPages: 25,
  maxStreamBytes: 2 * 1024 * 1024,
  maxTotalDecompressedBytes: 12 * 1024 * 1024,
  maxZipEntries: 500,
  maxTextChars: 100_000,
};

class ParseError extends Error {
  constructor(reason, message) {
    super(message || reason);
    this.reason = reason;
  }
}

/* ---------- Shared helpers ---------- */

function cleanText(raw, maxChars) {
  if (!raw) return "";
  // Strip NUL and non-whitespace control characters; normalize line endings and excessive blank lines.
  const cleaned = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars).trimEnd() : cleaned;
}

function dedupeLinks(links) {
  const seen = new Set();
  const out = [];
  for (const raw of links) {
    const value = String(raw || "").trim();
    if (!value || value.length > 500) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= 50) break;
  }
  return out;
}

function isOleSignature(buf) {
  if (buf.length < 8) return false;
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) return false;
  return true;
}

/* ---------- DOCX parser (ZIP + WordprocessingML) ---------- */

const XML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X"
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
      // Reject surrogate code points and disallowed control characters.
      if (code >= 0xd800 && code <= 0xdfff) return "";
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    return Object.prototype.hasOwnProperty.call(XML_ENTITIES, entity) ? XML_ENTITIES[entity] : match;
  });
}

function extractDocxXmlText(xml, maxChars) {
  // Refuse DOCTYPE entity definitions (XXE / billion-laughs defense in depth).
  if (/<!\s*ENTITY\b/i.test(xml)) {
    throw new ParseError("malformed", "XML entity declarations are not allowed.");
  }
  const parts = [];
  let len = 0;
  let inText = false;
  let i = 0;
  const n = xml.length;

  const push = (str) => {
    if (!str || len >= maxChars) return;
    const slice = len + str.length > maxChars ? str.slice(0, maxChars - len) : str;
    parts.push(slice);
    len += slice.length;
  };

  while (i < n && len < maxChars) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      if (inText) push(decodeXmlEntities(xml.slice(i)));
      break;
    }
    if (inText && lt > i) {
      push(decodeXmlEntities(xml.slice(i, lt)));
    }
    // Skip XML comments and CDATA/processing instructions safely.
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) break;
      if (inText) push(xml.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt === -1) break;
    const rawTag = xml.slice(lt + 1, gt).trim();
    const isClose = rawTag.startsWith("/");
    const isSelfClosing = rawTag.endsWith("/");
    const tagBody = rawTag.replace(/^\/|\/$/g, "").trim();
    const space = tagBody.search(/[\s/]/);
    const fullName = space === -1 ? tagBody : tagBody.slice(0, space);
    const colon = fullName.indexOf(":");
    const localName = (colon === -1 ? fullName : fullName.slice(colon + 1)).toLowerCase();

    if (!isClose) {
      if (localName === "t" && !isSelfClosing) {
        inText = true;
      } else if (localName === "tab") {
        push("\t");
      } else if (localName === "br" || localName === "cr") {
        push("\n");
      }
    } else {
      if (localName === "t") {
        inText = false;
      } else if (localName === "p" || localName === "tr") {
        push("\n");
      } else if (localName === "tc") {
        push("\t");
      }
    }
    i = gt + 1;
  }

  return parts.join("");
}

function extractRelsLinks(xml) {
  if (/<!\s*ENTITY\b/i.test(xml)) return [];
  const links = [];
  const tagRe = /<Relationship\b[^>]*>/gi;
  let match;
  while ((match = tagRe.exec(xml)) !== null) {
    const tag = match[0];
    if (!/TargetMode\s*=\s*["']External["']/i.test(tag)) continue;
    const targetMatch = /Target\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!targetMatch) continue;
    const url = decodeXmlEntities(targetMatch[1]).trim();
    if (/^(https?:\/\/|mailto:)/i.test(url)) links.push(url);
  }
  return links;
}

function parseDocx(buf, limits) {
  // Password-protected DOCX files saved by Word/LibreOffice use an OLE container holding EncryptionInfo / EncryptedPackage.
  if (isOleSignature(buf)) {
    const utf16 = buf.toString("utf16le");
    if (utf16.includes("EncryptedPackage") || utf16.includes("EncryptionInfo")) {
      throw new ParseError("password_protected", "DOCX file is password-protected.");
    }
    throw new ParseError("malformed", "File is an OLE container, not a valid DOCX.");
  }

  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    throw new ParseError("malformed", "Not a valid ZIP/DOCX container.");
  }

  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0 || buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) {
    throw new ParseError("malformed", "Invalid ZIP end-of-central-directory.");
  }

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entryCount === 0 || entryCount !== buf.readUInt16LE(eocd + 8) || cdOffset + cdSize > eocd) {
    throw new ParseError("malformed", "Invalid ZIP central directory.");
  }
  if (entryCount > limits.maxZipEntries) {
    throw new ParseError("decompression_limit", "ZIP archive exceeds maximum entry count.");
  }

  const entries = new Map();
  let cursor = cdOffset;
  let declaredExpanded = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ParseError("malformed", "Corrupt ZIP central directory entry.");
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLen + extraLen + commentLen;

    if (next > cdOffset + cdSize) throw new ParseError("malformed", "ZIP entry overflows central directory.");
    if (flags & 1) throw new ParseError("password_protected", "Encrypted ZIP entry in DOCX.");
    if (method !== 0 && method !== 8) throw new ParseError("malformed", "Unsupported ZIP compression method.");
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new ParseError("malformed", "Invalid ZIP local file header.");
    }

    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
      throw new ParseError("malformed", "Unsafe path in DOCX archive.");
    }
    const lower = name.toLowerCase();
    if (lower === "word/vbaproject.bin") {
      throw new ParseError("malformed", "Macro-enabled DOCX is not permitted.");
    }

    declaredExpanded += uncompSize;
    if (declaredExpanded > limits.maxTotalDecompressedBytes * 4) {
      throw new ParseError("decompression_limit", "DOCX declared size exceeds safety limit.");
    }

    entries.set(lower, { name: lower, method, compSize, uncompSize, localOffset });
    cursor = next;
  }

  if (cursor !== cdOffset + cdSize) {
    throw new ParseError("malformed", "Trailing bytes in ZIP central directory.");
  }
  if (!entries.has("[content_types].xml") || !entries.has("word/document.xml")) {
    throw new ParseError("malformed", "Missing required DOCX parts.");
  }

  let totalDecompressed = 0;
  const readEntry = (entry) => {
    const localNameLen = buf.readUInt16LE(entry.localOffset + 26);
    const localExtraLen = buf.readUInt16LE(entry.localOffset + 28);
    const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compSize;
    if (dataStart < 0 || dataEnd > cdOffset || dataEnd < dataStart) {
      throw new ParseError("malformed", "Corrupt ZIP entry bounds.");
    }
    const remaining = limits.maxTotalDecompressedBytes - totalDecompressed;
    if (remaining <= 0) throw new ParseError("decompression_limit", "DOCX exceeded decompression budget.");
    const cap = Math.min(limits.maxStreamBytes, remaining);
    const slice = buf.subarray(dataStart, dataEnd);

    let out;
    if (entry.method === 0) {
      if (slice.length > cap) throw new ParseError("decompression_limit", "DOCX entry exceeds size cap.");
      out = slice;
    } else {
      try {
        out = inflateRawSync(slice, { maxOutputLength: cap });
      } catch (err) {
        if (err && (err.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large/i.test(String(err.message)))) {
          throw new ParseError("decompression_limit", "DOCX decompression bomb detected.");
        }
        throw new ParseError("malformed", "Corrupt compressed stream in DOCX.");
      }
    }
    totalDecompressed += out.length;
    if (totalDecompressed > limits.maxTotalDecompressedBytes) {
      throw new ParseError("decompression_limit", "DOCX exceeded total decompression limit.");
    }
    return out.toString("utf8");
  };

  // Extract headers first (contact info is commonly placed there), then main document, then footers.
  const headers = [...entries.keys()].filter((k) => /^word\/header\d*\.xml$/.test(k)).sort();
  const footers = [...entries.keys()].filter((k) => /^word\/footer\d*\.xml$/.test(k)).sort();
  const rels = [...entries.keys()].filter((k) => /^word\/_rels\/(document|header\d*|footer\d*)\.xml\.rels$/.test(k)).sort();

  const textParts = [];
  for (const key of [...headers, "word/document.xml", ...footers]) {
    const entry = entries.get(key);
    if (!entry) continue;
    const xml = readEntry(entry);
    const extracted = extractDocxXmlText(xml, limits.maxTextChars);
    if (extracted.trim()) textParts.push(extracted);
  }

  const links = [];
  for (const key of rels) {
    const entry = entries.get(key);
    if (!entry) continue;
    try {
      links.push(...extractRelsLinks(readEntry(entry)));
    } catch (err) {
      if (err instanceof ParseError && err.reason === "decompression_limit") throw err;
    }
  }

  const text = cleanText(textParts.join("\n"), limits.maxTextChars);
  const cleanLinks = dedupeLinks(links);
  if (!text) {
    return { status: "unparsed", reason: "no_text_layer", text: null, links: cleanLinks, pageCount: null };
  }
  return { status: "parsed", reason: null, text, links: cleanLinks, pageCount: null };
}

/* ---------- PDF parser (pure JS, PDF 1.0–2.0) ---------- */

// WinAnsiEncoding (Windows-1252) differences above 0x7F.
const WIN_ANSI_HIGH = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
};

const GLYPH_MAP = {
  space: " ", exclam: "!", quotedbl: '"', numbersign: "#", dollar: "$", percent: "%",
  ampersand: "&", quotesingle: "'", parenleft: "(", parenright: ")", asterisk: "*",
  plus: "+", comma: ",", hyphen: "-", minus: "-", period: ".", slash: "/",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7",
  eight: "8", nine: "9", colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">",
  question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]",
  asciicircum: "^", underscore: "_", grave: "`", braceleft: "{", bar: "|", braceright: "}",
  asciitilde: "~", bullet: "•", endash: "–", emdash: "—", quoteleft: "‘", quoteright: "’",
  quotedblleft: "“", quotedblright: "”", ellipsis: "…", Euro: "€", trademark: "™",
  fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", nbspace: " ", nonbreakingspace: " ",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ",
  adieresis: "ä", edieresis: "ë", idieresis: "ï", odieresis: "ö", udieresis: "ü",
  ccedilla: "ç", Ccedilla: "Ç", agrave: "à", egrave: "è", ugrave: "ù",
};

function glyphNameToUnicode(name) {
  if (!name) return "";
  if (name.length === 1) return name;
  if (Object.prototype.hasOwnProperty.call(GLYPH_MAP, name)) return GLYPH_MAP[name];
  const uniMatch = /^uni([0-9A-Fa-f]{4})$/.exec(name);
  if (uniMatch) return String.fromCharCode(Number.parseInt(uniMatch[1], 16));
  const uMatch = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (uMatch) {
    const cp = Number.parseInt(uMatch[1], 16);
    if (cp > 0 && cp <= 0x10ffff) return String.fromCodePoint(cp);
  }
  return "";
}

function decodeWinAnsiByte(b) {
  if (Object.prototype.hasOwnProperty.call(WIN_ANSI_HIGH, b)) {
    return String.fromCharCode(WIN_ANSI_HIGH[b]);
  }
  return String.fromCharCode(b);
}

function isPdfWhitespace(b) {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
}

function isPdfDelimiter(b) {
  return (
    b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e ||
    b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d ||
    b === 0x2f || b === 0x25
  );
}

function decodeAsciiHex(buf) {
  const bytes = [];
  let hi = -1;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 0x3e) break; // '>'
    let nibble = -1;
    if (c >= 0x30 && c <= 0x39) nibble = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) nibble = c - 0x41 + 10;
    else if (c >= 0x61 && c <= 0x66) nibble = c - 0x61 + 10;
    else if (isPdfWhitespace(c)) continue;
    else break;
    if (hi === -1) hi = nibble;
    else {
      bytes.push((hi << 4) | nibble);
      hi = -1;
    }
  }
  if (hi !== -1) bytes.push(hi << 4);
  return Buffer.from(bytes);
}

function decodeAscii85(buf, maxOutputLength) {
  const out = [];
  const tuple = [];
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (isPdfWhitespace(c)) continue;
    if (c === 0x7e && buf[i + 1] === 0x3e) break; // ~>
    if (c === 0x7a && tuple.length === 0) {
      if (out.length + 4 > maxOutputLength) throw new ParseError("decompression_limit", "ASCII85 output exceeded cap.");
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 0x21 || c > 0x75) continue;
    tuple.push(c - 0x21);
    if (tuple.length === 5) {
      if (out.length + 4 > maxOutputLength) throw new ParseError("decompression_limit", "ASCII85 output exceeded cap.");
      const val = (((tuple[0] * 85 + tuple[1]) * 85 + tuple[2]) * 85 + tuple[3]) * 85 + tuple[4];
      out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
      tuple.length = 0;
    }
  }
  if (tuple.length > 1) {
    const count = tuple.length;
    while (tuple.length < 5) tuple.push(84);
    const val = (((tuple[0] * 85 + tuple[1]) * 85 + tuple[2]) * 85 + tuple[3]) * 85 + tuple[4];
    const bytes = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
    for (let j = 0; j < count - 1; j++) out.push(bytes[j]);
  }
  return Buffer.from(out);
}

function applyPredictor(data, params, maxOutputLength) {
  if (!params || typeof params !== "object") return data;
  const rawPredictor = Number(params.Predictor ?? 1);
  if (!Number.isFinite(rawPredictor) || rawPredictor <= 1) return data;
  const predictor = Math.trunc(rawPredictor);
  const rawColumns = Number(params.Columns ?? 1);
  const rawColors = Number(params.Colors ?? 1);
  const rawBpc = Number(params.BitsPerComponent ?? 8);
  const columns = Number.isFinite(rawColumns) && rawColumns >= 1 && rawColumns <= 100_000 ? Math.trunc(rawColumns) : 1;
  const colors = Number.isFinite(rawColors) && rawColors >= 1 && rawColors <= 16 ? Math.trunc(rawColors) : 1;
  const bpc = Number.isFinite(rawBpc) && rawBpc >= 1 && rawBpc <= 32 ? Math.trunc(rawBpc) : 8;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((columns * colors * bpc) / 8);
  if (rowBytes <= 0 || rowBytes > maxOutputLength) {
    throw new ParseError("decompression_limit", "Predictor row width exceeded safety limit.");
  }

  if (predictor === 2) {
    // TIFF Predictor 2 (horizontal differencing).
    const out = Buffer.from(data);
    for (let row = 0; row + rowBytes <= out.length; row += rowBytes) {
      for (let i = bpp; i < rowBytes; i++) {
        out[row + i] = (out[row + i] + out[row + i - bpp]) & 0xff;
      }
    }
    return out;
  }

  if (predictor >= 10 && predictor <= 15) {
    // PNG predictors: 1 filter byte + rowBytes per scanline.
    const stride = rowBytes + 1;
    const rows = Math.floor(data.length / stride);
    if (rows * rowBytes > maxOutputLength) {
      throw new ParseError("decompression_limit", "Predictor output exceeded cap.");
    }
    const out = Buffer.alloc(rows * rowBytes);
    for (let r = 0; r < rows; r++) {
      const filter = data[r * stride];
      const srcOff = r * stride + 1;
      const dstOff = r * rowBytes;
      const prevOff = (r - 1) * rowBytes;
      for (let i = 0; i < rowBytes; i++) {
        const raw = data[srcOff + i];
        const left = i >= bpp ? out[dstOff + i - bpp] : 0;
        const up = r > 0 ? out[prevOff + i] : 0;
        const upLeft = r > 0 && i >= bpp ? out[prevOff + i - bpp] : 0;
        let val = raw;
        if (filter === 1) val = (raw + left) & 0xff;
        else if (filter === 2) val = (raw + up) & 0xff;
        else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
        else if (filter === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          val = (raw + pr) & 0xff;
        }
        out[dstOff + i] = val;
      }
    }
    return out;
  }

  return data;
}

class PdfReader {
  constructor(buf, limits) {
    this.buf = buf;
    this.limits = limits;
    this.xref = new Map();
    this.objCache = new Map();
    this.objStmCache = new Map();
    this.totalDecompressed = 0;
    this.objectsParsed = 0;
    this.maxObjectsParsed = 15_000;
  }

  skipWs(buf, pos) {
    const n = buf.length;
    while (pos < n) {
      const b = buf[pos];
      if (isPdfWhitespace(b)) {
        pos++;
      } else if (b === 0x25) {
        // % comment until end of line
        while (pos < n && buf[pos] !== 0x0a && buf[pos] !== 0x0d) pos++;
      } else {
        break;
      }
    }
    return pos;
  }

  readName(buf, pos) {
    // Assumes buf[pos] === '/'
    pos++;
    let name = "";
    while (pos < buf.length && !isPdfWhitespace(buf[pos]) && !isPdfDelimiter(buf[pos])) {
      if (buf[pos] === 0x23 && pos + 2 < buf.length) {
        const hex = buf.subarray(pos + 1, pos + 3).toString("ascii");
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          name += String.fromCharCode(Number.parseInt(hex, 16));
          pos += 3;
          continue;
        }
      }
      name += String.fromCharCode(buf[pos]);
      pos++;
    }
    return { value: name, pos };
  }

  readLiteralString(buf, pos) {
    // Assumes buf[pos] === '('
    pos++;
    const bytes = [];
    let depth = 1;
    while (pos < buf.length && depth > 0) {
      const b = buf[pos++];
      if (b === 0x5c) {
        // Backslash escape
        if (pos >= buf.length) break;
        const next = buf[pos++];
        if (next === 0x6e) bytes.push(0x0a); // \n
        else if (next === 0x72) bytes.push(0x0d); // \r
        else if (next === 0x74) bytes.push(0x09); // \t
        else if (next === 0x62) bytes.push(0x08); // \b
        else if (next === 0x66) bytes.push(0x0c); // \f
        else if (next === 0x0d) {
          if (buf[pos] === 0x0a) pos++; // line continuation
        } else if (next === 0x0a) {
          // line continuation
        } else if (next >= 0x30 && next <= 0x37) {
          let oct = next - 0x30;
          for (let k = 0; k < 2 && pos < buf.length && buf[pos] >= 0x30 && buf[pos] <= 0x37; k++) {
            oct = (oct << 3) | (buf[pos++] - 0x30);
          }
          bytes.push(oct & 0xff);
        } else {
          bytes.push(next);
        }
      } else if (b === 0x28) {
        depth++;
        bytes.push(b);
      } else if (b === 0x29) {
        depth--;
        if (depth > 0) bytes.push(b);
      } else {
        bytes.push(b);
      }
    }
    return { value: { __pdfStr: true, bytes: Buffer.from(bytes) }, pos };
  }

  readHexString(buf, pos) {
    // Assumes buf[pos] === '<' and buf[pos+1] !== '<'
    pos++;
    const start = pos;
    while (pos < buf.length && buf[pos] !== 0x3e) pos++;
    const slice = buf.subarray(start, pos);
    if (pos < buf.length && buf[pos] === 0x3e) pos++;
    return { value: { __pdfStr: true, bytes: decodeAsciiHex(slice) }, pos };
  }

  readValue(buf, pos, depth = 0) {
    if (depth > 32) throw new ParseError("malformed", "PDF object nesting exceeded depth limit.");
    pos = this.skipWs(buf, pos);
    if (pos >= buf.length) return { value: null, pos };
    const b = buf[pos];

    // Dictionary << ... >> (null-prototype prevents __proto__/constructor collisions)
    if (b === 0x3c && buf[pos + 1] === 0x3c) {
      pos += 2;
      const dict = Object.create(null);
      let entries = 0;
      while (pos < buf.length) {
        pos = this.skipWs(buf, pos);
        if (pos >= buf.length) break;
        if (buf[pos] === 0x3e && buf[pos + 1] === 0x3e) {
          pos += 2;
          break;
        }
        if (buf[pos] !== 0x2f) {
          // Unexpected token inside dict: bail safely.
          break;
        }
        if (++entries > 2000) throw new ParseError("malformed", "PDF dictionary too large.");
        const keyRes = this.readName(buf, pos);
        const valRes = this.readValue(buf, keyRes.pos, depth + 1);
        dict[keyRes.value] = valRes.value;
        pos = valRes.pos;
      }
      return { value: dict, pos };
    }

    // Hex string <...>
    if (b === 0x3c) return this.readHexString(buf, pos);

    // Literal string (...)
    if (b === 0x28) return this.readLiteralString(buf, pos);

    // Array [...]
    if (b === 0x5b) {
      pos++;
      const arr = [];
      while (pos < buf.length) {
        pos = this.skipWs(buf, pos);
        if (pos >= buf.length) break;
        if (buf[pos] === 0x5d) {
          pos++;
          break;
        }
        if (arr.length > 10_000) throw new ParseError("malformed", "PDF array too large.");
        const item = this.readValue(buf, pos, depth + 1);
        arr.push(item.value);
        pos = item.pos;
      }
      return { value: arr, pos };
    }

    // Name /Foo
    if (b === 0x2f) {
      const res = this.readName(buf, pos);
      return { value: { __pdfName: res.value }, pos: res.pos };
    }

    // Token (number, boolean, null, or indirect reference `N G R`)
    const start = pos;
    while (pos < buf.length && !isPdfWhitespace(buf[pos]) && !isPdfDelimiter(buf[pos])) pos++;
    if (pos === start) {
      // Stray unexpected delimiter (e.g. `)`, `>`, `}`) — advance once so array loops never stall.
      return { value: null, pos: pos + 1 };
    }
    const tok = buf.subarray(start, pos).toString("latin1");
    if (tok === "true") return { value: true, pos };
    if (tok === "false") return { value: false, pos };
    if (tok === "null") return { value: null, pos };
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(tok)) {
      const num = Number(tok);
      // Look ahead for indirect reference `N G R` (only for non-negative integers).
      if (Number.isInteger(num) && num >= 0) {
        const p1 = this.skipWs(buf, pos);
        let p2 = p1;
        while (p2 < buf.length && buf[p2] >= 0x30 && buf[p2] <= 0x39) p2++;
        if (p2 > p1) {
          const p3 = this.skipWs(buf, p2);
          if (buf[p3] === 0x52 && (p3 + 1 >= buf.length || isPdfWhitespace(buf[p3 + 1]) || isPdfDelimiter(buf[p3 + 1]))) {
            const gen = Number(buf.subarray(p1, p2).toString("ascii"));
            return { value: { __pdfRef: num, gen }, pos: p3 + 1 };
          }
        }
      }
      return { value: num, pos };
    }
    return { value: tok, pos };
  }

  readIndirectObjectAt(offset) {
    if (offset < 0 || offset >= this.buf.length) return null;
    if (++this.objectsParsed > this.maxObjectsParsed) {
      throw new ParseError("malformed", "PDF object graph limit exceeded.");
    }
    let pos = this.skipWs(this.buf, offset);
    // Read `num gen obj`
    const numTok = this.readValue(this.buf, pos);
    const genTok = this.readValue(this.buf, numTok.pos);
    const kwPos = this.skipWs(this.buf, genTok.pos);
    if (this.buf.subarray(kwPos, kwPos + 3).toString("latin1") !== "obj") return null;
    const valRes = this.readValue(this.buf, kwPos + 3);
    const afterVal = this.skipWs(this.buf, valRes.pos);

    if (this.buf.subarray(afterVal, afterVal + 6).toString("latin1") === "stream") {
      let streamStart = afterVal + 6;
      if (this.buf[streamStart] === 0x0d && this.buf[streamStart + 1] === 0x0a) streamStart += 2;
      else if (this.buf[streamStart] === 0x0a || this.buf[streamStart] === 0x0d) streamStart += 1;

      const dict = valRes.value && typeof valRes.value === "object" ? valRes.value : {};
      let length = dict.Length;
      if (length && typeof length === "object" && length.__pdfRef !== undefined) {
        length = this.resolve(length);
      }

      let rawStream;
      if (typeof length === "number" && Number.isFinite(length) && length >= 0 && streamStart + length <= this.buf.length) {
        rawStream = this.buf.subarray(streamStart, streamStart + length);
      } else {
        const endIdx = this.buf.indexOf("endstream", streamStart, "latin1");
        if (endIdx === -1) throw new ParseError("malformed", "Unterminated PDF stream.");
        let end = endIdx;
        if (end > streamStart && this.buf[end - 1] === 0x0a) end--;
        if (end > streamStart && this.buf[end - 1] === 0x0d) end--;
        rawStream = this.buf.subarray(streamStart, end);
      }
      return { __pdfStream: true, dict, raw: rawStream };
    }
    return valRes.value;
  }

  decodeStream(streamObj) {
    if (!streamObj || !streamObj.__pdfStream) return Buffer.alloc(0);
    if (streamObj.decoded) return streamObj.decoded;
    const dict = streamObj.dict || {};
    let filterVal = this.resolve(dict.Filter);
    let parmsVal = this.resolve(dict.DecodeParms);

    const filters = [];
    if (Array.isArray(filterVal)) {
      for (const f of filterVal) {
        const rf = this.resolve(f);
        if (rf && rf.__pdfName) filters.push(rf.__pdfName);
      }
    } else if (filterVal && filterVal.__pdfName) {
      filters.push(filterVal.__pdfName);
    }

    if (filters.length > 8) {
      throw new ParseError("malformed", "PDF stream filter chain exceeds safety limit.");
    }
    const parmsList = Array.isArray(parmsVal) ? parmsVal : [parmsVal];
    let data = streamObj.raw;

    for (let i = 0; i < filters.length; i++) {
      const f = filters[i];
      const remaining = this.limits.maxTotalDecompressedBytes - this.totalDecompressed;
      if (remaining <= 0) throw new ParseError("decompression_limit", "PDF exceeded total decompression limit.");
      const cap = Math.min(this.limits.maxStreamBytes, remaining);

      if (f === "FlateDecode" || f === "Fl") {
        let inflated;
        try {
          inflated = inflateSync(data, { maxOutputLength: cap });
        } catch (err) {
          if (err && (err.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large/i.test(String(err.message)))) {
            throw new ParseError("decompression_limit", "PDF FlateDecode stream exceeded safety limit.");
          }
          // Some producers omit the 2-byte zlib header; try raw deflate once.
          try {
            inflated = inflateRawSync(data, { maxOutputLength: cap });
          } catch (err2) {
            if (err2 && (err2.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large/i.test(String(err2.message)))) {
              throw new ParseError("decompression_limit", "PDF FlateDecode stream exceeded safety limit.");
            }
            throw new ParseError("malformed", "Corrupt FlateDecode stream in PDF.");
          }
        }
        this.totalDecompressed += inflated.length;
        if (this.totalDecompressed > this.limits.maxTotalDecompressedBytes) {
          throw new ParseError("decompression_limit", "PDF exceeded total decompression budget.");
        }
        const rawParms = this.resolve(parmsList[i]);
        data = applyPredictor(inflated, rawParms, cap);
      } else if (f === "ASCIIHexDecode" || f === "AHx") {
        data = decodeAsciiHex(data);
        if (data.length > cap) throw new ParseError("decompression_limit", "PDF ASCIIHexDecode stream exceeded safety limit.");
        this.totalDecompressed += data.length;
        if (this.totalDecompressed > this.limits.maxTotalDecompressedBytes) {
          throw new ParseError("decompression_limit", "PDF exceeded total decompression budget.");
        }
      } else if (f === "ASCII85Decode" || f === "A85") {
        data = decodeAscii85(data, cap);
        this.totalDecompressed += data.length;
        if (this.totalDecompressed > this.limits.maxTotalDecompressedBytes) {
          throw new ParseError("decompression_limit", "PDF exceeded total decompression budget.");
        }
      } else if (f === "DCTDecode" || f === "JPXDecode" || f === "JBIG2Decode" || f === "CCITTFaxDecode") {
        // Image streams contain no text layer; return empty safely.
        data = Buffer.alloc(0);
        break;
      } else {
        // Unknown or unsupported stream filter; ignore safely rather than crashing.
        data = Buffer.alloc(0);
        break;
      }
    }

    streamObj.decoded = data;
    return data;
  }

  getObject(objNum, depth = 0) {
    if (depth > 24) throw new ParseError("malformed", "Circular PDF object reference.");
    if (this.objCache.has(objNum)) return this.objCache.get(objNum);
    const entry = this.xref.get(objNum);
    if (!entry) return null;
    // Sentinel prevents infinite recursion on self-referential objects.
    this.objCache.set(objNum, null);

    let val = null;
    if (entry.type === "direct") {
      val = this.readIndirectObjectAt(entry.offset);
    } else if (entry.type === "compressed") {
      val = this.readFromObjStm(entry.objStmNum, entry.index, depth + 1);
    }
    this.objCache.set(objNum, val);
    return val;
  }

  readFromObjStm(objStmNum, targetIndex, depth) {
    let parsed = this.objStmCache.get(objStmNum);
    if (!parsed) {
      const stm = this.getObject(objStmNum, depth + 1);
      if (!stm || !stm.__pdfStream) return null;
      const n = Number(this.resolve(stm.dict.N) || 0);
      const first = Number(this.resolve(stm.dict.First) || 0);
      if (!Number.isFinite(n) || n <= 0 || n > 10_000 || !Number.isFinite(first) || first < 0) return null;
      const decoded = this.decodeStream(stm);
      const header = decoded.subarray(0, Math.min(first, decoded.length)).toString("latin1").trim().split(/\s+/);
      const offsets = [];
      for (let i = 0; i < n && i * 2 + 1 < header.length; i++) {
        offsets.push(first + Number(header[i * 2 + 1]));
      }
      parsed = { decoded, offsets };
      this.objStmCache.set(objStmNum, parsed);
    }
    if (targetIndex < 0 || targetIndex >= parsed.offsets.length) return null;
    const off = parsed.offsets[targetIndex];
    if (off < 0 || off >= parsed.decoded.length) return null;
    return this.readValue(parsed.decoded, off).value;
  }

  resolve(val, depth = 0) {
    let current = val;
    let hops = 0;
    while (current && typeof current === "object" && current.__pdfRef !== undefined) {
      if (++hops > 16 || depth > 24) throw new ParseError("malformed", "Indirect reference cycle.");
      current = this.getObject(current.__pdfRef, depth + 1);
    }
    return current;
  }

  parseXrefTable(offset) {
    // Classic `xref` keyword followed by subsections and `trailer << ... >>`.
    let pos = this.skipWs(this.buf, offset);
    if (this.buf.subarray(pos, pos + 4).toString("latin1") !== "xref") return null;
    pos += 4;
    let subsections = 0;
    while (pos < this.buf.length) {
      pos = this.skipWs(this.buf, pos);
      if (this.buf.subarray(pos, pos + 7).toString("latin1") === "trailer") {
        pos += 7;
        const trailerRes = this.readValue(this.buf, pos);
        return trailerRes.value && typeof trailerRes.value === "object" ? trailerRes.value : null;
      }
      if (++subsections > 5000) throw new ParseError("malformed", "Too many xref subsections.");
      const startRes = this.readValue(this.buf, pos);
      const countRes = this.readValue(this.buf, startRes.pos);
      const startNum = Number(startRes.value);
      const count = Number(countRes.value);
      if (!Number.isInteger(startNum) || !Number.isInteger(count) || count < 0 || count > 200_000) {
        return null;
      }
      pos = countRes.pos;
      for (let i = 0; i < count; i++) {
        pos = this.skipWs(this.buf, pos);
        const lineEnd = pos + 18;
        if (lineEnd > this.buf.length) return null;
        const entryOff = Number.parseInt(this.buf.subarray(pos, pos + 10).toString("ascii"), 10);
        const flag = this.buf[pos + 17];
        if (flag === 0x6e && Number.isFinite(entryOff) && entryOff > 0) {
          // 'n' (in-use); keep newer entry from earlier incremental update if already recorded.
          if (!this.xref.has(startNum + i)) {
            this.xref.set(startNum + i, { type: "direct", offset: entryOff });
          }
        }
        pos = lineEnd;
        while (pos < this.buf.length && (this.buf[pos] === 0x20 || this.buf[pos] === 0x0d || this.buf[pos] === 0x0a)) pos++;
      }
    }
    return null;
  }

  parseXrefStream(offset) {
    const obj = this.readIndirectObjectAt(offset);
    if (!obj || !obj.__pdfStream || !obj.dict) return null;
    const typeName = obj.dict.Type && obj.dict.Type.__pdfName;
    if (typeName !== "XRef") return null;
    // Check encryption immediately before decoding anything further.
    if (obj.dict.Encrypt) {
      throw new ParseError("password_protected", "PDF is encrypted/password-protected.");
    }
    const w = Array.isArray(obj.dict.W) ? obj.dict.W.map(Number) : null;
    if (!w || w.length !== 3 || w.some((n) => !Number.isInteger(n) || n < 0 || n > 8)) {
      throw new ParseError("malformed", "Invalid XRef stream /W widths.");
    }
    const stride = w[0] + w[1] + w[2];
    if (stride <= 0) throw new ParseError("malformed", "Empty XRef stream /W.");

    const data = this.decodeStream(obj);
    const size = Number(obj.dict.Size || 0);
    const indexArr = Array.isArray(obj.dict.Index) ? obj.dict.Index.map(Number) : [0, size];

    const readInt = (buf, pos, len) => {
      let v = 0;
      for (let i = 0; i < len; i++) v = v * 256 + buf[pos + i];
      return v;
    };

    let dataPos = 0;
    for (let s = 0; s + 1 < indexArr.length; s += 2) {
      const startObj = indexArr[s];
      const count = indexArr[s + 1];
      if (!Number.isInteger(startObj) || !Number.isInteger(count) || count < 0 || count > 200_000) break;
      for (let i = 0; i < count && dataPos + stride <= data.length; i++) {
        const type = w[0] === 0 ? 1 : readInt(data, dataPos, w[0]);
        const f2 = w[1] === 0 ? 0 : readInt(data, dataPos + w[0], w[1]);
        const f3 = w[2] === 0 ? 0 : readInt(data, dataPos + w[0] + w[1], w[2]);
        dataPos += stride;
        const objNum = startObj + i;
        if (this.xref.has(objNum)) continue;
        if (type === 1 && f2 > 0) {
          this.xref.set(objNum, { type: "direct", offset: f2 });
        } else if (type === 2) {
          this.xref.set(objNum, { type: "compressed", objStmNum: f2, index: f3 });
        }
      }
    }
    return obj.dict;
  }

  scanFallbackObjects() {
    // Bounded fallback scan when a valid PDF has a slightly off startxref offset.
    const latin = this.buf.toString("latin1");
    const objRe = /(?:^|[\r\n])(\d+)\s+(\d+)\s+obj(?:\s|<<|\[|\(|\/)/g;
    let m;
    let count = 0;
    while ((m = objRe.exec(latin)) !== null && ++count <= 20_000) {
      const objNum = Number(m[1]);
      const start = m.index + (latin[m.index] === "\r" || latin[m.index] === "\n" ? 1 : 0);
      this.xref.set(objNum, { type: "direct", offset: start });
    }
    const trailerIdx = latin.lastIndexOf("trailer");
    if (trailerIdx !== -1) {
      const res = this.readValue(this.buf, trailerIdx + 7);
      if (res.value && typeof res.value === "object") return res.value;
    }
    return null;
  }

  loadTrailer() {
    // Find `startxref` near the end of the file.
    const tailStart = Math.max(0, this.buf.length - 4096);
    const tail = this.buf.subarray(tailStart).toString("latin1");
    const sxIdx = tail.lastIndexOf("startxref");
    let primaryTrailer = null;

    if (sxIdx !== -1) {
      const after = tail.slice(sxIdx + 9).trim();
      const m = /^(\d+)/.exec(after);
      if (m) {
        let nextOffset = Number(m[1]);
        const visited = new Set();
        for (let step = 0; step < 20 && Number.isFinite(nextOffset) && nextOffset > 0 && nextOffset < this.buf.length; step++) {
          if (visited.has(nextOffset)) break;
          visited.add(nextOffset);
          const pos = this.skipWs(this.buf, nextOffset);
          let trailer = null;
          if (this.buf.subarray(pos, pos + 4).toString("latin1") === "xref") {
            trailer = this.parseXrefTable(pos);
          } else {
            trailer = this.parseXrefStream(pos);
          }
          if (!trailer) break;
          if (trailer.Encrypt) {
            throw new ParseError("password_protected", "PDF is encrypted/password-protected.");
          }
          if (!primaryTrailer) primaryTrailer = trailer;
          if (typeof trailer.XRefStm === "number" && !visited.has(trailer.XRefStm)) {
            this.parseXrefStream(trailer.XRefStm);
          }
          nextOffset = typeof trailer.Prev === "number" ? trailer.Prev : -1;
        }
      }
    }

    if (!primaryTrailer || !primaryTrailer.Root) {
      const fallback = this.scanFallbackObjects();
      if (fallback) {
        if (fallback.Encrypt) throw new ParseError("password_protected", "PDF is encrypted/password-protected.");
        primaryTrailer = fallback;
      }
    }

    if (!primaryTrailer || !primaryTrailer.Root) {
      throw new ParseError("malformed", "Could not locate PDF document catalog.");
    }
    return primaryTrailer;
  }

  collectPages(nodeRef, inheritedResources, pages, visited) {
    const refId = nodeRef && typeof nodeRef === "object" && nodeRef.__pdfRef !== undefined ? nodeRef.__pdfRef : null;
    if (refId !== null) {
      if (visited.has(refId)) throw new ParseError("malformed", "Circular PDF page tree.");
      visited.add(refId);
    }
    const node = this.resolve(nodeRef);
    if (!node || typeof node !== "object") return;
    const type = node.Type && node.Type.__pdfName;
    const ownRes = this.resolve(node.Resources);
    const mergedResources = mergeResources(this, inheritedResources, ownRes);

    if (type === "Page") {
      if (pages.length >= this.limits.maxPages) {
        throw new ParseError("too_many_pages", `PDF exceeds ${this.limits.maxPages}-page limit.`);
      }
      pages.push({ page: node, resources: mergedResources });
      return;
    }

    const kids = this.resolve(node.Kids);
    if (Array.isArray(kids)) {
      for (const kid of kids) {
        this.collectPages(kid, mergedResources, pages, visited);
      }
    }
  }
}

function mergeResources(reader, parent, child) {
  if (!parent) return child || Object.create(null);
  if (!child || typeof child !== "object") return parent;
  const merged = Object.assign(Object.create(null), parent, child);
  for (const sub of ["Font", "XObject"]) {
    const pSub = reader.resolve(parent[sub]);
    const cSub = reader.resolve(child[sub]);
    if (pSub && typeof pSub === "object" && cSub && typeof cSub === "object") {
      merged[sub] = Object.assign(Object.create(null), pSub, cSub);
    }
  }
  return merged;
}

function decodeUtf16BeHex(hex) {
  let out = "";
  for (let i = 0; i + 4 <= hex.length; i += 4) {
    const code = Number.parseInt(hex.slice(i, i + 4), 16);
    if (Number.isFinite(code) && code > 0) out += String.fromCharCode(code);
  }
  return out || (hex.length === 2 ? String.fromCharCode(Number.parseInt(hex, 16)) : "");
}

/** Extract delimited CMap sections using linear indexOf scans (no regex backtracking). */
function extractSections(text, startMarker, endMarker) {
  const sections = [];
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf(startMarker, pos);
    if (start === -1) break;
    const bodyStart = start + startMarker.length;
    const end = text.indexOf(endMarker, bodyStart);
    if (end === -1) break;
    sections.push(text.slice(bodyStart, end));
    pos = end + endMarker.length;
    if (sections.length >= 256) break;
  }
  return sections;
}

function parseToUnicodeCMap(text) {
  const map = new Map();
  const MAX_CMAP_ENTRIES = 65_536;
  let codeBytes = 1;

  // Respect begincodespacerange when present (accurately distinguishes 1-byte vs 2-byte fonts).
  let sawCodespace = false;
  for (const body of extractSections(text, "begincodespacerange", "endcodespacerange")) {
    for (const m of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      sawCodespace = true;
      if (m[1].length > 2 || m[2].length > 2) codeBytes = 2;
    }
  }

  for (const body of extractSections(text, "beginbfchar", "endbfchar")) {
    for (const m of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      if (map.size >= MAX_CMAP_ENTRIES) break;
      const srcHex = m[1];
      const dstHex = m[2];
      const code = Number.parseInt(srcHex, 16);
      if (!sawCodespace && srcHex.length > 2) codeBytes = 2;
      map.set(code, decodeUtf16BeHex(dstHex));
    }
  }

  for (const body of extractSections(text, "beginbfrange", "endbfrange")) {
    const rangeRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g;
    for (const m of body.matchAll(rangeRe)) {
      if (map.size >= MAX_CMAP_ENTRIES) break;
      const start = Number.parseInt(m[1], 16);
      const end = Number.parseInt(m[2], 16);
      if (!sawCodespace && (m[1].length > 2 || m[2].length > 2)) codeBytes = 2;
      if (end < start || end - start > 4096) continue;
      if (m[3]) {
        // Increment the last 16-bit code unit (handles both single BMP chars and multi-unit UTF-16BE ligatures).
        const dstHex = m[3];
        if (dstHex.length <= 4) {
          let dstCode = Number.parseInt(dstHex, 16);
          for (let c = start; c <= end && map.size < MAX_CMAP_ENTRIES; c++, dstCode++) {
            map.set(c, String.fromCodePoint(dstCode <= 0x10ffff ? dstCode : 0xfffd));
          }
        } else {
          const prefix = decodeUtf16BeHex(dstHex.slice(0, -4));
          let lastUnit = Number.parseInt(dstHex.slice(-4), 16);
          for (let c = start; c <= end && map.size < MAX_CMAP_ENTRIES; c++, lastUnit++) {
            map.set(c, prefix + String.fromCharCode(lastUnit & 0xffff));
          }
        }
      } else if (m[4]) {
        const dsts = [...m[4].matchAll(/<([0-9a-fA-F]+)>/g)];
        for (let i = 0; i < dsts.length && start + i <= end && map.size < MAX_CMAP_ENTRIES; i++) {
          map.set(start + i, decodeUtf16BeHex(dsts[i][1]));
        }
      }
    }
  }

  return { map, codeBytes };
}

function buildFontDecoder(reader, fontObj) {
  const font = reader.resolve(fontObj);
  if (!font || typeof font !== "object") {
    return (bytes) => decodeDefaultPdfBytes(bytes);
  }

  // 1. Prefer ToUnicode CMap (used by Word, Google Docs, Chrome/Skia, LaTeX, LibreOffice).
  const toUnicodeStream = reader.resolve(font.ToUnicode);
  if (toUnicodeStream && toUnicodeStream.__pdfStream) {
    try {
      const cmapText = reader.decodeStream(toUnicodeStream).toString("latin1");
      const { map, codeBytes } = parseToUnicodeCMap(cmapText);
      if (map.size > 0) {
        return (bytes) => {
          let out = "";
          if (codeBytes === 2 && bytes.length >= 2) {
            for (let i = 0; i + 1 < bytes.length; i += 2) {
              const code = (bytes[i] << 8) | bytes[i + 1];
              if (map.has(code)) out += map.get(code);
              else if (map.has(bytes[i])) out += map.get(bytes[i]);
            }
          } else {
            for (let i = 0; i < bytes.length; i++) {
              const b = bytes[i];
              out += map.has(b) ? map.get(b) : decodeWinAnsiByte(b);
            }
          }
          return out;
        };
      }
    } catch (err) {
      if (err instanceof ParseError && err.reason === "decompression_limit") throw err;
    }
  }

  // 2. Encoding / Differences map.
  const diffs = new Map();
  const encoding = reader.resolve(font.Encoding);
  if (encoding && typeof encoding === "object" && Array.isArray(encoding.Differences)) {
    let code = 0;
    for (const item of encoding.Differences) {
      if (typeof item === "number") {
        code = item;
      } else if (item && item.__pdfName) {
        const mapped = glyphNameToUnicode(item.__pdfName);
        if (mapped) diffs.set(code, mapped);
        code++;
      }
    }
  }

  // Type0 Identity-H without ToUnicode: treat 2-byte big-endian values as ASCII/BMP fallback if printable.
  const isIdentityH =
    font.Subtype && font.Subtype.__pdfName === "Type0" &&
    encoding && encoding.__pdfName && /^Identity-/i.test(encoding.__pdfName);

  return (bytes) => {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      let out = "";
      for (let i = 2; i + 1 < bytes.length; i += 2) {
        out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      }
      return out;
    }
    if (isIdentityH && bytes.length >= 2 && bytes.length % 2 === 0) {
      let out = "";
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        const cp = (bytes[i] << 8) | bytes[i + 1];
        if (cp >= 0x20 && cp <= 0x7e) out += String.fromCharCode(cp);
      }
      if (out.length > 0) return out;
    }
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += diffs.has(b) ? diffs.get(b) : decodeWinAnsiByte(b);
    }
    return out;
  };
}

function decodeDefaultPdfBytes(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += decodeWinAnsiByte(bytes[i]);
  return out;
}

function extractTextFromContentStream(reader, contentBuf, resources, outChunks, state, depth = 0) {
  if (depth > 6 || state.chars >= reader.limits.maxTextChars) return;

  const fontsDict = reader.resolve(resources && resources.Font) || {};
  const xObjectsDict = reader.resolve(resources && resources.XObject) || {};
  const fontDecoders = new Map();
  const getDecoder = (fontName) => {
    if (!fontName) return decodeDefaultPdfBytes;
    if (fontDecoders.has(fontName)) return fontDecoders.get(fontName);
    const dec = buildFontDecoder(reader, fontsDict[fontName]);
    fontDecoders.set(fontName, dec);
    return dec;
  };

  let pos = 0;
  const n = contentBuf.length;
  const operands = [];
  let inText = false;
  let currentFont = null;
  let fontSize = 12;
  let tx = 0;
  let ty = 0;
  let lastY = null;
  let lastX = null;
  let ops = 0;

  const append = (str) => {
    if (!str || state.chars >= reader.limits.maxTextChars) return;
    const slice = state.chars + str.length > reader.limits.maxTextChars
      ? str.slice(0, reader.limits.maxTextChars - state.chars)
      : str;
    outChunks.push(slice);
    state.chars += slice.length;
    state.lastChar = slice[slice.length - 1] || state.lastChar;
  };

  const ensureSpace = () => {
    if (state.lastChar && !/\s/.test(state.lastChar)) append(" ");
  };

  const ensureNewline = () => {
    if (state.lastChar && state.lastChar !== "\n") append("\n");
  };

  while (pos < n && state.chars < reader.limits.maxTextChars) {
    pos = reader.skipWs(contentBuf, pos);
    if (pos >= n) break;
    if (++ops > 250_000) break;

    const b = contentBuf[pos];
    if (b === 0x28 || b === 0x3c || b === 0x5b || b === 0x2f) {
      const res = reader.readValue(contentBuf, pos);
      operands.push(res.value);
      pos = res.pos;
      continue;
    }

    const start = pos;
    while (pos < n && !isPdfWhitespace(contentBuf[pos]) && !isPdfDelimiter(contentBuf[pos])) pos++;
    const tok = contentBuf.subarray(start, pos).toString("latin1");
    if (!tok) {
      pos++;
      continue;
    }

    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(tok)) {
      operands.push(Number(tok));
      continue;
    }

    // Inline image `BI ... ID ... EI`: skip safely to `EI`.
    if (tok === "BI") {
      const ei = contentBuf.indexOf("EI", pos, "latin1");
      if (ei === -1) break;
      pos = ei + 2;
      operands.length = 0;
      continue;
    }

    switch (tok) {
      case "BT":
        inText = true;
        tx = 0;
        ty = 0;
        break;
      case "ET":
        inText = false;
        ensureNewline();
        lastY = null;
        lastX = null;
        break;
      case "Tf":
        if (operands.length >= 2) {
          const fn = operands[operands.length - 2];
          const fs = operands[operands.length - 1];
          currentFont = fn && fn.__pdfName ? fn.__pdfName : null;
          if (typeof fs === "number" && fs > 0) fontSize = fs;
        }
        break;
      case "Td":
      case "TD":
        if (inText && operands.length >= 2) {
          const dx = Number(operands[operands.length - 2]) || 0;
          const dy = Number(operands[operands.length - 1]) || 0;
          tx += dx;
          ty += dy;
          if (Math.abs(dy) > 2) ensureNewline();
          else if (Math.abs(dx) > fontSize * 0.25) ensureSpace();
          lastX = tx;
          lastY = ty;
        }
        break;
      case "Tm":
        if (inText && operands.length >= 6) {
          const newX = Number(operands[operands.length - 2]) || 0;
          const newY = Number(operands[operands.length - 1]) || 0;
          if (lastY !== null && Math.abs(newY - lastY) > 2) {
            ensureNewline();
          } else if (lastX !== null && Math.abs(newX - lastX) > fontSize * 0.25) {
            ensureSpace();
          }
          tx = newX;
          ty = newY;
          lastX = tx;
          lastY = ty;
        }
        break;
      case "T*":
        if (inText) ensureNewline();
        break;
      case "Tj":
      case "'":
      case '"': {
        if (tok === "'" || tok === '"') ensureNewline();
        const strObj = operands[operands.length - 1];
        if (strObj && strObj.__pdfStr) {
          append(getDecoder(currentFont)(strObj.bytes));
        }
        break;
      }
      case "TJ": {
        const arr = operands[operands.length - 1];
        if (Array.isArray(arr)) {
          const dec = getDecoder(currentFont);
          for (const item of arr) {
            if (item && item.__pdfStr) {
              append(dec(item.bytes));
            } else if (typeof item === "number" && item <= -140) {
              // Significant negative kerning adjustment represents a word space in PDF TJ arrays.
              ensureSpace();
            }
          }
        }
        break;
      }
      case "Do": {
        const xName = operands[operands.length - 1];
        if (xName && xName.__pdfName && xObjectsDict[xName.__pdfName]) {
          const refObj = xObjectsDict[xName.__pdfName];
          const refKey = refObj && refObj.__pdfRef !== undefined ? `ref:${refObj.__pdfRef}` : `name:${xName.__pdfName}`;
          if (!state.visitedXObjects.has(refKey)) {
            state.visitedXObjects.add(refKey);
            const xObj = reader.resolve(refObj);
            if (xObj && xObj.__pdfStream && xObj.dict && xObj.dict.Subtype && xObj.dict.Subtype.__pdfName === "Form") {
              const formBytes = reader.decodeStream(xObj);
              const formRes = mergeResources(reader, resources, reader.resolve(xObj.dict.Resources));
              extractTextFromContentStream(reader, formBytes, formRes, outChunks, state, depth + 1);
              ensureNewline();
            }
          }
        }
        break;
      }
      default:
        break;
    }

    operands.length = 0;
  }
}

function extractPageLinks(reader, page) {
  const links = [];
  const annots = reader.resolve(page.Annots);
  if (!Array.isArray(annots)) return links;
  for (const annotRef of annots) {
    const annot = reader.resolve(annotRef);
    if (!annot || typeof annot !== "object") continue;
    const action = reader.resolve(annot.A);
    if (!action || typeof action !== "object") continue;
    const uri = reader.resolve(action.URI);
    if (uri && uri.__pdfStr) {
      const value = decodeDefaultPdfBytes(uri.bytes).trim();
      if (/^(https?:\/\/|mailto:)/i.test(value)) links.push(value);
    }
  }
  return links;
}

function parsePdf(buf, limits) {
  // Verify PDF header and EOF marker.
  const head = buf.subarray(0, Math.min(1024, buf.length)).toString("latin1");
  if (!head.includes("%PDF-")) {
    throw new ParseError("malformed", "Missing %PDF- header.");
  }
  const tail = buf.subarray(Math.max(0, buf.length - 2048)).toString("latin1");
  if (!tail.includes("%%EOF")) {
    throw new ParseError("malformed", "Missing %%EOF marker.");
  }

  const reader = new PdfReader(buf, limits);
  const trailer = reader.loadTrailer();
  const catalog = reader.resolve(trailer.Root);
  if (!catalog || typeof catalog !== "object" || !catalog.Pages) {
    throw new ParseError("malformed", "Invalid PDF catalog.");
  }

  const pages = [];
  reader.collectPages(catalog.Pages, {}, pages, new Set());
  if (pages.length === 0) {
    throw new ParseError("malformed", "PDF contains no readable pages.");
  }

  const pageTexts = [];
  const links = [];
  const state = { chars: 0, lastChar: "", visitedXObjects: new Set() };

  for (const { page, resources } of pages) {
    links.push(...extractPageLinks(reader, page));
    const contents = reader.resolve(page.Contents);
    const streams = Array.isArray(contents) ? contents.map((c) => reader.resolve(c)) : contents ? [contents] : [];
    const decodedParts = [];
    for (const s of streams) {
      if (!s || !s.__pdfStream) continue;
      const decoded = reader.decodeStream(s);
      if (decoded.length > 0) decodedParts.push(decoded, Buffer.from("\n", "latin1"));
    }
    const chunks = [];
    if (decodedParts.length > 0) {
      // Concatenate multi-stream /Contents arrays so font/text state persists across stream boundaries.
      extractTextFromContentStream(reader, Buffer.concat(decodedParts), resources, chunks, state, 0);
    }
    const pageText = chunks.join("").trim();
    if (pageText) pageTexts.push(pageText);
    state.lastChar = "\n";
    if (state.chars >= limits.maxTextChars) break;
  }

  const text = cleanText(pageTexts.join("\n\n"), limits.maxTextChars);
  const cleanLinks = dedupeLinks(links);
  if (!text) {
    // Valid PDF structure with no extractable text layer (for example a scanned image PDF).
    return { status: "unparsed", reason: "no_text_layer", text: null, links: cleanLinks, pageCount: pages.length };
  }
  return { status: "parsed", reason: null, text, links: cleanLinks, pageCount: pages.length };
}

/* ---------- TXT parser ---------- */

function parseTxt(buf, limits) {
  let decoded;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new ParseError("malformed", "TXT resume is not valid UTF-8.");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(decoded)) {
    throw new ParseError("malformed", "TXT resume contains binary control characters.");
  }
  const text = cleanText(decoded, limits.maxTextChars);
  if (!text) {
    return { status: "unparsed", reason: "no_text_layer", text: null, links: [], pageCount: null };
  }
  return { status: "parsed", reason: null, text, links: [], pageCount: null };
}

/* ---------- Entry point ---------- */

export function parseResumeBytes(bytes, fileName, overrides = {}) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

  if (buf.length === 0) {
    return { status: "failed", reason: "malformed", text: null, links: [], pageCount: null };
  }
  if (buf.length > limits.maxFileBytes) {
    return { status: "failed", reason: "too_large", text: null, links: [], pageCount: null };
  }

  const dot = String(fileName || "").lastIndexOf(".");
  const ext = dot >= 0 ? String(fileName).slice(dot).toLowerCase() : "";

  try {
    if (ext === ".pdf") return parsePdf(buf, limits);
    if (ext === ".docx") return parseDocx(buf, limits);
    if (ext === ".txt") return parseTxt(buf, limits);
    if (ext === ".doc" || ext === ".rtf") {
      return { status: "unparsed", reason: "unsupported_format", text: null, links: [], pageCount: null };
    }
    return { status: "failed", reason: "malformed", text: null, links: [], pageCount: null };
  } catch (err) {
    if (err instanceof ParseError) {
      return { status: "failed", reason: err.reason, text: null, links: [], pageCount: null };
    }
    return { status: "failed", reason: "malformed", text: null, links: [], pageCount: null };
  }
}

if (!isMainThread && parentPort && workerData) {
  const { bytes, fileName, limits, testDelayMs } = workerData;
  const finish = () => {
    const result = parseResumeBytes(bytes, fileName, limits);
    parentPort.postMessage(result);
  };
  // Test-only hook (never passed by production code) to exercise worker timeout termination deterministically.
  if (typeof testDelayMs === "number" && testDelayMs > 0) {
    setTimeout(finish, testDelayMs);
  } else {
    finish();
  }
}
