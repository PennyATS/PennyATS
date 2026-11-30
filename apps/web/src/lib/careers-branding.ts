import { eq } from "drizzle-orm";
import { settings } from "@pennyats/db";
import { getCompanyName } from "./candidate-email";
import { db } from "./db";
import { saveAuditedSetting } from "./privacy";
import { storage } from "./storage";

const KEY = "careers_branding";
export const DEFAULT_CAREERS_ACCENT = "#176b4d";

export type CareersBranding = {
  accent: string;
  logoKey: string | null;
};

export type CareersBrandingView = CareersBranding & {
  companyName: string;
  logoUrl: string | null;
};

const EMPTY: CareersBranding = { accent: DEFAULT_CAREERS_ACCENT, logoKey: null };

/** Parse a #RRGGBB color; anything else is rejected. */
export function parseAccent(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : null;
}

function channel(hex: string, i: number): number {
  const n = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance (WCAG 2.x). */
export function relativeLuminance(hex: string): number {
  return 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
}

/** Contrast ratio between two #RRGGBB colors. */
export function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export type ContrastCheck = {
  ok: boolean;
  /** Accent as text on white (links, headings). */
  onWhite: number;
  /** White text on accent (primary buttons). */
  whiteOnAccent: number;
  message: string;
};

/** Careers pages use white surfaces and white-on-accent buttons; both need AA (4.5:1). */
export function checkAccentContrast(accent: string): ContrastCheck {
  const onWhite = contrastRatio(accent, "#ffffff");
  const whiteOnAccent = contrastRatio("#ffffff", accent);
  const ok = onWhite >= 4.5 && whiteOnAccent >= 4.5;
  const message = ok
    ? `Looks good. Link text on white is ${onWhite.toFixed(1)}:1 and white text on the accent is ${whiteOnAccent.toFixed(1)}:1 (need 4.5:1).`
    : `This color does not meet accessible contrast. Link text on white is ${onWhite.toFixed(1)}:1 and white text on the accent is ${whiteOnAccent.toFixed(1)}:1; both need at least 4.5:1. Try a darker green or blue.`;
  return { ok, onWhite, whiteOnAccent, message };
}

export function readBranding(value: unknown): CareersBranding {
  if (!value || typeof value !== "object") return { ...EMPTY };
  const v = value as { accent?: unknown; logoKey?: unknown };
  const accent = parseAccent(v.accent) ?? DEFAULT_CAREERS_ACCENT;
  const logoKey = typeof v.logoKey === "string" && v.logoKey.length > 0 ? v.logoKey : null;
  return { accent, logoKey };
}

export async function getCareersBranding(): Promise<CareersBranding> {
  const [row] = await db().select().from(settings).where(eq(settings.key, KEY));
  return readBranding(row?.value);
}

export async function saveCareersBranding(
  next: CareersBranding,
  actorId: string | null = null,
): Promise<void> {
  const value = { accent: next.accent, logoKey: next.logoKey };
  await saveAuditedSetting(KEY, value, actorId);
}

export async function loadCareersBrandingView(): Promise<CareersBrandingView> {
  const [branding, companyName] = await Promise.all([getCareersBranding(), getCompanyName()]);
  return {
    ...branding,
    companyName,
    logoUrl: branding.logoKey ? "/api/careers/branding/logo" : null,
  };
}

export async function replaceCareersLogo(
  bytes: Uint8Array,
  extension: string,
  actorId: string | null = null,
): Promise<string> {
  const current = await getCareersBranding();
  const key = await storage.put(bytes, extension);
  await saveCareersBranding({ ...current, logoKey: key }, actorId);
  if (current.logoKey) await storage.delete(current.logoKey);
  return key;
}

export async function clearCareersLogo(actorId: string | null = null): Promise<void> {
  const current = await getCareersBranding();
  await saveCareersBranding({ ...current, logoKey: null }, actorId);
  if (current.logoKey) await storage.delete(current.logoKey);
}

export const LOGO_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const LOGO_MAX_BYTES = 512 * 1024;
