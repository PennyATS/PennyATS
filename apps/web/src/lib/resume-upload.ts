import { createHash } from "node:crypto";
import { extensionOf, storage } from "./storage";
import { checkResume } from "./validation";
import { checkResumeContent } from "./resume-content";
import { scanUpload, type ResumeScanStatus } from "./malware-scan";

export type StoredResume = {
  key: string;
  name: string;
  scanStatus: ResumeScanStatus;
  scannedAt: Date;
  /** SHA-256 (hex) of the uploaded bytes, for integrity checks (#215). The file itself is not copied. */
  sha256: string;
  sizeBytes: number;
};

/**
 * Validate, scan, and store a resume. Callers persist scanStatus with the candidate row
 * so download and processing can refuse quarantined or failed files.
 */
export async function storeResumeUpload(
  fileName: string,
  size: number,
  bytes: Uint8Array,
): Promise<{ ok: true; resume: StoredResume } | { ok: false; error: string }> {
  const problem = checkResume(fileName, size);
  if (problem) return { ok: false, error: problem };
  const contentProblem = checkResumeContent(fileName, bytes);
  if (contentProblem) return { ok: false, error: contentProblem };

  const verdict = await scanUpload(bytes, fileName);
  const key = await storage.put(bytes, extensionOf(fileName));
  return {
    ok: true,
    resume: {
      key,
      name: fileName.slice(0, 200),
      scanStatus: verdict.status,
      scannedAt: new Date(),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.byteLength,
    },
  };
}
