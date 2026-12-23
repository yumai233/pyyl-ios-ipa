/* ============================================================
   ArchiveFitPrecheck — 发布前的 10MB → 8MB 体积预检（P13 / P0 FX-2727）
   ------------------------------------------------------------
   口径升级：
     · 自动投稿/发布默认走 losslessOnly=true：只做 Link 的像素无损
       重编码 + 精确调色板（逐像素校验一致），不量化、不改色、不缩字模；
     · losslessOnly:false 才调用 C-LINK 分层降级（保留兼容能力与老测试）；
     · optimizeUnderLimit:true 时即使 <10MB 也主动做一次无损优化
       （用于我们自己的设计源包；用户原始 ZIP 直传保持字节不动）。
   ============================================================ */
import { listZipEntries, readZipEntryBytes, writeZipStored } from "../backup/ZipReader.mjs";
import {
  ARCHIVE_FIT_TRIGGER_BYTES,
  ARCHIVE_FIT_TARGET_BYTES,
  ARCHIVE_UPLOAD_MAX_BYTES,
  normalizeCompressionPolicy,
  shouldOptimizeArchive,
  COMPRESSION_CODES,
} from "./clink/compressionPolicy.mjs";
import { createNodeCompressionAdapter } from "./clink/nodeCompressionAdapter.mjs";

/** 高驰上传硬上限（10 × 1024 × 1024）。 */
export const COROS_UPLOAD_MAX_BYTES = ARCHIVE_UPLOAD_MAX_BYTES;
export { ARCHIVE_FIT_TRIGGER_BYTES, ARCHIVE_FIT_TARGET_BYTES };

/**
 * @param {Buffer|Uint8Array} zipBytes
 * @param {{ targetBytes?: number, maxBytes?: number, losslessOnly?: boolean, optimizeUnderLimit?: boolean, concurrency?: number, candidates?: number[] }} [options]
 * @returns {Promise<{bytes: Buffer, fitted: boolean, ok: boolean, before: number, after: number, reason: string, stats?: object, policy: string}>}
 */
export async function fitArchiveForUpload(zipBytes, options = {}) {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes || []);
  const policy = normalizeCompressionPolicy(options);
  const policyName = policy.losslessOnly ? "losslessOnly" : "link-tiers";
  const base = {
    bytes: buf,
    fitted: false,
    ok: true,
    before: buf.length,
    after: buf.length,
    reason: "",
    policy: policyName,
  };

  if (!shouldOptimizeArchive(buf.length, policy)) return { ...base, reason: "under-limit" };

  let entries;
  try {
    entries = listZipEntries(buf)
      .filter((e) => !String(e.name).endsWith("/"))
      .map((e) => ({ name: e.name, data: readZipEntryBytes(buf, e.name) }));
  } catch (e) {
    return { ...base, reason: `unreadable-zip: ${e?.message || e}` };
  }

  try {
    let result;
    if (policy.losslessOnly) {
      const { fitArchiveEntriesLossless } = await import("./clink/archiveLosslessCore.mjs");
      result = await fitArchiveEntriesLossless(entries, {
        ...policy,
        ...options,
        losslessOnly: true,
      }, createNodeCompressionAdapter());
      if (result.unavailable) {
        return { ...base, ok: buf.length <= policy.maxBytes, reason: `fit-unavailable: ${result.reason || "adapter"}` };
      }
    } else {
      let fitArchiveEntries;
      try {
        ({ fitArchiveEntries } = await import("./clink/archiveFit.mjs"));
      } catch (e) {
        return { ...base, reason: `fit-unavailable: ${e?.message || e}` };
      }
      if (typeof fitArchiveEntries !== "function") return { ...base, reason: "fit-unavailable: export missing" };
      result = await fitArchiveEntries(entries, policy.targetBytes);
    }
    const normalized = result.entries.map((entry) => ({ name: entry.name, data: Buffer.from(entry.data) }));
    const out = writeZipStored(normalized);
    const fits = out.length <= policy.maxBytes;
    const smaller = out.length < buf.length;
    if (fits && smaller) {
      return {
        bytes: out,
        fitted: true,
        ok: true,
        before: buf.length,
        after: out.length,
        reason: "fitted",
        stats: result.stats,
        policy: policyName,
      };
    }
    return {
      ...base,
      ok: fits,
      after: out.length,
      reason: fits ? "unchanged" : "still-too-large",
      stats: result.stats,
      policy: policyName,
    };
  } catch (e) {
    return {
      ...base,
      ok: buf.length <= policy.maxBytes,
      reason: `fit-failed: ${e?.message || e}`,
    };
  }
}

export { fitArchiveForUploadInPool } from "./clink/compressionPool.mjs";

export { COMPRESSION_CODES };