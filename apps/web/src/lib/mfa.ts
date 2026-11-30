import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import QRCode from "qrcode";

const ENVELOPE_VERSION = "pam1";
const FALLBACK_KEY_ID = "auth1";
const KEY_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const TOTP_ISSUER = "PennyATS";
const TOTP_ALGORITHM = "SHA1";
const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
const TOTP_WINDOW = 1;

const RECOVERY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const RECOVERY_RAW_LENGTH = 10;
export const RECOVERY_CODE_COUNT = 10;

export const REAUTH_MAX_AGE_MS = 10 * 60 * 1000;
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_MFA_CHALLENGE_ATTEMPTS = 5;

function keyring(env: NodeJS.ProcessEnv = process.env) {
  const keys = new Map<string, Buffer>();
  if (env.AUTH_SECRET) {
    if (env.AUTH_SECRET.length < 16) {
      throw new Error("AUTH_SECRET must be at least 16 characters for MFA secret encryption.");
    }
    keys.set(
      FALLBACK_KEY_ID,
      createHash("sha256")
        .update("pennyats-mfa-totp-v1\0")
        .update(env.AUTH_SECRET)
        .digest(),
    );
  }

  for (const entry of (env.PENNYATS_MFA_KEYS ?? "").split(",").filter(Boolean)) {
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
      throw new Error("Invalid PENNYATS_MFA_KEYS configuration.");
    }
    const key = Buffer.from(encoded, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== encoded) {
      throw new Error("PENNYATS_MFA_KEYS entries must contain 32-byte base64url keys.");
    }
    keys.set(id, key);
  }

  const activeId = env.PENNYATS_MFA_ACTIVE_KEY || FALLBACK_KEY_ID;
  if (!keys.has(activeId)) {
    throw new Error("Active MFA encryption key is unavailable.");
  }
  return { keys, activeId };
}

function aad(userId: string): Buffer {
  return Buffer.from(`pennyats-mfa-totp-v1\0${userId}`, "utf8");
}

/** Versioned AES-256-GCM envelope bound to the user ID so secrets cannot be transplanted across accounts. */
export function sealMfaSecret(base32Secret: string, userId: string, env: NodeJS.ProcessEnv = process.env): string {
  const { keys, activeId } = keyring(env);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(activeId)!, nonce);
  cipher.setAAD(aad(userId));
  const data = Buffer.concat([cipher.update(base32Secret, "utf8"), cipher.final()]);
  return [
    ENVELOPE_VERSION,
    activeId,
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    data.toString("base64url"),
  ].join(".");
}

export function openMfaSecret(sealed: string, userId: string, env: NodeJS.ProcessEnv = process.env): string {
  const [version, id, nonceText, tagText, dataText, extra] = sealed.split(".");
  if (
    version !== ENVELOPE_VERSION ||
    !id ||
    !nonceText ||
    !tagText ||
    !dataText ||
    extra !== undefined ||
    ![nonceText, tagText, dataText].every((part) => BASE64URL.test(part))
  ) {
    throw new Error("Invalid encrypted MFA secret.");
  }
  const nonce = Buffer.from(nonceText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  if (nonce.length !== 12 || tag.length !== 16) {
    throw new Error("Invalid encrypted MFA secret.");
  }
  const key = keyring(env).keys.get(id);
  if (!key) {
    throw new Error("MFA encryption key is unavailable.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(aad(userId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(dataText, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Unable to decrypt MFA secret.");
  }
}

export function mfaSecretNeedsRekey(sealed: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !sealed.startsWith(`${ENVELOPE_VERSION}.${keyring(env).activeId}.`);
}

export function rekeyMfaSecret(sealed: string, userId: string, env: NodeJS.ProcessEnv = process.env): string {
  return mfaSecretNeedsRekey(sealed, env)
    ? sealMfaSecret(openMfaSecret(sealed, userId, env), userId, env)
    : sealed;
}

function buildTotp(base32Secret: string, label = "account"): TOTP {
  return new TOTP({
    issuer: TOTP_ISSUER,
    label,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: Secret.fromBase32(base32Secret),
  });
}

export function generateTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

export function formatTotpSecret(base32Secret: string): string {
  return base32Secret.replace(/(.{4})/g, "$1 ").trim();
}

export function totpProvisioningUri(email: string, base32Secret: string): string {
  return buildTotp(base32Secret, email).toString();
}

/** Server-rendered SVG encoded as a data URL so no client script or dangerouslySetInnerHTML is needed. */
export async function totpQrDataUrl(uri: string): Promise<string> {
  const svg = await QRCode.toString(uri, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 1,
    width: 180,
  });
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

export function generateTotpCode(base32Secret: string, timestamp = Date.now()): string {
  return buildTotp(base32Secret).generate({ timestamp });
}

export function cleanTotpInput(rawCode: string): string | null {
  const cleaned = rawCode.trim().replace(/[\s-]+/g, "");
  return /^\d{6}$/.test(cleaned) ? cleaned : null;
}

export type TotpCheckResult =
  | { ok: true; matchedStep: number }
  | { ok: false; reason: "invalid" | "replayed" };

/**
 * Validates a 6-digit TOTP code within ±1 30s step and rejects any step at or before
 * `lastUsedStep`, preventing replay across both the current window and the trailing window.
 */
export function verifyTotpCode(
  base32Secret: string,
  rawCode: string,
  lastUsedStep: number | null,
  timestamp = Date.now(),
): TotpCheckResult {
  const token = cleanTotpInput(rawCode);
  if (!token) return { ok: false, reason: "invalid" };
  const delta = buildTotp(base32Secret).validate({ token, window: TOTP_WINDOW, timestamp });
  if (delta === null) return { ok: false, reason: "invalid" };
  const matchedStep = Math.floor(timestamp / 1000 / TOTP_PERIOD_SECONDS) + delta;
  if (lastUsedStep !== null && matchedStep <= lastUsedStep) {
    return { ok: false, reason: "replayed" };
  }
  return { ok: true, matchedStep };
}

export function normalizeRecoveryCode(rawCode: string): string | null {
  const cleaned = rawCode.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length !== RECOVERY_RAW_LENGTH) return null;
  for (const ch of cleaned) {
    if (!RECOVERY_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

export function hashRecoveryCode(userId: string, normalizedCode: string): string {
  return createHash("sha256")
    .update("pennyats-mfa-recovery-v1\0")
    .update(userId)
    .update("\0")
    .update(normalizedCode)
    .digest("hex");
}

function randomRecoveryCode(): { formatted: string; normalized: string } {
  // RECOVERY_ALPHABET has 32 symbols (2^5), so masking with 31 has zero modulo bias.
  const bytes = randomBytes(RECOVERY_RAW_LENGTH);
  let normalized = "";
  for (const byte of bytes) {
    normalized += RECOVERY_ALPHABET[byte & 31];
  }
  const formatted = `${normalized.slice(0, 5)}-${normalized.slice(5)}`;
  return { formatted, normalized };
}

export function generateRecoveryCodes(
  userId: string,
  count = RECOVERY_CODE_COUNT,
): { codes: string[]; hashes: string[] } {
  const seen = new Set<string>();
  const codes: string[] = [];
  const hashes: string[] = [];
  while (codes.length < count) {
    const { formatted, normalized } = randomRecoveryCode();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    codes.push(formatted);
    hashes.push(hashRecoveryCode(userId, normalized));
  }
  return { codes, hashes };
}

export function isRecentlyReauthenticated(reauthenticatedAt: Date, now = Date.now()): boolean {
  return now - reauthenticatedAt.getTime() <= REAUTH_MAX_AGE_MS;
}
