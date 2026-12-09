/**
 * Where an applicant came from (#123). A link like /careers/senior-engineer?source=linkedin (or the
 * standard utm_source) is recorded as "Careers page (linkedin)" so the Sources report separates
 * channels. The value is public input, so it is cut down to a short, plain label.
 */
export const DEFAULT_CAREERS_SOURCE = "Careers page";

const MAX_LABEL = 40;

/** A short lowercase label from a query value, or null when it is empty or has no usable characters. */
export function cleanSourceLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.toLowerCase().replace(/[^a-z0-9._ -]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL).trim();
  return label || null;
}

/** First of `source`, `utm_source`, `ref` that has a usable value. */
export function sourceFromParams(params: Record<string, string | string[] | undefined>): string | null {
  for (const key of ["source", "utm_source", "ref"]) {
    const raw = params[key];
    const label = cleanSourceLabel(Array.isArray(raw) ? raw[0] : raw);
    if (label) return label;
  }
  return null;
}

export function careersSource(label: string | null | undefined): string {
  const clean = cleanSourceLabel(label);
  return clean ? `${DEFAULT_CAREERS_SOURCE} (${clean})` : DEFAULT_CAREERS_SOURCE;
}
