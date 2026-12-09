/* ============================================================
   ArchiveFitPrecheck — 发布前的 10MB → 8MB 体积预检（P13）
   ------------------------------------------------------------
   为什么要它：高驰上传上限是 10,485,760 B；超过时上游会回
   `result=9010 表盘文件大小超出限制`（E1308），用户只能重做图。
   C-LINK 的 archiveFit 会把**同一张脸**按「越不显眼越先动」的分层压到 8MB：
     0 精确调色板（像素不变）→ 1 表盘不画的图（800 母版 / customize 预览）
     → 2 MIP 精灵（snap 到编译器自己的四级色阶）→ 3 其余 256 色量化
     → 4 缩略图源 → 5 MIP 背景。
   这层包装只做三件事：读 ZIP、调它、按原顺序写回（store-only，与它的体积公式一致）。

   约定：
     · ≤ 上限：原样返回（fitted:false，不碰一个字节）；
     · 压缩器不可用 / ZIP 读不了：原样返回并给 reason（**绝不因可选能力把发布炸掉**）；
     · 压完仍 > 上限：原样返回（由调用方报错），不会假装成功。
   ============================================================ */
import { listZipEntries, readZipEntryBytes, writeZipStored } from "../backup/ZipReader.mjs";

/** 高驰上传硬上限（10 × 1024 × 1024）。 */
export const COROS_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
/** 压缩目标（8 × 1024 × 1024）。 */
export const ARCHIVE_FIT_TARGET_BYTES = 8 * 1024 * 1024;

/**
 * @param {Buffer|Uint8Array} zipBytes
 * @param {{ targetBytes?: number, maxBytes?: number }} [options]
 * @returns {Promise<{bytes: Buffer, fitted: boolean, before: number, after: number, reason: string, stats?: {losslessImages:number, reducedImages:number}}>}
 */
export async function fitArchiveForUpload(zipBytes, options = {}) {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes || []);
  const targetBytes = Number(options.targetBytes) || ARCHIVE_FIT_TARGET_BYTES;
  const maxBytes = Number(options.maxBytes) || COROS_UPLOAD_MAX_BYTES;
  const base = { bytes: buf, fitted: false, before: buf.length, after: buf.length, reason: "" };

  if (buf.length <= maxBytes) return { ...base, reason: "under-limit" };

  let entries;
  try {
    entries = listZipEntries(buf)
      .filter((e) => !String(e.name).endsWith("/"))
      .map((e) => ({ name: e.name, data: readZipEntryBytes(buf, e.name) }));
  } catch (e) {
    return { ...base, reason: `unreadable-zip: ${e?.message || e}` };
  }

  let fitArchiveEntries;
  try {
    ({ fitArchiveEntries } = await import("./clink/archiveFit.mjs"));
  } catch (e) {
    return { ...base, reason: `fit-unavailable: ${e?.message || e}` };
  }
  if (typeof fitArchiveEntries !== "function") return { ...base, reason: "fit-unavailable: export missing" };

  try {
    const result = await fitArchiveEntries(entries, targetBytes);
    const out = writeZipStored(result.entries.map((entry) => ({ name: entry.name, data: Buffer.from(entry.data) })));
    return {
      bytes: out,
      fitted: true,
      before: buf.length,
      after: out.length,
      reason: out.length <= maxBytes ? "fitted" : "still-too-large",
      stats: result.stats,
    };
  } catch (e) {
    return { ...base, reason: `fit-failed: ${e?.message || e}` };
  }
}
