/**
 * C9：零依赖 ZIP 读取器（读取 Android V25 Backup ZIP：manifest/watchfaces/settings/checksums）。
 *
 * 设计约束：
 * - 按文件内容识别（EOCD 0x06054b50 / 本地头 0x05034b50），绝不按 .zip/.json 后缀判断
 *   （Android 历史大坑：内容是 ZIP 后缀却是 .json）；
 * - 支持 stored(0) 与 deflate(8)；Backup ZIP 都是小文件，不支持 ZIP64；
 * - CRC32 校验每个解压后的条目，坏条目直接抛错（不静默吞）。
 */
import zlib from "node:zlib";
import fsp from "node:fs/promises";
import {PACKAGE_LIMITS, PackageFormatError, detectContainerSignature, validatePackageEntryList} from "../../app-rn/src/engine/packageFormat.mjs";

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
/* FX-1623（S09，对抗性 fuzz）：解析器的**硬上限** —— 真实表盘条目最大几 MB，
   这里给到 128MB（远超正常包），超过就明确拒绝，绝不让一个声明值把内存吃光。
   条目数上限 20000（EOCD 的 uint16 最大 65535，靠它挡住"空条目循环"）。 */
const MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

export class ZipFormatError extends Error {
  constructor(message, code = "ZIP_FORMAT_INVALID") { super(message); this.code = code; }
}

/**
 * FX-69：只解析中央目录，**不解压**。
 * 归档浏览（列目录）只需要元数据——真实 COROS 归档可达数百 MB / 数千条目，
 * 全量解压既慢又吃内存。
 * @returns {{name:string, method:number, compressedSize:number, size:number, crc32:number, localOffset:number}[]}
 */
export function listZipEntries(buffer) {
  return readCentralDirectory(buffer);
}

/**
 * FX-69：按路径取出**单个**条目的字节（按需解压）。
 * @returns {Buffer|null} 找不到该路径返回 null（调用方自行报错）
 */
export function readZipEntryBytes(buffer, name) {
  const want = String(name ?? "");
  const entry = readCentralDirectory(buffer).find((e) => e.name === want);
  if (!entry) return null;
  return readZipEntryData(buffer, entry);
}

/**
 * FX-1626（S12 / B04）：按**中央目录项**取出单个条目的字节。
 * 与 `readZipEntryBytes` 同一套校验（CRC / 边界 / 上限），区别是不再重新解析中央目录 ——
 * 调用方已经持有 `listZipEntries` 的结果时用它，避免"每读一张图重扫一遍目录"。
 */
export function readZipEntryData(buffer, entry) {
  if (!entry) return null;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const data = extractEntry(buf, entry.localOffset, entry.method, entry.compressedSize, entry.size);
  /* FX-1626：单条读取也必须校验 CRC —— 旧实现只在 `readZipEntries` 里校验，
     按需解压路径（扫描只看图片）会悄悄放过坏条目。 */
  if (crc32of(data) !== entry.crc32) throw new ZipFormatError(`ZIP 条目 ${entry.name} CRC 校验失败。`);
  return data;
}

