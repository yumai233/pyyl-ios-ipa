/* ============================================================
   zipLosslessOptimize — 客户端（RN / 浏览器）上传前无损优化入口
   ------------------------------------------------------------
   只处理本项目设计源包使用的 STORE ZIP（buildZipStored）。
   读不了（DEFLATE/加密/损坏）或压缩适配器不可用时：原样返回、
   不阻断主流程；无损后仍超过硬上限则返回可恢复错误，由调用方
   保留草稿并提示用户减素材，绝不偷偷降质上传。
   ============================================================ */
import {
  normalizeCompressionPolicy,
  COMPRESSION_CODES,
} from './compressionPolicy.mjs';
import { readStoreZip, writeStoreZip } from './zipStoreCore.mjs';
import { fitArchiveEntriesLossless } from './archiveLosslessCore.mjs';

export async function optimizeZipLossless(zipInput, adapter, options = {}) {
  const bytes = zipInput instanceof Uint8Array ? zipInput : new Uint8Array(zipInput || []);
  const policy = normalizeCompressionPolicy({ optimizeUnderLimit: true, ...options, losslessOnly: true });
  const base = {
    bytes,
    changed: false,
    ok: bytes.length <= policy.maxBytes,
    before: bytes.length,
    after: bytes.length,
    policy: 'losslessOnly',
  };
  if (!bytes.length) return { ...base, reason: 'empty' };
  if (!adapter) return { ...base, reason: 'adapter-unavailable' };
  const entries = readStoreZip(bytes);
  if (!entries) return { ...base, reason: 'unsupported-zip' };
  let result;
  try {
    result = await fitArchiveEntriesLossless(entries, {...policy, signal: options.signal, onProgress: options.onProgress}, adapter);
  } catch (error) {
    return { ...base, reason: `optimize-failed: ${error?.message || error}` };
  }
  if (result.aborted) return { ...base, ok: false, code: 'ABORTED', reason: 'aborted' };
  if (result.unavailable) return { ...base, reason: result.reason || 'adapter-unavailable' };
  const optimized = writeStoreZip(result.entries);
  if (optimized.length < bytes.length && optimized.length <= policy.maxBytes) {
    return {
      ...base,
      bytes: optimized,
      changed: true,
      ok: true,
      after: optimized.length,
      reason: 'optimized',
      stats: result.stats,
    };
  }
  if (bytes.length > policy.maxBytes) {
    return {
      ...base,
      bytes,
      changed: false,
      ok: false,
      code: COMPRESSION_CODES.STILL_TOO_LARGE,
      after: Math.min(bytes.length, optimized.length),
      reason: 'still-too-large',
      stats: result.stats,
    };
  }
  return { ...base, after: bytes.length, reason: 'unchanged', stats: result.stats };
}