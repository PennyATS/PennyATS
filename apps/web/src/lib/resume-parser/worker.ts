import { existsSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
  DEFAULT_PARSE_LIMITS,
  type ResumeParseLimits,
  type ResumeParseResult,
} from "./types";

const MAX_CONCURRENT_WORKERS = 4;
const MAX_QUEUED_WORKERS = 16;
let activeWorkers = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<boolean> {
  if (activeWorkers < MAX_CONCURRENT_WORKERS) {
    activeWorkers++;
    return Promise.resolve(true);
  }
  if (waitQueue.length >= MAX_QUEUED_WORKERS) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeWorkers++;
      resolve(true);
    });
  });
}

function releaseSlot() {
  activeWorkers = Math.max(0, activeWorkers - 1);
  const next = waitQueue.shift();
  if (next) next();
}

/**
 * Locate the plain-ESM worker file across tsx tests, `next dev`, `next start`,
 * and Docker standalone builds (`next.config.ts` includes it via outputFileTracingIncludes).
 */
export function resolveWorkerPath(): string {
  const candidates = [
    typeof __dirname === "string" ? path.resolve(__dirname, "worker-core.mjs") : null,
    path.resolve(process.cwd(), "src/lib/resume-parser/worker-core.mjs"),
    path.resolve(process.cwd(), "apps/web/src/lib/resume-parser/worker-core.mjs"),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error("Resume parser worker script not found.");
}

export type ParseWorkerOptions = Partial<ResumeParseLimits> & {
  /** Internal test hook to exercise hard timeout termination cleanly. */
  testDelayMs?: number;
};

/**
 * Parse untrusted resume bytes inside an isolated Node worker thread.
 *
 * Isolation guarantees:
 * - `env: {}`: no access to host secrets (`DATABASE_URL`, `AUTH_SECRET`, API keys, S3 keys).
 * - `resourceLimits`: bounded V8 heap so hostile inputs cannot OOM the web server.
 * - `timeoutMs`: hard `worker.terminate()` kills infinite loops or slow streams.
 * - Never throws: every error or resource limit resolves to a safe `failed` result.
 */
export async function parseResumeInWorker(
  bytes: Uint8Array,
  fileName: string,
  options: ParseWorkerOptions = {},
): Promise<ResumeParseResult> {
  const limits: ResumeParseLimits = { ...DEFAULT_PARSE_LIMITS, ...options };

  if (bytes.byteLength === 0) {
    return { status: "failed", reason: "malformed", text: null, links: [], pageCount: null };
  }
  if (bytes.byteLength > limits.maxFileBytes) {
    return { status: "failed", reason: "too_large", text: null, links: [], pageCount: null };
  }

  let workerPath: string;
  try {
    workerPath = resolveWorkerPath();
  } catch {
    return { status: "failed", reason: "worker_error", text: null, links: [], pageCount: null };
  }

  const acquired = await acquireSlot();
  if (!acquired) {
    return { status: "failed", reason: "worker_error", text: null, links: [], pageCount: null };
  }
  try {
    return await new Promise<ResumeParseResult>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (result: ResumeParseResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };

      let worker: Worker;
      try {
        worker = new Worker(workerPath, {
          // Strip every environment variable so untrusted input cannot exfiltrate server secrets.
          env: {},
          workerData: {
            bytes: Uint8Array.from(bytes),
            fileName,
            limits,
            ...(typeof options.testDelayMs === "number" ? { testDelayMs: options.testDelayMs } : {}),
          },
          resourceLimits: {
            maxOldGenerationSizeMb: limits.workerMaxOldGenMb,
            maxYoungGenerationSizeMb: 32,
            codeRangeSizeMb: 32,
            stackSizeMb: 4,
          },
        });
      } catch {
        done({ status: "failed", reason: "worker_error", text: null, links: [], pageCount: null });
        return;
      }

      timer = setTimeout(() => {
        void worker.terminate();
        done({ status: "failed", reason: "timeout", text: null, links: [], pageCount: null });
      }, limits.timeoutMs);
      timer.unref?.();

      worker.once("message", (msg: unknown) => {
        void worker.terminate();
        if (msg && typeof msg === "object" && "status" in msg) {
          done(msg as ResumeParseResult);
        } else {
          done({ status: "failed", reason: "worker_error", text: null, links: [], pageCount: null });
        }
      });

      worker.once("error", (err: NodeJS.ErrnoException) => {
        void worker.terminate();
        const isOom = err?.code === "ERR_WORKER_OUT_OF_MEMORY";
        done({
          status: "failed",
          reason: isOom ? "decompression_limit" : "worker_error",
          text: null,
          links: [],
          pageCount: null,
        });
      });

      worker.once("exit", (code) => {
        if (!settled) {
          done({
            status: "failed",
            reason: code === 0 ? "worker_error" : "worker_error",
            text: null,
            links: [],
            pageCount: null,
          });
        }
      });
    });
  } finally {
    releaseSlot();
  }
}
