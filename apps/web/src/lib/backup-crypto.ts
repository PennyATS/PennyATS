import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";

/**
 * Streaming authenticated encryption for backup archives (AES-256-GCM).
 * The file is split into 1 MiB chunks. Each chunk has its own nonce (random file prefix + counter)
 * and authenticates whether it is the final chunk, so reordering, truncation, and edits are detected.
 */
const MAGIC = Buffer.from("PNYBK1\n");
const CHUNK = 1024 * 1024;
const TAG = 16;
const PREFIX = 8;

export function parseBackupKey(value: string | undefined): Buffer {
  const text = (value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{43}=?$/.test(text)) {
    throw new Error("PENNYATS_BACKUP_KEY must be 32 random bytes encoded as base64url.");
  }
  const key = Buffer.from(text, "base64url");
  if (key.length !== 32) throw new Error("PENNYATS_BACKUP_KEY must be 32 random bytes encoded as base64url.");
  return key;
}

function nonce(prefix: Buffer, counter: number): Buffer {
  const out = Buffer.alloc(12);
  prefix.copy(out, 0);
  out.writeUInt32BE(counter, PREFIX);
  return out;
}

function aad(final: boolean): Buffer {
  return Buffer.concat([MAGIC, Buffer.from([final ? 1 : 0])]);
}

function sealChunk(key: Buffer, prefix: Buffer, counter: number, plain: Buffer, final: boolean): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, nonce(prefix, counter));
  cipher.setAAD(aad(final));
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function openChunk(key: Buffer, prefix: Buffer, counter: number, frame: Buffer, final: boolean): Buffer {
  if (frame.length < TAG) throw new Error("Backup archive is corrupt or truncated.");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce(prefix, counter));
  decipher.setAAD(aad(final));
  decipher.setAuthTag(frame.subarray(frame.length - TAG));
  try {
    return Buffer.concat([decipher.update(frame.subarray(0, frame.length - TAG)), decipher.final()]);
  } catch {
    throw new Error("Backup archive failed authentication: wrong key, or the file is corrupt.");
  }
}

/** Yields exactly-sized buffers of `size` bytes; the last may be shorter. Never yields an empty buffer unless the input is empty. */
async function* blocks(source: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
  let pending: Buffer = Buffer.alloc(0);
  for await (const piece of source) {
    pending = pending.length ? Buffer.concat([pending, piece]) : piece;
    while (pending.length >= size) {
      yield pending.subarray(0, size);
      pending = pending.subarray(size);
    }
  }
  if (pending.length) yield pending;
}

async function write(file: FileHandle, data: Buffer): Promise<void> {
  await file.write(data);
}

export async function encryptBackupFile(input: string, output: string, key: Buffer): Promise<void> {
  const prefix = randomBytes(PREFIX);
  const out = await open(output, "wx", 0o600);
  try {
    await write(out, Buffer.concat([MAGIC, prefix]));
    let counter = 0;
    let held: Buffer | null = null;
    for await (const block of blocks(createReadStream(input), CHUNK)) {
      if (held) await write(out, sealChunk(key, prefix, counter++, held, false));
      held = block;
    }
    await write(out, sealChunk(key, prefix, counter, held ?? Buffer.alloc(0), true));
    await out.sync();
  } finally {
    await out.close();
  }
}

export async function decryptBackupFile(input: string, output: string, key: Buffer): Promise<void> {
  const out = await open(output, "wx", 0o600);
  try {
    const frameSize = CHUNK + TAG;
    const header = MAGIC.length + PREFIX;
    let prefix: Buffer | null = null;
    let counter = 0;
    let held: Buffer | null = null;
    let first = true;
    let raw: AsyncIterable<Buffer> = createReadStream(input);
    // Split the header off the first bytes, then frame the remainder.
    async function* body(): AsyncGenerator<Buffer> {
      let buffered = Buffer.alloc(0);
      for await (const piece of raw) {
        if (first) {
          buffered = Buffer.concat([buffered, piece]);
          if (buffered.length < header) continue;
          if (!buffered.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a PennyATS backup archive.");
          prefix = buffered.subarray(MAGIC.length, header);
          first = false;
          const rest = buffered.subarray(header);
          buffered = Buffer.alloc(0);
          if (rest.length) yield rest;
        } else {
          yield piece;
        }
      }
      if (first) throw new Error("Not a PennyATS backup archive.");
    }
    for await (const frame of blocks(body(), frameSize)) {
      if (held) await write(out, openChunk(key, prefix!, counter++, held, false));
      held = frame;
    }
    if (!held) throw new Error("Backup archive is corrupt or truncated.");
    await write(out, openChunk(key, prefix!, counter, held, true));
    await out.sync();
  } finally {
    await out.close();
  }
}
