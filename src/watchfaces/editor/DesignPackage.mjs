/* ============================================================
   设计包打包（FORMAT.md v1 → 一个 .zip）
   ------------------------------------------------------------
   为什么要自己写 ZIP 而不是用 `vendor/wf-core.js` 的 buildZip：
     · 那个 buildZip 会**随机洗牌条目**（它是为混淆服务的）⇒ 同一份设计稿每次打出来的
       字节都不一样，测试没法逐字节比对，用户看到"同一份稿子两个哈希"也会怀疑是不是改了东西。
     · 那个模块还带着一整套表盘混淆逻辑（33KB），设计包不需要。
   为什么用 STORE(0) 不压缩：设计包正常几十 KB，压缩收益接近零，而 deflate 要用
   CompressionStream（异步、各浏览器可用性不一），换来的是"打包可能失败"。宁可不压。

   字节布局与 `src/backup/ZipReader.mjs` 的 `writeZipStored` 同源（那份已在生产读写真备份包），
   本模块只是把 Buffer 换成 Uint8Array，好让浏览器直接跑。校验靠
   `test/fx1148-editor-package.test.mjs`：用 Node 的 readZipEntries 把产物真读回来比对。
   ============================================================ */
import { DESIGN_ASSET_DIRS, DESIGN_THUMBNAIL_NAME } from "./DesignSchema.mjs";

const LOC_SIG = 0x04034b50;
const CEN_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

/** CRC-32（IEEE 802.3，ZIP 用的那一个）。 */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const utf8 = (text) => new TextEncoder().encode(String(text));

/** JS Date → DOS 时间（ZIP 的固定时间戳字段）。1980 是它的下界。 */
function dosStamp(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date("2026-01-01T00:00:00Z");
  const year = Math.max(1980, d.getUTCFullYear());
  return {
    time: ((d.getUTCHours() & 0x1f) << 11) | ((d.getUTCMinutes() & 0x3f) << 5) | ((d.getUTCSeconds() / 2) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((d.getUTCMonth() + 1) & 0x0f) << 5) | (d.getUTCDate() & 0x1f),
  };
}

/**
 * 打一个 STORE-only ZIP（条目顺序 = 传入顺序，**不洗牌**）。
 * @param {{name:string, bytes:Uint8Array}[]} entries
 * @param {{date?:Date}} [options]
 * @returns {Uint8Array}
 */
export function buildZipStored(entries, { date = null } = {}) {
  const stamp = dosStamp(date);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = utf8(entry.name);
    const data = entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes || []);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, LOC_SIG, true);
    lv.setUint16(4, 20, true);          /* 需要的解压版本 */
    lv.setUint16(6, 0x0800, true);      /* 通用标志：文件名 UTF-8 */
    lv.setUint16(8, 0, true);           /* 压缩方法 0 = stored */
    lv.setUint16(10, stamp.time, true);
    lv.setUint16(12, stamp.date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); /* 压缩后大小 = 原始大小（stored） */
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);          /* 扩展字段长度 */
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, CEN_SIG, true);
    cv.setUint16(4, 20, true);          /* 打包者版本 */
    cv.setUint16(6, 20, true);          /* 需要的解压版本 */
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, stamp.time, true);
    cv.setUint16(14, stamp.date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);          /* 扩展字段 */
    cv.setUint16(32, 0, true);          /* 注释 */
    cv.setUint16(34, 0, true);          /* 分卷号 */
    cv.setUint16(36, 0, true);          /* 内部属性 */
    cv.setUint32(38, 0, true);          /* 外部属性 */
    cv.setUint32(42, offset, true);     /* 本地头偏移 */
    central.set(nameBytes, 46);

    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of locals) { out.set(part, at); at += part.length; }
  for (const part of centrals) { out.set(part, at); at += part.length; }
  out.set(eocd, at);
  return out;
}

/**
 * 设计包（manifest + design + 预览图 + 素材）→ zip 字节。
 *
 * 素材路径按 FORMAT §2 的铁律：**图片不进 design.json**，只放 `assets/images/<id>.<ext>`，
 * design.json 里留 `imageId`。这样设计稿始终几十 KB，图片按需取 —— 也正是站长要的
 * 「文件不占太大空间」。
 *
 * @param {object} input
 * @param {object} input.manifest
 * @param {object} input.design
 * @param {Uint8Array|null} input.previewPng 预览图（必须给：`manifest.thumbnail` 声明了它）
 * @param {Array<{id:string, ext:string, bytes:Uint8Array}>} [input.assets]
 * @param {Array<{id:string, frames:Array<{name:string, bytes:Uint8Array}>}>} [input.fonts]
 *        位图字库（FX-1169）：浏览器在 800 母版上渲染好的字形帧，按
 *        `assets/fonts/<fontId>/<frame>.png` 入包；服务端编译时复制进各分辨率目录。
 * @param {Array<{kind:string, id:string}>} [input.refs] `designAssetRefs(design).refs`
 * @returns {{ok:boolean, zip?:Uint8Array, entries?:string[], missing?:string[], message?:string}}
 */
