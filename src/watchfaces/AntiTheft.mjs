/**
 * FX-152：防盗 —— 用「特制 800×800 载体」整目录替换表盘里的 watchface_800x800/
 *
 * ## 用户口径（原话）
 * 「把原来的 800×800 文件夹直接删掉，然后重新打上我们特制的 800×800 文件夹。」
 *
 * ## 为什么是整目录替换，而不是"加几个文件"
 * watchface_800x800 是**分享页 / 定制页的大图载体**（也是防盗层的落点）。
 * 表盘包里这份目录可能带作者自己的预览图、config、AODconfig —— 只往里加文件的话，
 * 原作者的素材仍在，防盗形同虚设。所以必须是：**先整目录删除，再整目录写入**。
 *
 * ## 铁律
 *   1. **只动 watchface_800x800/** —— 设备分辨率目录（watchface_{W}x{H}）、info.json、
 *      封面 watchface_customize.png 一个字节都不碰；打了防盗不影响手表正常显示。
 *   2. 载体文件由外部提供（`AntiTheftCarrier.mjs`），本模块不内置任何素材，便于以后换壳。
 *   3. 纯函数、零副作用，可在 Node 里直接单测。
 */
import { readZipEntries, writeZipDeflate } from "../backup/ZipReader.mjs";

/** 防盗载体所在的表盘内目录。 */
export const ANTI_THEFT_DIR = "watchface_800x800";
export const ANTI_THEFT_PREFIX = `${ANTI_THEFT_DIR}/`;

/** 归一化 ZIP 条目路径：消除 ./、反斜杠、重复分隔符和大小写差异。 */
export function normalizeZipEntryName(name) {
  const parts = String(name ?? "").replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  return parts.join("/");
}

/** 判断条目是否属于 800×800 预览/防盗目录（兼容 ./、反斜杠、重复分隔符与大小写）。 */
export function isAntiTheftEntry(name) {
  return normalizeZipEntryName(name).toLowerCase().startsWith(ANTI_THEFT_PREFIX.toLowerCase());
}

/**
 * 把条目分成「保留」与「将被删除的 800 目录」两组。
 * @param {Array<{name:string, data:any}>} entries
 * @returns {{kept:Array, removed:string[]}}
 */
export function splitAntiTheftEntries(entries = []) {
  const kept = [];
  const removed = [];
  for (const e of entries || []) {
    const name = String(e?.name ?? "");
    if (!name || name.endsWith("/")) continue;          // 目录条目不参与产物
    const normalized = normalizeZipEntryName(name);
    if (isAntiTheftEntry(normalized)) { removed.push(name); continue; }
    kept.push({ name: normalized, data: e.data });
  }
  return { kept, removed };
}

/** 载体条目名标准化：剥掉 watchface_800x800/ 前缀，统一相对路径。 */
export function carrierEntryName(name) {
  let n = normalizeZipEntryName(name);
  if (n.toLowerCase().startsWith(ANTI_THEFT_PREFIX.toLowerCase())) n = n.slice(ANTI_THEFT_PREFIX.length);
  return n;
}

/**
 * 打防盗（纯函数，只做条目层面的替换）。
 * @param {Array<{name:string, data:any}>} entries 表盘 ZIP 的全部条目
 * @param {Array<{name:string, data:any}>} carrier 防盗载体文件（相对 800 目录的文件名）
 * @returns {{entries:Array, removed:string[], added:string[], hadBefore:boolean}}
 */
export function applyAntiTheft(entries = [], carrier = []) {
  if (!Array.isArray(carrier) || !carrier.length) {
    throw new Error("防盗载体为空，无法打防盗（请先上传 800×800 载体 ZIP）。");
  }
  const { kept, removed } = splitAntiTheftEntries(entries);
  const added = [];
  const seen = new Set();
  for (const f of carrier) {
    const rel = carrierEntryName(f?.name);
    if (!rel) continue;
    const outName = `${ANTI_THEFT_PREFIX}${rel}`;
    const key = outName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ name: outName, data: f.data });
    added.push(outName);
  }
  const final800 = kept.filter((e) => isAntiTheftEntry(e.name));
  if (!final800.length || final800.length !== added.length) throw new Error("防盗 800 目录替换失败：产物中未形成唯一载体目录。");
  return { entries: kept, removed, added, hadBefore: removed.length > 0 };
}

/**
 * 对整份表盘 ZIP 字节打防盗。
 * @param {Buffer|Uint8Array} zipBytes
 * @param {Array<{name:string, data:any}>} carrier
 * @returns {{bytes:Buffer, report:{removed:number, added:string[], hadBefore:boolean, beforeCount:number, afterCount:number}}}
 */
export function applyAntiTheftZip(zipBytes, carrier = []) {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes || []);
  const all = readZipEntries(buf);
  const { entries, removed, added, hadBefore } = applyAntiTheft(all, carrier);
  const bytes = writeZipDeflate(entries, { level: 9 });
  return {
    bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes),
    report: { removed: removed.length, added, hadBefore, beforeCount: all.length, afterCount: entries.length },
  };
}
