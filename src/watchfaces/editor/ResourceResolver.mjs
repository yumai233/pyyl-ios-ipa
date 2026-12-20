/* ============================================================
   ResourceResolver.mjs — 统一资源解析与投影（严格移植 V2 · 第 07 轮）
   ------------------------------------------------------------
   预览（wizardPreview / renderPayload）、发布（compilePipeline）与
   打包（package.mjs / projectPackage.ts）共用这一份规则：
     · 条目路径保留源路径（含 watchface_NxN 分辨率目录）与 MIME 类型；
     · 引用解析按“精确路径 > 源分辨率目录 > 相对路径 > 唯一文件名”排序，
       不在最短后缀或遍历顺序上猜；
     · 同键异图（同层 id 亮/息、长 id 前 40 字相同、大小写不同）用内容
       指纹生成稳定且互不冲突的名字，引用同步指向同一名字；
     · 非 PNG（jpeg/webp/gif）保留真实 MIME 与扩展名，不硬编码 png。
   本文件为纯 JS，不依赖 Node / Buffer / btoa，可在 RN 与浏览器运行。
   ============================================================ */

export const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_DECODE = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i += 1) B64_DECODE[B64.charCodeAt(i)] = i;

/* FX-2659：整 3 字节一次拼 4 字符（旧实现每字节 4 次 +=，整包 332 张图编码慢 2~3 倍）。 */
export function base64Encode(bytes) {
  const data = bytes || [];
  const len = data.length;
  let out = "";
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = ((data[i] & 255) << 16) | ((data[i + 1] & 255) << 8) | (data[i + 2] & 255);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = len - i;
  if (rest === 1) {
    const n = (data[i] & 255) << 16;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + "==";
  } else if (rest === 2) {
    const n = ((data[i] & 255) << 16) | ((data[i + 1] & 255) << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + "=";
  }
  return out;
}

export function base64Decode(text) {
  const source = String(text || "");
  let valid = 0;
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code < 128 && B64_DECODE[code] >= 0) valid += 1;
  }
  const out = new Uint8Array(Math.floor((valid * 3) / 4));
  let p = 0;
  let quad = 0;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    const v = code < 128 ? B64_DECODE[code] : -1;
    if (v < 0) continue;
    if (quad === 0) c0 = v;
    else if (quad === 1) c1 = v;
    else if (quad === 2) c2 = v;
    else {
      if (p < out.length) out[p++] = (c0 << 2) | (c1 >> 4);
      if (p < out.length) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
      if (p < out.length) out[p++] = ((c2 & 3) << 6) | v;
      quad = -1;
    }
    quad += 1;
  }
  if (quad === 2) {
    if (p < out.length) out[p++] = (c0 << 2) | (c1 >> 4);
  } else if (quad === 3) {
    if (p < out.length) out[p++] = (c0 << 2) | (c1 >> 4);
    if (p < out.length) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
  }
  return out;
}

