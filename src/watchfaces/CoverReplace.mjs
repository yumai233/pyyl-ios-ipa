/**
 * FX-28：表盘封面替换（拆包 → 塞新封面 → 重新封包）。
 *
 * 考古结论（16 个真实归档全量核对，REAL FILE VERIFIED）：
 * - 每个 COROS DIY ZIP 顶层都有 `watchface_customize.png`（表盘封面，COROS App 列表展示用）；
 * - 各分辨率目录下也有同名 `watchface_customize.png`（缩放副本）与 `thmb.png`（表盘渲染缩略图）。
 * - 封面替换 = 把 ZIP 内所有 basename 为 `watchface_customize.png` 的非空条目替换为用户上传的 PNG。
 *   thmb.png / background.png 不动 —— 它们是表盘本体渲染资源，换掉会改变表盘外观而不是封面。
 *
 * 约束：
 * - 仅接受 PNG（magic \x89PNG\r\n\x1a\n），复用上传前用户自行准备的方形图；
 * - 复用 readZipEntries/writeZipStored（与 ZipSniff 重打包同一路径，stored 模式，文件级零失真其余条目）；
 * - 目录占位条目（0 字节）原样保留。
 */
import { readZipEntries, writeZipStored, writeZipDeflate } from "../backup/ZipReader.mjs";
import { toCircularPng } from "./ThumbnailPng.mjs";

export const COVER_BASENAME = "watchface_customize.png";
export const COVER_MAX_BYTES = 5 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export class CoverReplaceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** 校验用户上传的封面：必须是 PNG 且不超过大小上限。 */
export function validateCoverImage(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (!b.length) throw new CoverReplaceError("COVER_EMPTY", "封面文件为空。");
  if (b.length > COVER_MAX_BYTES) throw new CoverReplaceError("COVER_TOO_LARGE", `封面超过 ${Math.round(COVER_MAX_BYTES / 1024 / 1024)}MB 上限。`);
  if (b.length < 8 || !b.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new CoverReplaceError("COVER_NOT_PNG", "封面必须是 PNG 格式（建议使用与表盘同分辨率的方形图）。");
  }
  // FX-EXT：统一收口 —— 凡是保存的封面图都必须是完全透明背景的正圆形。
  // 解码失败（不支持的色彩类型等）则保留原图，不阻断主流程。
  const circled = toCircularPng(b);
  return circled || b;
}

/**
 * 替换 ZIP 内全部封面条目。
 * @returns {{zip:Buffer, replaced:string[]}} 重打包后的 ZIP 与被替换的条目名列表
 */
export function replaceCoverInZip(zipBuffer, coverPng) {
  const png = validateCoverImage(coverPng);
  const entries = readZipEntries(zipBuffer);
  const replaced = [];
  const files = entries.map((e) => {
    const base = e.name.split("/").pop();
    if (e.size > 0 && base.toLowerCase() === COVER_BASENAME) {
      replaced.push(e.name);
      return { name: e.name, data: png };
    }
    return { name: e.name, data: e.data };
  });
  if (!replaced.length) {
    throw new CoverReplaceError("COVER_TARGET_MISSING", `该表盘包内没有 ${COVER_BASENAME}（非设计器 DIY 结构包），无法替换封面。`);
  }
  return { zip: writeZipDeflate(files), replaced };
}
