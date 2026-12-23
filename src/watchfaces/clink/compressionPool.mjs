/* P0 FX-2727：主线程收缩任务队列 + 有界并发 + 超时 + 错误码。 */
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const WORKER_URL = new URL("./compressionWorker.mjs", import.meta.url);
const DEFAULTS = { maxConcurrency: 2, maxQueue: 32, timeoutMs: 30000 };
const state = { active: 0, queue: [], running: new Set(), maxConcurrency: DEFAULTS.maxConcurrency };

function drain() {
  while (state.active < state.maxConcurrency && state.queue.length) {
    state.queue.sort((a, b) => (b.priority || 0) - (a.priority || 0));
    const job = state.queue.shift();
    state.active += 1;
    runJob(job).finally(() => {
      state.active -= 1;
      drain();
    });
  }
}

function runJob(job) {
  return new Promise((resolveJob) => {
    let settled = false;
    let worker;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (worker) state.running.delete(worker);
      if (worker) {
        try { worker.terminate().catch(() => {}); } catch { /* ignore */ }
      }
      job.resolve(result);
      resolveJob(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, code: "COMPRESSION_TIMEOUT", reason: `worker-timeout:${job.timeoutMs}ms`, bytes: job.bytes, fitted: false, recoverable: true });
    }, job.timeoutMs);
    try {
      worker = new Worker(WORKER_URL, {
        workerData: { bytes: job.bytes, options: job.options },
        resourceLimits: { maxOldGenerationSizeMb: 512 },
      });
      state.running.add(worker);
      worker.once("message", (msg) => {
        const rawBytes = msg?.bytes ? Buffer.from(msg.bytes) : job.bytes;
        finish({ ...msg, bytes: rawBytes });
      });
      worker.once("error", (err) => {
        finish({ ok: false, code: "COMPRESSION_FAILED", reason: `worker-error: ${err?.message || err}`, bytes: job.bytes, fitted: false, recoverable: true });
      });
      worker.once("exit", (code) => {
        if (!settled && code !== 0) {
          finish({ ok: false, code: "COMPRESSION_FAILED", reason: `worker-exit:${code}`, bytes: job.bytes, fitted: false, recoverable: true });
        }
      });
    } catch (err) {
      finish({ ok: false, code: "COMPRESSION_WORKER_UNAVAILABLE", reason: `worker-spawn: ${err?.message || err}`, bytes: job.bytes, fitted: false, recoverable: true });
    }
  });
}

/**
 * @param {Buffer|Uint8Array} zipBytes
 * @param {object} [options]
 * @param {{timeoutMs?:number, maxConcurrency?:number, maxQueue?:number}} [limits]
 */
export function fitArchiveForUploadInPool(zipBytes, options = {}, limits = {}) {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes || []);
  const timeoutMs = Math.max(1000, Math.min(120000, Math.trunc(Number(limits.timeoutMs) || DEFAULTS.timeoutMs)));
  const maxQueue = Math.max(0, Math.trunc(Number(limits.maxQueue ?? DEFAULTS.maxQueue)));
  const maxConcurrency = Math.max(1, Math.min(4, Math.trunc(Number(limits.maxConcurrency) || DEFAULTS.maxConcurrency)));
  state.maxConcurrency = maxConcurrency;
  if (state.active >= maxConcurrency && state.queue.length >= maxQueue) {
    return Promise.resolve({
      ok: false, code: "COMPRESSION_QUEUE_FULL", reason: "queue-full",
      bytes: buf, fitted: false, recoverable: true,
    });
  }
  return new Promise((resolve) => {
    state.queue.push({ bytes: Buffer.from(buf), options: { ...options }, timeoutMs, resolve, priority: Math.trunc(Number(limits.priority ?? options?.priority)) || 0 });
    drain();
  });
}

export function compressionPoolStats() {
  return { active: state.active, queued: state.queue.length };
}