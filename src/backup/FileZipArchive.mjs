/* ============================================================
   FX-1495（#16-B 第 1 阶段）— 文件化 ZIP 底座
   ------------------------------------------------------------
   现有 `readZipEntries(buffer)` / `writeZipDeflate(files)` 都是整包 Buffer：
   发布链要同时持有「下载的包 + 重打包的包 + multipart 的包」，峰值约 3 份 ZIP。
   本模块提供**按条目**读写：
     · 读：复用 `openZipFile(filePath)`（只读中央目录，按需 inflate 单个条目）
     · 写：逐个条目写 local header + 压缩数据，最后写中央目录与 EOCD
   任何时刻内存里只有「一个条目」的字节，而不是整包。

   约束（与现有写入口径保持一致，便于逐条对拍）：
     · UTF-8 标志 0x0800；
     · deflate 压不小就退化为 stored（PNG/JPG 不膨胀）；
     · 条目顺序保持输入顺序；
     · 不支持 ZIP64 / 加密 ZIP（与现有读取器同一限制）。
   ============================================================ */
import fsp from "node:fs/promises";
import zlib from "node:zlib";

import { openZipFile, crc32of } from "./ZipReader.mjs";

const LOC_SIG = 0x04034b50;
const CEN_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

/** 只读元数据：不 inflate 任何条目。 */
export async function listZipFileEntries(filePath) {
  const zip = await openZipFile(filePath);
  try {
    return zip.entries.map((e) => ({ ...e }));
  } finally {
    await zip.close();
  }
}

/** 读单个条目（不存在返回 null）。 */
export async function readZipEntryFromFile(filePath, name) {
  const zip = await openZipFile(filePath);
  try {
    return await zip.read(name);
  } finally {
    await zip.close();
  }
}

/** 读单个条目的前 N 字节（用于 PNG IHDR 这类只需要头部的场景；仍是按需读单个条目）。 */
export async function readZipEntryPrefix(filePath, name, length = Number.MAX_SAFE_INTEGER) {
  const data = await readZipEntryFromFile(filePath, name);
  if (!data) return null;
  const n = Math.max(0, Number(length) || 0);
  return n >= data.length ? data : data.subarray(0, n);
}

/**
 * 按条目重写一个 ZIP 到新文件。
 *
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {{
 *   shouldDrop?: (entry: {name:string, method:number, compressedSize:number, size:number, crc32:number, localOffset:number}) => boolean,
 *   transformEntry?: (input: {name:string, data:Buffer}, entry: object) => Buffer|{data:Buffer}|null|Promise<Buffer|{data:Buffer}|null>,
 *   level?: number,
 * }} [options]
 * @returns {Promise<{entries:number, bytes:number, dropped:number}>}
 */
export async function rewriteZipFile(inputPath, outputPath, options = {}) {
  const { shouldDrop = null, transformEntry = null, level = 9 } = options;
  const zip = await openZipFile(inputPath);
  let out = null;
  const centrals = [];
  let offset = 0;
  let written = 0;
  let dropped = 0;

  try {
    out = await fsp.open(outputPath, "w");
    for (const entry of zip.entries) {
      if (shouldDrop && shouldDrop(entry)) { dropped += 1; continue; }
      const rawIn = await zip.read(entry.name);
      if (!rawIn) { dropped += 1; continue; }
      const transformed = transformEntry
        ? await transformEntry({ name: entry.name, data: rawIn }, entry)
        : rawIn;
      if (transformed == null) { dropped += 1; continue; }
      const raw = Buffer.isBuffer(transformed)
        ? transformed
        : (transformed.data != null ? Buffer.from(transformed.data) : Buffer.from(transformed));
      const nameBytes = Buffer.from(String(transformed?.name ?? entry.name), "utf8");

      const crc = crc32of(raw);
      const packed = zlib.deflateRawSync(raw, { level });
      const useStored = packed.length >= raw.length;
      const data = useStored ? raw : packed;
      const method = useStored ? 0 : 8;

      const local = Buffer.alloc(30 + nameBytes.length);
      local.writeUInt32LE(LOC_SIG, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(method, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12);
      local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
      nameBytes.copy(local, 30);

      await out.write(local);
      if (data.length) await out.write(data);

      const central = Buffer.alloc(46 + nameBytes.length);
      central.writeUInt32LE(CEN_SIG, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(method, 10);
      central.writeUInt16LE(0, 12); central.writeUInt16LE(0x2100, 14);
      central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24);
      central.writeUInt16LE(nameBytes.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32);
      central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38);
      central.writeUInt32LE(offset, 42);
      nameBytes.copy(central, 46);
      centrals.push(central);

      offset += local.length + data.length;
      written += 1;
    }

    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(written, 8); eocd.writeUInt16LE(written, 10);
    eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
    if (centralBuf.length) await out.write(centralBuf);
    await out.write(eocd);
    return { entries: written, bytes: offset + centralBuf.length + eocd.length, dropped };
  } catch (error) {
    try { await fsp.unlink(outputPath); } catch { /* 本来就没写成 */ }
    throw error;
  } finally {
    try { if (out) await out.close(); } catch { /* 已关 */ }
    await zip.close();
  }
}

/** 一个不落地的「安全路径」判据：与 CorosPublishArchive.repackArchive 同口径。 */
export function isSafeZipEntryName(name) {
  const path = String(name ?? "");
  return !!path && !path.endsWith("/") && !path.startsWith("/")
    && !path.includes("../") && !path.includes("..\\");
}