export function buildDesignPackage({ manifest, design, previewPng = null, assets = [], fonts = [], refs = [], extraFiles = [] }) {
  if (!manifest || typeof manifest !== "object") return { ok: false, message: "缺少 manifest" };
  if (!design || typeof design !== "object") return { ok: false, message: "缺少 design" };

  const have = new Map();
  for (const asset of assets) {
    const id = String(asset?.id || "");
    if (!id) continue;
    const ext = String(asset.ext || "png").toLowerCase();
    have.set(id, { path: `assets/images/${id}.${ext}`, bytes: asset.bytes });
  }
  /* 引用了但没取到的素材 —— 必须**说出来**，不能默默打成缺图的包：
     手表上"那块图不见了"是用户装完才会发现的事故。
     ⚠ `designAssetRefs()` 的 kind 是 **"images"**（复数，映射到 assets/images 目录），
        不是 "image" —— 按单数比会把所有引用都漏掉，缺图检测等于没写。 */
  const missing = [];
  for (const ref of refs) {
    if (!ref || ref.bad) continue;
    if (!String(ref.kind || "").startsWith("image")) continue;
    if (!have.has(String(ref.id))) missing.push(String(ref.id));
  }

  const entries = [];
  const seenNames = new Set();
  const pushEntry = (name, bytes) => {
    const key = String(name || "");
    if (!key || !bytes || !bytes.length || seenNames.has(key)) return false;
    seenNames.add(key);
    entries.push({ name: key, bytes });
    return true;
  };
  pushEntry("manifest.json", utf8(JSON.stringify(manifest, null, 2)));
  pushEntry("design.json", utf8(JSON.stringify(design, null, 2)));
  if (previewPng) pushEntry(DESIGN_THUMBNAIL_NAME, previewPng);
  for (const asset of [...have.values()].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    pushEntry(asset.path, asset.bytes);
  }
  /* 位图字库：一个字形一个文件。路径形状与 `DESIGN_ASSET_DIRS.fonts` 同源，
     校验器按目录前缀查，不要求 design.json 里再有额外登记。
     用 Map 去重：客户端重复发同一个 id/帧时，不让 ZIP 出现重名条目。 */
  const fontEntries = new Map();
  for (const font of fonts) {
    const id = String(font?.id || "");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
    for (const frame of font?.frames || []) {
      const name = String(frame?.name || "");
      if (!/^[A-Za-z0-9._-]{1,40}\.png$/i.test(name)) continue;
      const bytes = frame.bytes;
      if (!bytes || !bytes.length) continue;
      fontEntries.set(`${DESIGN_ASSET_DIRS.fonts}/${id}/${name}`, bytes);
    }
  }
  for (const name of [...fontEntries.keys()].sort()) {
    pushEntry(name, fontEntries.get(name));
  }
  /* FX-1288：随包的**固件用原始素材**（目前只有指针手部 `hands/*.png`）。
     这些图**不烘进背景**，而是原样落在各分辨率目录下，由 config 键指向它们。
     名字必须严格受限（防目录穿越）；未知顶层目录一律不收。 */
  /* 2026-12-16 · FX-2622：同一随包素材可能同时来自组件帧和源包未建模素材；
     ZIP 重名条目会让编译器判 DESIGN_ZIP_DUPLICATE_ENTRY（多轮改编第 2 轮直接失败）。按文件名去重。 */
  /* FX-2677：重名条目不只可能来自 extraFiles 之间 —— 源包 `preview.png` / 图片素材 /
     字库帧也可能和 manifest/design/preview 撞名（站长实测安装报
     「设计包里有重复条目：preview.png」）。这里统一查 seenNames，先到先得。 */
  for (const file of Array.isArray(extraFiles) ? extraFiles : []) {
    const name = String(file?.name || "");
    /* FX-1288：手部 `hands/*.png`；FX-1520l：未建模键引用的图标/目录文件（同样只收 PNG，
       名字不许出现 `..` 或绝对路径）。 */
    if (!/^(?:hands\/[A-Za-z0-9._-]{1,80}|[A-Za-z0-9][A-Za-z0-9._/-]{0,160})\.png$/i.test(name)) continue;
    if (name.includes("..") || name.startsWith("/")) continue;
    if (seenNames.has(name)) continue;
    const bytes = file?.bytes;
    if (!bytes || !bytes.length) continue;
    pushEntry(name, bytes);
  }

  const date = manifest?.updatedAt ? new Date(manifest.updatedAt) : null;
  const zip = buildZipStored(entries, { date: date && !Number.isNaN(date.getTime()) ? date : null });
  return { ok: true, zip, entries: entries.map((e) => e.name), missing };
}