function readCentralDirectory(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22 || buf.readUInt32LE(0) !== LOC_SIG) {
    throw new ZipFormatError("不是 ZIP 文件（缺本地文件头）。");
  }
  const eocd = findEocd(buf);
  if (!eocd) throw new ZipFormatError("不是 ZIP 文件（缺中央目录结束记录）。");
  const [, eocdOffset] = eocd;
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  if (entryCount > MAX_ENTRIES) throw new ZipFormatError(`条目数 ${entryCount} 超过上限 ${MAX_ENTRIES}。`);
  let offset = buf.readUInt32LE(eocdOffset + 16);
  const out = [];
  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== CEN_SIG) throw new ZipFormatError(`中央目录第 ${i + 1} 项损坏。`);
    const method = buf.readUInt16LE(offset + 10);
    const crc32 = buf.readUInt32LE(offset + 16);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    if (size > MAX_ENTRY_BYTES || compressedSize > MAX_ENTRY_BYTES) {
      throw new ZipFormatError(`条目 ${name} 声明尺寸超过上限（${size} / ${compressedSize}）。`);
    }
    out.push({ name, method, compressedSize, size, crc32, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * FX-1493 R23：**从磁盘打开 ZIP**，按需读取单个条目 —— 不再把整包读进内存。
 *
 * 为什么需要：`listZipEntries/readZipEntryBytes` 都要求整包 Buffer；拆图与备份导入
 * 只要几个条目，却被迫把整个 ZIP（可达上百 MB）先读进来。这里用定位读：
 *   · 只读文件尾（≤64KB）找 EOCD；
 *   · 只读中央目录那段；
 *   · 每个条目按 `localOffset` 读本地头 + 压缩数据，再按 method 解压。
 * 支持 stored(0)/deflate(8)，与既有读取器同一口径（不支持 ZIP64）。
 *
 * @returns {Promise<{size:number, entries:Array, read:(name:string)=>Promise<Buffer|null>, close:()=>Promise<void>}>}
 */
export async function openZipFile(filePath) {
  const fh = await fsp.open(filePath, "r");
  try {
    const { size } = await fh.stat();
    if (size < 22) throw new ZipFormatError("不是 ZIP 文件（太小）。");
    const tailLen = Math.min(size, 22 + 65_536);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    const eocd = findEocd(tail);
    if (!eocd) throw new ZipFormatError("不是 ZIP 文件（缺中央目录结束记录）。");
    const [, eocdOffset] = eocd;
    const cdSize = tail.readUInt32LE(eocdOffset + 12);
    const cdOffset = tail.readUInt32LE(eocdOffset + 16);
    if (cdSize <= 0 || cdOffset + cdSize > size) throw new ZipFormatError("中央目录损坏。");
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const entries = [];
    let offset = 0;
    while (offset + 46 <= cd.length && cd.readUInt32LE(offset) === CEN_SIG) {
      if (entries.length >= MAX_ENTRIES) throw new ZipFormatError(`条目数超过上限 ${MAX_ENTRIES}。`);
      const method = cd.readUInt16LE(offset + 10);
      const crc32 = cd.readUInt32LE(offset + 16);
      const compressedSize = cd.readUInt32LE(offset + 20);
      const entrySize = cd.readUInt32LE(offset + 24);
      if (entrySize > MAX_ENTRY_BYTES || compressedSize > MAX_ENTRY_BYTES) {
        throw new ZipFormatError(`条目声明尺寸超过上限（${entrySize} / ${compressedSize}）。`);
      }
      const nameLen = cd.readUInt16LE(offset + 28);
      const extraLen = cd.readUInt16LE(offset + 30);
      const commentLen = cd.readUInt16LE(offset + 32);
      const localOffset = cd.readUInt32LE(offset + 42);
      const name = cd.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
      entries.push({ name, method, compressedSize, size: entrySize, crc32, localOffset });
      offset += 46 + nameLen + extraLen + commentLen;
    }
    if (!entries.length) throw new ZipFormatError("中央目录为空。");
    return {
      size,
      entries,
      async read(name) {
        const want = String(name ?? "");
        const entry = entries.find((e) => e.name === want);
        if (!entry) return null;
        if (entry.compressedSize > MAX_ENTRY_BYTES || entry.size > MAX_ENTRY_BYTES) {
          throw new ZipFormatError(`条目 ${entry.name} 声明尺寸超过上限。`);
        }
        const head = Buffer.alloc(30);
        const got = await fh.read(head, 0, 30, entry.localOffset);
        if (got.bytesRead < 30 || head.readUInt32LE(0) !== LOC_SIG) throw new ZipFormatError("本地文件头损坏。");
        const nameLen = head.readUInt16LE(26);
        const extraLen = head.readUInt16LE(28);
        const start = entry.localOffset + 30 + nameLen + extraLen;
        if (start + entry.compressedSize > size) throw new ZipFormatError("条目越界（文件被截断？）。");
        const raw = Buffer.alloc(entry.compressedSize);
        if (entry.compressedSize > 0) await fh.read(raw, 0, entry.compressedSize, start);
        if (entry.method === 0) return raw;
        if (entry.method === 8) {
          try { return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, Math.min(MAX_ENTRY_BYTES, entry.size)) }); }
          catch (e) { throw new ZipFormatError(`ZIP 条目解压失败（${e?.code || e?.message || "unknown"}）。`); }
        }
        throw new ZipFormatError(`不支持的 ZIP 压缩方法 ${entry.method}（仅支持 stored/deflate）。`);
      },
      async close() { await fh.close(); },
    };
  } catch (error) {
    try { await fh.close(); } catch { /* 已关 */ }
    throw error;
  }
}

/**
 * 表盘源包安全读取（05 轮）：在既有可靠 STORE/DEFLATE + CRC 解压之上，
 * 先校验文件签名、条目路径越界、重复项、条目数/单条/总大小上限，再解压。
 * 任何失败抛带稳定 code 的 ZipFormatError/PackageFormatError，调用方显错且不产出快照。
 */
