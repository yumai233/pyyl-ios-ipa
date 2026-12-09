/**
 * FX-152：防盗载体的加载与替换
 *
 * 载体 = 一份「特制 watchface_800x800」目录（用户提供，4 个文件：
 * config.txt / AODconfig.txt / background.png / thmb.png）。
 *
 * 两级来源：
 *   ① custom —— 用户上传过的（落在 dataDir/anti-theft/watchface_800x800/），优先；
 *   ② builtin —— 仓库内置 src/lib/recover-assets/watchface_800x800/（与 BIN 恢复用的
 *      水印载体是同一份，保证「恢复包」与「打防盗」打进去的东西一致）。
 *
 * 用户上传的 ZIP 允许两种形态：
 *   · 根目录直接是文件（config.txt / AODconfig.txt / background.png / thmb.png）
 *   · 带 watchface_800x800/ 前缀
 * 两种都归一化为「相对 800 目录的文件名」。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readZipEntries } from "../backup/ZipReader.mjs";
import { carrierEntryName } from "./AntiTheft.mjs";

/** 仓库内置载体目录（与 coros-bin-recover 的水印载体同源） */
export const BUILTIN_CARRIER_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..", "lib", "recover-assets", "watchface_800x800",
);

/** 用户上传的载体落点（dataDir 下） */
export function customCarrierDir(dataDir) {
  return path.join(String(dataDir || "."), "anti-theft", "watchface_800x800");
}

/** 从磁盘目录读出载体文件。目录不存在或为空 → 返回空数组。 */
export async function readCarrierDir(dir) {
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return []; }
  const files = [];
  for (const n of names) {
    const p = path.join(dir, n);
    try {
      const st = await fsp.stat(p);
      if (!st.isFile()) continue;
      files.push({ name: n, data: await fsp.readFile(p), size: st.size });
    } catch { /* 单个文件读不动就跳过 */ }
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 当前生效的载体（custom 优先，其次 builtin）。
 * @param {string} dataDir
 * @returns {Promise<{files:Array<{name:string,data:Buffer,size:number}>, source:"custom"|"builtin"|"none", dir:string|null}>}
 */
export async function loadCarrier(dataDir) {
  const customDir = customCarrierDir(dataDir);
  const custom = await readCarrierDir(customDir);
  if (custom.length) return { files: custom, source: "custom", dir: customDir };
  const builtin = await readCarrierDir(BUILTIN_CARRIER_DIR);
  if (builtin.length) return { files: builtin, source: "builtin", dir: BUILTIN_CARRIER_DIR };
  return { files: [], source: "none", dir: null };
}

/**
 * 上传新载体：ZIP 字节 → 落盘到 custom 目录（整目录覆盖）。
 * @param {Buffer|Uint8Array} zipBytes
 * @param {string} dataDir
 * @returns {Promise<{files:Array, count:number, dir:string}>}
 */
export async function saveCarrierFromZip(zipBytes, dataDir) {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes || []);
  const entries = readZipEntries(buf);
  const files = [];
  for (const e of entries) {
    const rel = carrierEntryName(e?.name);
    if (!rel || rel.includes("/")) continue;            // 只收一层文件，子目录不进载体
    if (!e?.data?.length) continue;
    files.push({ name: rel, data: Buffer.from(e.data) });
  }
  if (!files.length) throw new Error("这份 ZIP 里没有可用的载体文件（需要至少一个文件）。");
  const dir = customCarrierDir(dataDir);
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  for (const f of files) await fsp.writeFile(path.join(dir, f.name), f.data);
  return { files: await readCarrierDir(dir), count: files.length, dir };
}

/** 恢复为仓库内置载体（删除 custom 目录）。 */
export async function resetCarrier(dataDir) {
  const dir = customCarrierDir(dataDir);
  await fsp.rm(dir, { recursive: true, force: true });
  return loadCarrier(dataDir);
}

/** 同步判断内置载体是否存在（仅供启动期自检/日志）。 */
export function hasBuiltinCarrier() {
  try { return fs.readdirSync(BUILTIN_CARRIER_DIR).length > 0; } catch { return false; }
}
