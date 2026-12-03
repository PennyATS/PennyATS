import { shortHash } from "./normalize";

/*
 * Local resume text analysis (#217). Pure TypeScript with no dependencies, so it runs the same
 * everywhere and needs no Postgres extension. Decision recorded in docs/integrity/checks.md:
 *
 * - Same text with different formatting: a hash of normalized text (case, accents, punctuation,
 *   and whitespace removed).
 * - Similar text: 5-word shingles, a 64-value MinHash signature, and 16 bands of 4 values for
 *   retrieval (LSH). Bands are stored as short hashes and looked up by index; the signature is
 *   recomputed from the other record's text to estimate similarity. pg_trgm was considered and
 *   not used: it is not available on every managed host, and word shingles suit long documents
 *   better than character trigrams.
 * - Repeated passages: each line or bullet of at least `minWords` words, normalized and hashed.
 *
 * Every function is bounded: input is capped before any work, so a huge or hostile document
 * costs at most a few milliseconds.
 */

/** Characters of resume text considered. Longer text is cut, never rejected. */
export const MAX_TEXT_CHARS = 200_000;
export const SHINGLE_WORDS = 5;
export const SIGNATURE_SIZE = 64;
export const BAND_ROWS = 4;
export const BANDS = SIGNATURE_SIZE / BAND_ROWS;
/** Resumes shorter than this are not compared as a whole: short texts look alike by chance. */
export const MIN_TEXT_WORDS = 60;
/** A line shorter than this is too generic to count as a repeated passage. */
export const PASSAGE_MIN_WORDS = 25;
/** Distinct shingles used for a signature. Enough for any real resume. */
const MAX_SHINGLES = 20_000;
const MAX_PASSAGES = 200;

/** Lowercase letters and digits only, words separated by one space. Accents and zero-width characters go. */
export function normalizeText(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .slice(0, MAX_TEXT_CHARS)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function wordsOf(normalized: string): string[] {
  return normalized ? normalized.split(" ") : [];
}

/** Hash of the whole normalized text, or null when it is shorter than `minWords`. */
export function textHash(input: string | null | undefined, minWords: number): string | null {
  const norm = normalizeText(input);
  if (wordsOf(norm).length < minWords) return null;
  return shortHash(`text|${norm}`);
}

/** Hashes of each line or bullet with at least `minWords` words, deduplicated. */
export function passageHashes(input: string | null | undefined, minWords: number): string[] {
  if (!input) return [];
  const out = new Set<string>();
  for (const line of input.slice(0, MAX_TEXT_CHARS).split(/\r?\n|[•·▪●◦]|\s[-*]\s/)) {
    const norm = normalizeText(line);
    if (wordsOf(norm).length >= minWords) out.add(shortHash(`passage|${norm}`));
    if (out.size >= MAX_PASSAGES) break;
  }
  return [...out].sort();
}

/** 32-bit FNV-1a. Deterministic across runs and machines. */
function fnv1a(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Fixed odd multipliers and offsets for the permutations, derived once from a seed. */
const PERMUTATIONS = Array.from({ length: SIGNATURE_SIZE }, (_, i) => ({
  a: (fnv1a(`pennyats-minhash-a-${i}`) | 1) >>> 0,
  b: fnv1a(`pennyats-minhash-b-${i}`),
}));

/** MinHash signature of the text's word shingles, or null when it has fewer than `minWords` words. */
export function minhashSignature(input: string | null | undefined, minWords: number): number[] | null {
  const words = wordsOf(normalizeText(input));
  if (words.length < Math.max(minWords, SHINGLE_WORDS)) return null;
  const shingles = new Set<number>();
  for (let i = 0; i + SHINGLE_WORDS <= words.length && shingles.size < MAX_SHINGLES; i++) {
    shingles.add(fnv1a(words.slice(i, i + SHINGLE_WORDS).join(" ")));
  }
  const sig = new Array<number>(SIGNATURE_SIZE).fill(0xffffffff);
  for (const s of shingles) {
    for (let p = 0; p < SIGNATURE_SIZE; p++) {
      const v = (Math.imul(PERMUTATIONS[p].a, s) + PERMUTATIONS[p].b) >>> 0;
      if (v < sig[p]) sig[p] = v;
    }
  }
  return sig;
}

/** Band keys for retrieval: two texts that share any band are compared. */
export function signatureBands(sig: readonly number[]): string[] {
  const out: string[] = [];
  for (let b = 0; b < BANDS; b++) {
    out.push(shortHash(`band|${b}|${sig.slice(b * BAND_ROWS, (b + 1) * BAND_ROWS).join(",")}`));
  }
  return out;
}

/** Estimated share of word shingles two texts have in common, from 0 to 1. */
export function estimateSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let same = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++;
  return same / a.length;
}

/** Everything the host stores for one resume, so other records can find it. */
export function textFingerprints(input: string | null | undefined) {
  const sig = minhashSignature(input, MIN_TEXT_WORDS);
  return {
    text: textHash(input, MIN_TEXT_WORDS),
    bands: sig ? signatureBands(sig) : [],
    passages: passageHashes(input, PASSAGE_MIN_WORDS),
  };
}
