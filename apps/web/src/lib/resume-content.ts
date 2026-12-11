/** Cheap format checks before untrusted resume bytes reach private storage. */
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function prefix(bytes: Uint8Array, value: string): boolean {
  const expected = encoder.encode(value);
  return expected.every((byte, index) => bytes[index] === byte);
}

function docxContainer(bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes);
  if (data.length < 22 || data.readUInt32LE(0) !== 0x04034b50) return false;
  // Find the ZIP end-of-central-directory record, including up to 65,535 comment bytes.
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50 && i + 22 + data.readUInt16LE(i + 20) === data.length) {
      end = i;
      break;
    }
  }
  if (end < 0 || data.readUInt16LE(end + 4) !== 0 || data.readUInt16LE(end + 6) !== 0) return false;
  const count = data.readUInt16LE(end + 10);
  const size = data.readUInt32LE(end + 12);
  const offset = data.readUInt32LE(end + 16);
  if (!count || count > 1000 || count !== data.readUInt16LE(end + 8) || offset + size > end) return false;
  const names = new Set<string>();
  let cursor = offset;
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > offset + size || data.readUInt32LE(cursor) !== 0x02014b50) return false;
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const nameLength = data.readUInt16LE(cursor + 28);
    const next = cursor + 46 + nameLength + data.readUInt16LE(cursor + 30) + data.readUInt16LE(cursor + 32);
    const localOffset = data.readUInt32LE(cursor + 42);
    if ((flags & 1) || ![0, 8].includes(method) || next > offset + size ||
      localOffset + 4 > offset || data.readUInt32LE(localOffset) !== 0x04034b50) return false;
    const name = data.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) return false;
    names.add(name.toLowerCase());
    expanded += data.readUInt32LE(cursor + 24);
    if (expanded > 50 * 1024 * 1024) return false;
    cursor = next;
  }
  return cursor === offset + size && names.has("[content_types].xml") &&
    names.has("word/document.xml") && !names.has("word/vbaproject.bin");
}

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function hasOleSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && OLE_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** True when a `.docx` upload is password-protected (either OLE EncryptedPackage or encrypted ZIP entry). */
export function isEncryptedDocx(bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes);
  if (hasOleSignature(bytes)) {
    const utf16 = data.toString("utf16le");
    return utf16.includes("EncryptedPackage") || utf16.includes("EncryptionInfo");
  }
  if (data.length < 22 || data.readUInt32LE(0) !== 0x04034b50) return false;
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50 && i + 22 + data.readUInt16LE(i + 20) === data.length) {
      end = i;
      break;
    }
  }
  if (end < 0) return false;
  const count = data.readUInt16LE(end + 10);
  const size = data.readUInt32LE(end + 12);
  const offset = data.readUInt32LE(end + 16);
  if (!count || count > 1000 || offset + size > end) return false;
  let cursor = offset;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > offset + size || data.readUInt32LE(cursor) !== 0x02014b50) return false;
    if (data.readUInt16LE(cursor + 8) & 1) return true;
    cursor += 46 + data.readUInt16LE(cursor + 28) + data.readUInt16LE(cursor + 30) + data.readUInt16LE(cursor + 32);
  }
  return false;
}

/** Extension and size are checked separately before reading the upload. */
export function checkResumeContent(name: string, bytes: Uint8Array): string | null {
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (extension === ".docx" && isEncryptedDocx(bytes)) {
    return "This Word file is password-protected. Remove the password or upload an unprotected copy.";
  }
  let valid = false;
  if (extension === ".pdf") {
    valid = prefix(bytes, "%PDF-") &&
      Buffer.from(bytes.subarray(Math.max(0, bytes.length - 1024))).includes("%%EOF");
  } else if (extension === ".doc") {
    valid = hasOleSignature(bytes);
  } else if (extension === ".docx") {
    valid = docxContainer(bytes);
  } else if (extension === ".rtf") {
    valid = prefix(bytes, "{\\rtf") && !bytes.includes(0);
  } else if (extension === ".txt") {
    try {
      const text = decoder.decode(bytes);
      valid = !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text);
    } catch { valid = false; }
  }
  return valid ? null : "Resume content does not match its file type or is malformed.";
}

/** Never put path segments, controls, or bidi overrides into a download filename. */
export function safeResumeDownloadName(name: string | null, extension: string): string {
  const fallback = `resume.${extension}`;
  const leaf = (name ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  const clean = leaf.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/["\\]/g, "").replace(/^\.+/, "").trim().slice(0, 200);
  return clean || fallback;
}
