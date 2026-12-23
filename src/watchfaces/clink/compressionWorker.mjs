/* P0 FX-2727：服务端压缩 worker_threads 入口（不阻塞 HTTP 主线程）。 */
import { parentPort, workerData } from "node:worker_threads";
import { fitArchiveForUpload } from "../ArchiveFitPrecheck.mjs";

(async () => {
  try {
    const bytes = Buffer.from(workerData?.bytes || []);
    const out = await fitArchiveForUpload(bytes, workerData?.options || {});
    const resultBytes = out?.bytes ? Buffer.from(out.bytes) : Buffer.alloc(0);
    const { bytes: _omit, ...meta } = out || {};
    const payload = { ...meta, bytes: resultBytes, hadBytes: Boolean(out?.bytes) };
    if (parentPort) parentPort.postMessage(payload);
  } catch (error) {
    if (parentPort) parentPort.postMessage({ ok: false, code: "COMPRESSION_FAILED", reason: `worker-failed: ${error?.message || error}` });
  }
})();