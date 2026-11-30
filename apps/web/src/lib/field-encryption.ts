import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "pae1";
const FALLBACK_KEY_ID = "auth1";
const KEY_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type SensitiveField = "eeo.gender" | "eeo.raceEthnicity";
export type FieldContext = { candidateId: string; field: SensitiveField };

function keyring(env: NodeJS.ProcessEnv = process.env) {
  const keys = new Map<string, Buffer>();
  if (env.AUTH_SECRET) {
    keys.set(FALLBACK_KEY_ID, createHash("sha256")
      .update("pennyats-field-encryption-v1\0").update(env.AUTH_SECRET).digest());
  }

  for (const entry of (env.PENNYATS_FIELD_KEYS ?? "").split(",").filter(Boolean)) {
    const separator = entry.indexOf("=");
    const id = entry.slice(0, separator);
    const encoded = entry.slice(separator + 1);
    if (separator < 1 || !KEY_ID.test(id) || id === FALLBACK_KEY_ID ||
      !BASE64URL.test(encoded) || keys.has(id)) {
      throw new Error("Invalid PENNYATS_FIELD_KEYS configuration.");
    }
    const key = Buffer.from(encoded, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== encoded) {
      throw new Error("PENNYATS_FIELD_KEYS entries must contain 32-byte base64url keys.");
    }
    keys.set(id, key);
  }

  const activeId = env.PENNYATS_FIELD_ACTIVE_KEY || FALLBACK_KEY_ID;
  if (!keys.has(activeId)) throw new Error("Active field encryption key is unavailable.");
  return { keys, activeId };
}

function aad(context: FieldContext): Buffer {
  return Buffer.from(`pennyats-field-encryption-v1\0${context.candidateId}\0${context.field}`);
}

/** Versioned AES-256-GCM envelope. The field and candidate ID are authenticated as context. */
export function sealSensitiveField(value: string, context: FieldContext): string {
  const { keys, activeId } = keyring();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(activeId)!, nonce);
  cipher.setAAD(aad(context));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [VERSION, activeId, nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

/** Plaintext reads are limited to records written before field encryption was introduced. */
export function openSensitiveField(value: string, context: FieldContext): string {
  if (!value.startsWith("pae")) return value;
  const [version, id, nonceText, tagText, dataText, extra] = value.split(".");
  if (version !== VERSION || !id || !nonceText || !tagText || !dataText || extra !== undefined ||
    ![nonceText, tagText, dataText].every((part) => BASE64URL.test(part))) {
    throw new Error("Invalid encrypted field.");
  }
  const nonce = Buffer.from(nonceText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  if (nonce.length !== 12 || tag.length !== 16) throw new Error("Invalid encrypted field.");
  const key = keyring().keys.get(id);
  if (!key) throw new Error("Field encryption key is unavailable.");
  try {
    const cipher = createDecipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(context));
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(Buffer.from(dataText, "base64url")), cipher.final()]).toString("utf8");
  } catch {
    throw new Error("Unable to decrypt sensitive field.");
  }
}

export function fieldNeedsRekey(value: string): boolean {
  return !value.startsWith(`${VERSION}.${keyring().activeId}.`);
}

export function rekeySensitiveField(value: string, context: FieldContext): string {
  return fieldNeedsRekey(value) ? sealSensitiveField(openSensitiveField(value, context), context) : value;
}
