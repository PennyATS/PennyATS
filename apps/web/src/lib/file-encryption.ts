import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * At-rest encryption for uploaded files (resumes and branding assets). New writes
 * use a binary envelope; pre-encryption plaintext objects remain readable.
 */
const MAGIC = Buffer.from("paef1", "utf8");
const FALLBACK_KEY_ID = "auth1";
const KEY_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function keyring(env: NodeJS.ProcessEnv = process.env) {
  const keys = new Map<string, Buffer>();
  if (env.AUTH_SECRET) {
    if (env.AUTH_SECRET.length < 16) {
      throw new Error("AUTH_SECRET must be at least 16 characters for file encryption.");
    }
    keys.set(
      FALLBACK_KEY_ID,
      createHash("sha256")
        .update("pennyats-file-encryption-v1\0")
        .update(env.AUTH_SECRET)
        .digest(),
    );
  }

  for (const entry of (env.PENNYATS_FILE_KEYS ?? "").split(",").filter(Boolean)) {
    const separator = entry.indexOf("=");
    const id = entry.slice(0, separator);
    const encoded = entry.slice(separator + 1);
    if (
      separator < 1 ||
      !KEY_ID.test(id) ||
      id === FALLBACK_KEY_ID ||
      !BASE64URL.test(encoded) ||
      keys.has(id)
    ) {
      throw new Error("Invalid PENNYATS_FILE_KEYS configuration.");
    }
    const key = Buffer.from(encoded, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== encoded) {
      throw new Error("PENNYATS_FILE_KEYS entries must contain 32-byte base64url keys.");
    }
    keys.set(id, key);
  }

  const activeId = env.PENNYATS_FILE_ACTIVE_KEY || FALLBACK_KEY_ID;
  if (!keys.has(activeId)) throw new Error("Active file encryption key is unavailable.");
  return { keys, activeId };
}

function aad(objectKey: string): Buffer {
  return Buffer.from(`pennyats-file-encryption-v1\0${objectKey}`, "utf8");
}

export function isEncryptedFile(bytes: Uint8Array): boolean {
  return bytes.length >= MAGIC.length && Buffer.from(bytes.subarray(0, MAGIC.length)).equals(MAGIC);
}

export function sealFileBytes(
  plaintext: Uint8Array,
  objectKey: string,
  env: NodeJS.ProcessEnv = process.env,
): Buffer {
  const { keys, activeId } = keyring(env);
  const keyId = Buffer.from(activeId, "utf8");
  if (keyId.length > 255) throw new Error("File encryption key id is too long.");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(activeId)!, nonce);
  cipher.setAAD(aad(objectKey));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, Buffer.from([keyId.length]), keyId, nonce, tag, body]);
}

export function openFileBytes(
  stored: Uint8Array,
  objectKey: string,
  env: NodeJS.ProcessEnv = process.env,
): Buffer {
  if (!isEncryptedFile(stored)) return Buffer.from(stored);

  const keyIdLength = stored[MAGIC.length];
  if (keyIdLength === undefined || keyIdLength < 1) throw new Error("Invalid encrypted file.");
  const keyIdStart = MAGIC.length + 1;
  const keyIdEnd = keyIdStart + keyIdLength;
  const nonceStart = keyIdEnd;
  const tagStart = nonceStart + 12;
  const bodyStart = tagStart + 16;
  if (stored.length < bodyStart) throw new Error("Invalid encrypted file.");

  const keyId = Buffer.from(stored.subarray(keyIdStart, keyIdEnd)).toString("utf8");
  if (!KEY_ID.test(keyId)) throw new Error("Invalid encrypted file.");
  const key = keyring(env).keys.get(keyId);
  if (!key) throw new Error("File encryption key is unavailable.");

  try {
    const cipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(stored.subarray(nonceStart, tagStart)),
    );
    cipher.setAAD(aad(objectKey));
    cipher.setAuthTag(Buffer.from(stored.subarray(tagStart, bodyStart)));
    return Buffer.concat([
      cipher.update(Buffer.from(stored.subarray(bodyStart))),
      cipher.final(),
    ]);
  } catch {
    throw new Error("Unable to decrypt encrypted file.");
  }
}

export function fileNeedsRekey(stored: Uint8Array, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isEncryptedFile(stored)) return true;
  const keyIdLength = stored[MAGIC.length];
  if (keyIdLength === undefined) return true;
  const keyId = Buffer.from(stored.subarray(MAGIC.length + 1, MAGIC.length + 1 + keyIdLength)).toString("utf8");
  return keyId !== keyring(env).activeId;
}

export function rekeyFileBytes(
  stored: Uint8Array,
  objectKey: string,
  env: NodeJS.ProcessEnv = process.env,
): Buffer {
  return fileNeedsRekey(stored, env)
    ? sealFileBytes(openFileBytes(stored, objectKey, env), objectKey, env)
    : Buffer.from(stored);
}
