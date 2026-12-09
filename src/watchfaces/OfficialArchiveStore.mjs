/* ============================================================
   FX-1286 · 官方表盘归档落盘（内容哈希命名，幂等）
   ------------------------------------------------------------
   为什么单独一个模块：harvest 要把下载到的官方表盘**存成归档**，素材库/图标/背景
   才能索引到它们。命名必须可复跑（重复抓同一张表盘不产生第二份），所以用内容哈希：

     official-<sha256 前 16 位>.zip

   坑（踩过）：`--dry` 只该"统计会存几个"，**不许真写**；判断"已存在"用文件而不是内存，
   否则同一批里两次抓到同字节会重复计数。
   ============================================================ */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** 归档文件名（与内容一一对应）。 */
export function archiveNameFor(bytes) {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const digest = crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
  return `official-${digest}.zip`;
}

/**
 * 存一份归档。
 * @param {Buffer} bytes ZIP 字节
 * @param {string} dir 目标目录
 * @param {{dry?:boolean}} [options] dry=true 时只判断"会不会写"
 * @returns {{name:string, path:string, saved:boolean, existing:boolean}}
 */
export function saveOfficialArchive(bytes, dir, { dry = false } = {}) {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!data.length) return { name: "", path: "", saved: false, existing: false };
  const name = archiveNameFor(data);
  const target = path.resolve(String(dir || "."), name);
  const existing = fs.existsSync(target);
  if (existing) return { name, path: target, saved: false, existing: true };
  if (!dry) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
  return { name, path: target, saved: true, existing: false };
}