export function readPackageZipEntries(buffer, options = {}) {
  const limits = {...PACKAGE_LIMITS, ...(options.limits || {})};
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const sig = detectContainerSignature(buf);
  if (sig.container !== "zip") {
    const err = new ZipFormatError("不是 ZIP 文件（文件签名未识别）", sig.container === "bin" ? "BIN_NOT_EDITABLE" : "NOT_ZIP");
    throw err;
  }
  let list;
  try {
    list = readCentralDirectory(buf);
  } catch (e) {
    if (e instanceof PackageFormatError) throw e;
    const msg = String(e?.message || e);
    let code = e?.code || "ZIP_FORMAT_INVALID";
    if (/缺中央目录结束记录|本地文件头|中央目录|损坏|截断|越界|不是 ZIP/.test(msg)) code = "ZIP_TRUNCATED";
    else if (/超过上限/.test(msg)) code = "ZIP_LIMIT_EXCEEDED";
    else if (/CRC/.test(msg)) code = "ZIP_CRC_MISMATCH";
    else if (/压缩方法/.test(msg)) code = "ZIP_UNSUPPORTED_METHOD";
    else if (/解压失败/.test(msg)) code = "ZIP_DECOMPRESS_FAILED";
    throw new ZipFormatError(msg, code);
  }
  /* 先审中央目录（路径/重复/数量/尺寸/方法），再解压，避免坏包先吃内存。 */
  const checked = validatePackageEntryList(list, limits);
  const entries = [];
  for (const e of checked.entries) {
    let data;
    try {
      data = extractEntry(buf, e.localOffset, e.method, e.compressedSize, e.size);
      if (crc32of(data) !== e.crc32) throw new ZipFormatError(`ZIP 条目 ${e.name} CRC 校验失败。`, "ZIP_CRC_MISMATCH");
    } catch (err) {
      if (err instanceof PackageFormatError) throw err;
      if (err instanceof ZipFormatError) throw err;
      const msg = String(err?.message || err);
      let code = "ZIP_DECOMPRESS_FAILED";
      if (/截断|越界|损坏|本地文件头/.test(msg)) code = "ZIP_TRUNCATED";
      else if (/CRC/.test(msg)) code = "ZIP_CRC_MISMATCH";
      else if (/压缩方法/.test(msg)) code = "ZIP_UNSUPPORTED_METHOD";
      else if (/超过上限/.test(msg)) code = "ZIP_LIMIT_EXCEEDED";
      throw new ZipFormatError(msg, code);
    }
    entries.push({name: e.name, method: e.method, compressedSize: e.compressedSize, size: e.size, crc32: e.crc32, data});
  }
  return entries;
}

/** @returns {{name:string, method:number, compressedSize:number, size:number, crc32:number, data:Buffer}[]} */
export function readZipEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const entries = [];
  for (const e of readCentralDirectory(buf)) {
    const data = extractEntry(buf, e.localOffset, e.method, e.compressedSize, e.size);
    if (crc32of(data) !== e.crc32) throw new ZipFormatError(`ZIP 条目 ${e.name} CRC 校验失败。`);
    entries.push({ name: e.name, method: e.method, compressedSize: e.compressedSize, size: e.size, crc32: e.crc32, data });
  }
  return entries;
}

function findEocd(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_536); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return [buf.readUInt16LE(i + 10), i];
  }
  return null;
}

function extractEntry(buf, localOffset, method, compressedSize, size) {
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) throw new ZipFormatError("本地文件头损坏。");
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLen + extraLen;
  if (start > buf.length || start + compressedSize > buf.length) throw new ZipFormatError("条目越界（文件被截断？）。");
  const raw = buf.subarray(start, start + compressedSize);
  if (method === 0) return Buffer.from(raw);
  if (method === 8) {
    /* FX-1623：**解压上限**按中央目录声明值封顶（正常包够用；压缩炸弹会在这里被拒，
       而不是把内存吃光）。 */
    try { return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, Math.min(MAX_ENTRY_BYTES, size)) }); }
    catch (e) { throw new ZipFormatError(`ZIP 条目解压失败（${e?.code || e?.message || "unknown"}）。`); }
  }
  throw new ZipFormatError(`不支持的 ZIP 压缩方法 ${method}（仅支持 stored/deflate）。`);
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32of(buffer) {
  let crc = -1;
  const view = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  for (let i = 0; i < view.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ view[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

/**
 * 极简 ZIP 写入器（仅测试构造 Backup ZIP 用）：stored 条目 + 正确 CRC。
 * @param {{name:string, data:Buffer|string}[]} files
 */
export function writeZipStored(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, "utf8");
    const crc = crc32of(data);
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(LOC_SIG, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(CEN_SIG, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12); central.writeUInt16LE(0x2100, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

/**
 * FX-104：deflate(8) 写 ZIP —— 与 COROS 官方 / CorosLink 产出的表盘包一致。
 *
 * 取证依据（真实对照组：朋友链接下载的能装包 vs 我们转换后的不能装包）：
 *   两边条目清单、info.json、config.txt/AODconfig.txt 逐行一致，190 张 PNG 解压后
 *   字节数也完全一致 —— 内容零差异，唯一区别是压缩方法：
 *     能装包 = method 8 (deflate)，1.40 MB
 *     转换包 = method 0 (stored)，1.67 MB（+18.7%）
 *   也就是说我们此前所有重打包（writeZipStored）都把包写成不压缩。
 *
 * 因此发布链、转换产物、归档保存一律改用 deflate，保持与官方产物同构。
 */
export function writeZipDeflate(files, { level = 9 } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = Buffer.from(file.name, "utf8");
    const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, "utf8");
    const crc = crc32of(raw);
    // 已经压不动的数据（PNG/JPG 本身已压缩，或极小文件）退化为 stored，避免变大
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
    locals.push(local, data);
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
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}