export function normAssetPath(value) {
  return String(value == null ? "" : value)
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

const SIZE_DIR_RE = /^watchface_\d+x\d+\//;

export function stripSizeDir(path) {
  return normAssetPath(path).replace(SIZE_DIR_RE, "");
}

/** FNV-1a 双种子 → 64bit 级（16 hex）稳定指纹；RN/浏览器通用。 */
export function stableHash(value) {
  let a = 0x811c9dc5 >>> 0;
  let b = 0x9e3779b9 >>> 0;
  const feed = (code) => {
    a ^= code & 255;
    a = Math.imul(a, 0x01000193) >>> 0;
    b ^= code & 255;
    b = Math.imul(b, 0x85ebca6b) >>> 0;
    b ^= b >>> 13;
  };
  if (value instanceof Uint8Array) {
    for (let i = 0; i < value.length; i += 1) feed(value[i]);
  } else {
    const text = String(value == null ? "" : value);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      feed(code & 255);
      feed((code >> 8) & 255);
    }
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

export function bytesFromDataUrl(url) {
  const text = String(url || "");
  if (!text.startsWith("data:")) return new Uint8Array(0);
  const comma = text.indexOf(",");
  if (comma < 0) return new Uint8Array(0);
  const head = text.slice(0, comma);
  const body = text.slice(comma + 1);
  if (/;base64(?:;|$)/i.test(head)) return base64Decode(body);
  try {
    const decoded = decodeURIComponent(body);
    const out = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i += 1) out[i] = decoded.charCodeAt(i) & 255;
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

export function bytesOfResourceEntry(entry) {
  if (!entry || typeof entry !== "object") return new Uint8Array(0);
  if (entry.data instanceof Uint8Array) return entry.data;
  if (entry.data && typeof entry.data.length === "number") return Uint8Array.from(entry.data);
  if (typeof entry.bytes === "string" && entry.bytes.startsWith("data:")) return bytesFromDataUrl(entry.bytes);
  if (entry.bytes instanceof Uint8Array) return entry.bytes;
  if (typeof entry.dataUrl === "string" && entry.dataUrl.startsWith("data:")) return bytesFromDataUrl(entry.dataUrl);
  if (typeof entry.url === "string" && entry.url.startsWith("data:")) return bytesFromDataUrl(entry.url);
  return new Uint8Array(0);
}

export function contentHashOf(value) {
  if (value instanceof Uint8Array) return stableHash(value);
  const text = String(value == null ? "" : value);
  if (text.startsWith("data:")) {
    const bytes = bytesFromDataUrl(text);
    if (bytes.length) return stableHash(bytes);
  }
  return stableHash(text);
}

export function contentHashOfEntry(entry) {
  const bytes = bytesOfResourceEntry(entry);
  if (bytes.length) return stableHash(bytes);
  return staticContentHash(entry);
}

/** 仅对清单已有摘要/数据 URL 做稳定指纹，不读磁盘。 */
function staticContentHash(entry) {
  return stableHash(String(entry?.dataUrl || entry?.url || entry?.path || ""));
}

export function mimeOfPath(pathOrData) {
  const text = String(pathOrData || "").trim();
  const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;|,)/i.exec(text);
  if (m) return m[1].toLowerCase();
  const clean = text.split(/[?#]/)[0].toLowerCase();
  if (/\.png$/.test(clean)) return "image/png";
  if (/\.jpe?g$/.test(clean)) return "image/jpeg";
  if (/\.webp$/.test(clean)) return "image/webp";
  if (/\.gif$/.test(clean)) return "image/gif";
  if (/\.bmp$/.test(clean)) return "image/bmp";
  if (/\.svg$/.test(clean)) return "image/svg+xml";
  return "application/octet-stream";
}

export function extOfUri(uri, fallback = "png") {
  const text = String(uri || "").trim();
  const m = /^data:image\/([a-z0-9.+-]+)/i.exec(text);
  if (m) {
    const raw = m[1].toLowerCase();
    return raw === "jpeg" ? "jpg" : raw.replace(/[^a-z0-9]/g, "") || fallback;
  }
  const clean = text.split(/[?#]/)[0];
  const file = clean.split(/[\\/]/).pop() || "";
  const ext = file.includes(".") ? file.split(".").pop().toLowerCase() : "";
  if (/^(png|jpe?g|webp|gif|bmp)$/.test(ext)) return ext === "jpeg" ? "jpg" : ext;
  return fallback;
}

export function mimeOfEntry(entry) {
  const explicit = String(entry?.mime || entry?.type || "").trim().toLowerCase();
  if (/^image\//.test(explicit) || /^application\//.test(explicit)) return explicit;
  if (typeof entry?.dataUrl === "string" && /^data:/.test(entry.dataUrl)) return mimeOfPath(entry.dataUrl);
  return mimeOfPath(entry?.path || entry?.name || "");
}

/** 保留真实 MIME 的 data URL；原 entry 已有 data URL 就原样返回（不丢图片类型）。 */
export function entryDataUrl(entry) {
  const existing = String(entry?.dataUrl || entry?.url || "");
  if (existing.startsWith("data:")) return existing;
  const mime = mimeOfEntry(entry);
  return `data:${mime};base64,${base64Encode(bytesOfResourceEntry(entry))}`;
}

export function filePathOfUri(uri) {
  let path = String(uri || "");
  if (path.startsWith("file://")) path = path.replace(/^file:\/\//, "");
  try { path = decodeURI(path); } catch { /* keep */ }
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  return path;
}

function be32(bytes, at) {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

/** 图片尺寸：PNG(16..23) / JPEG SOF / GIF / WebP 读真实字节，不靠扩展名猜。 */
export function imageSizeOfBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 10) return { width: 0, height: 0 };
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: be32(bytes, 16), height: be32(bytes, 20) };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    return { width, height };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {
          width: (bytes[i + 7] << 8) | bytes[i + 8],
          height: (bytes[i + 5] << 8) | bytes[i + 6],
        };
      }
      if (len <= 0) break;
      i += 2 + len;
    }
  }
  if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const kind = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (kind === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (kind === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return {
        width: (bytes[26] | (bytes[27] << 8)) & 0x3fff,
        height: (bytes[28] | (bytes[29] << 8)) & 0x3fff,
      };
    }
    if (kind === "VP8L" && bytes[20] === 0x2f) {
      const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  return { width: 0, height: 0 };
}

export function imageSizeOfEntry(entry) {
  const w = Number(entry?.width) || 0;
  const h = Number(entry?.height) || 0;
  if (w > 0 && h > 0) return { width: w, height: h };
  return imageSizeOfBytes(bytesOfResourceEntry(entry));
}

function isImagePath(path) {
  return IMAGE_RE.test(path);
}

export function resolutionDirsOfEntries(entries = []) {
  const dirs = new Set();
  for (const entry of entries) {
    const full = normAssetPath(entry?.path || entry?.name);
    const m = /^(watchface_\d+x\d+)\//.exec(full);
    if (m) dirs.add(m[1]);
  }
  return [...dirs].sort();
}

export function resolveSourceDir({design, entries = [], sourceDir} = {}) {
  const explicit = normAssetPath(sourceDir || "").replace(/\/+$/, "");
  if (explicit) return explicit;
  const meta = normAssetPath(design?.importMeta?.sourceDir || design?.importMeta?.sourceConfig?.dir || "").replace(/\/+$/, "");
  if (meta) return meta;
  const screen = Number(design?.importMeta?.sourceConfig?.screen || design?.importMeta?.sourceScreen) || 0;
  if (screen > 0) {
    const wanted = `watchface_${screen}x${screen}`;
    if (resolutionDirsOfEntries(entries).includes(wanted)) return wanted;
  }
  const dirs = resolutionDirsOfEntries(entries);
  if (dirs.length === 1) return dirs[0];
  return "";
}

/**
 * 解析单个引用 → 条目记录。
 * 返回 { ok, entry, path, relPath, mime, ext, hash, score, reason, ambiguous, conflicts, size }
 * 评分（小者优先）：0 完整路径精确；1 源目录+相对路径；2 源目录后缀；
 * 3 去尺寸目录后的完整相对路径匹配且命中源目录；4 去尺寸目录后匹配；
 * 5 任意目录后缀匹配；6 文件名唯一匹配。
 * 同分且内容不同：有源目录优先源目录，否则按路径字典序稳定选择并标 ambiguous；
 * 绝不使用“路径最短”或“遍历先到”。
 */
export function resolveResourceEntry(entries, ref, options = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && (e.path || e.name)) : [];
  const raw = normAssetPath(ref);
  if (!raw) return { ok: false, entry: null, reason: "EMPTY_REF", conflicts: [], ambiguous: false };
  const sourceDir = normAssetPath(options.sourceDir || "").replace(/\/+$/, "");
  const base = raw.split("/").pop() || "";
  const refStripped = stripSizeDir(raw);
  const scored = [];
  list.forEach((entry, index) => {
    const full = normAssetPath(entry.path || entry.name);
    if (!full) return;
    const stripped = stripSizeDir(full);
    const underSource = sourceDir && full.startsWith(`${sourceDir}/`);
    let score = -1;
    let reason = "";
    if (full === raw) { score = 0; reason = "exact-full-path"; }
    else if (sourceDir && full === `${sourceDir}/${raw}`) { score = 1; reason = "source-dir-relative"; }
    else if (sourceDir && underSource && stripped === refStripped) { score = 2; reason = "source-dir-stripped"; }
    else if (stripped === refStripped) { score = underSource ? 2 : 4; reason = underSource ? "source-dir-stripped" : "size-stripped-path"; }
    else if (full === raw.replace(/^assets\/images\//, "") || full.endsWith(`/${raw}`)) {
      score = underSource ? 3 : 5; reason = underSource ? "source-dir-suffix" : "suffix-path";
    } else if (!raw.includes("/") && (full.split("/").pop() || "") === raw) {
      score = 6; reason = "unique-basename";
    } else if (raw.includes("/")) {
      const fullBase = full.split("/").pop() || "";
      const rawBase = raw.split("/").pop() || "";
      if (rawBase && fullBase === rawBase && isImagePath(full)) {
        score = 6; reason = "basename-fallback";
      }
    }
    if (score < 0) return;
    scored.push({ entry, index, full, stripped, score, reason, underSource });
  });
  if (!scored.length) return { ok: false, entry: null, reason: "NOT_FOUND", conflicts: [], ambiguous: false };
  let bestScore = Math.min(...scored.map((s) => s.score));
  let bucket = scored.filter((s) => s.score === bestScore);
  /* 唯一文件名规则：同名多候选时不能让“唯一 basename”这一档成立。 */
  if (bestScore === 6) {
    const names = new Set(list.map((e) => (normAssetPath(e.path || e.name).split("/").pop() || "").toLowerCase()));
    if (names.has(base.toLowerCase()) && bucket.length > 1) bestScore = 7;
  }
  if (bestScore === 7) {
    const alt = scored.filter((s) => s.score > 6);
    bucket = alt.length ? alt : bucket;
  }
  /* 同分桶排序：源目录优先 → 路径字典序（大小写敏感）→ 内容哈希，保证换遍历顺序稳定。 */
  const withHash = bucket.map((item) => ({ ...item, hash: contentHashOfEntry(item.entry) }));
  withHash.sort((a, b) => {
    if (a.underSource !== b.underSource) return a.underSource ? -1 : 1;
    if (a.full !== b.full) return a.full < b.full ? -1 : 1;
    return a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0;
  });
  const chosen = withHash[0];
  const conflicts = withHash.map((item) => ({
    path: item.full,
    hash: item.hash,
    selected: item === chosen,
  }));
  const distinct = new Set(withHash.map((item) => item.hash));
  const ambiguous = distinct.size > 1;
  const entry = chosen.entry;
  const full = chosen.full;
  const relPath = sourceDir && full.startsWith(`${sourceDir}/`) ? full.slice(sourceDir.length + 1) : full;
  return {
    ok: true,
    entry,
    path: full,
    sourcePath: String(entry.path || entry.name || ""),
    relPath,
    mime: mimeOfEntry(entry),
    ext: extOfUri(full, "png"),
    hash: chosen.hash,
    score: bestScore,
    reason: chosen.reason,
    ambiguous,
    conflicts,
    size: imageSizeOfEntry(entry),
  };
}

export function createResourceResolver(options = {}) {
  const entries = Array.isArray(options.entries) ? options.entries : [];
  const sourceDir = resolveSourceDir({ design: options.design, entries, sourceDir: options.sourceDir });
  const cache = new Map();
  const find = (ref) => {
    const key = String(ref == null ? "" : ref);
    if (!cache.has(key)) cache.set(key, resolveResourceEntry(entries, key, { sourceDir }));
    return cache.get(key);
  };
  return { entries, sourceDir, find, resolutionDirs: resolutionDirsOfEntries(entries) };
}

/* ---------------- 稳定命名（同键异图不覆盖） ---------------- */

function safeToken(value, maxLen) {
  return String(value == null ? "" : value).replace(/[^A-Za-z0-9_-]/g, "-").slice(0, maxLen);
}

/** 指标图标稳定素材名：完整 id + 类型 + 图片内容 URI 指纹，≤64 且顺序无关。 */
export function metricIconBase(layer, index, kind) {
  const id = String(layer?.id || `c${index}`);
  const safe = safeToken(id, 20) || `c${index}`;
  const k = safeToken(kind || "metric", 10) || "metric";
  /* 完整 id + 类型 + 图片 URI 一起入指纹：长 id 同前缀、同 id 亮红息蓝、同内容不同 id 都不撞。 */
  const fingerprint = stableHash(`${id}|${kind || "metric"}|${String(layer?.iconImage || "")}`).slice(0, 12);
  return `metricicon_${safe}_${k}_${fingerprint}`.slice(0, 64);
}

export function metricIconIdOf(layer, index, kind) {
  const ext = extOfUri(String(layer?.iconImage || ""), "png");
  return `assets/images/${metricIconBase(layer, index, kind)}.${ext}`;
}

/** 控件槽自选/源包图标稳定 key：层 id + 指标 + 图片指纹（亮/息同 id 不覆盖）。 */
export function slotIconKey(layer, metric, imageUri, index) {
  const id = String(layer?.id || `slot${index == null ? 0 : index}`);
  const safe = safeToken(id, 24) || `slot${index == null ? 0 : index}`;
  const m = safeToken(metric || "slot", 16) || "slot";
  const fingerprint = contentHashOf(String(imageUri || "")).slice(0, 10);
  return `sloticons:${safe}:${m}:${fingerprint}`;
}

export function slotIconComponentRef(layer, index, metric, imageUri) {
  const raw = `sloticons:${String(layer?.id || index)}:${metric}`;
  const hashed = slotIconKey(layer, metric, imageUri, index);
  return hashed || raw;
}

/**
 * 批量投影：同键同图共享同一名字；同键异图全部改名为 `<id>__<hash8>`
 * （不依赖遍历顺序，不出现先写胜/后写覆盖）。返回 Map(原 key -> 新 id 列表)。
 */
export function projectAssetItems(items = []) {
  const groups = new Map();
  for (const item of items) {
    const id = String(item?.id || "").trim();
    if (!id) continue;
    const hash = item?.bytes instanceof Uint8Array
      ? stableHash(item.bytes)
      : contentHashOf(item?.uri != null ? item.uri : item?.dataUrl);
    const key = `${id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...item, id, hash });
  }
  const out = [];
  const renames = new Map();
  for (const [id, list] of groups) {
    const distinct = new Set(list.map((i) => i.hash));
    for (const item of list) {
      let projected = id;
      if (distinct.size > 1) projected = `${id}__${item.hash.slice(0, 8)}`;
      if (!renames.has(id)) renames.set(id, new Set());
      renames.get(id).add(projected);
      out.push({ ...item, id: projected });
    }
  }
  return { items: out, renames };
}