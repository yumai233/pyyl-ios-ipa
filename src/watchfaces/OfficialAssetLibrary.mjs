/* ============================================================
   FX-1244 — 本机官方资产库（本地构建，不依赖托管 URL）
   ------------------------------------------------------------
   为什么要有这个模块：
     Link 能“全面移植”不是因为它自带官方素材，而是它有一条资产库管线：
     `corosOfficialAssetService.ts` 从第三方托管地址下载 official-faces 资产，
     或用账号下载官方表盘后本地构建（`buildOfficialAssetLibrary`）。
     我们不能把官方文件塞进仓库，也不能依赖外站；这里只从**用户本机已有归档**
     抽取位图集，缓存到 dataDir，提供只读索引/文件给编辑器。

   边界：
     · 只读本地 ZIP（library/archives/downloads/discovery-library），不联网；
     · 缓存只写 dataDir/official-asset-library，不导出、不打包进发布包；
     · 没有归档/没有资产 ⇒ 空索引，不报错；
     · 分类/索引是纯函数，可单测；构建是 Node 侧服务。
   ============================================================ */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

import { readZipEntries } from "../backup/ZipReader.mjs";
import { decodePng } from "./bincompiler/png.mjs";

export const ASSET_LIBRARY_VERSION = 1;
export const ASSET_LIBRARY_DIR = "official-asset-library";
export const ASSET_CATEGORIES = [
  "fonts", "battery", "weather", "sun-moon", "glyphs", "clock",
  "status", "health", "training", "date", "charts", "backgrounds", "fish", "other",
];

/** 与 CorosLink `classifyOfficialAsset` 同序：先命中先赢。 */
const CATEGORY_RULES = [
  ["fonts", /(^|_)font$/],
  ["battery", /(^|_)battery/],
  ["weather", /(^|_)weather/],
  ["sun-moon", /(^|_)(sunriseset|sunrise|sunset|sun_angle|moon|moonrise|moonset|tide)/],
  ["glyphs", /(^|_)(colon|negative|percent|unit|minus|degree|dgree|separator)(_|$)/],
  ["clock", /(^|_)time(_|$)/],
  ["status", /^(bluetooth|no_disturb|airplane|sleep_mode|sedentary)/],
  ["health", /^(stamina|stress|sleep|heartrate|baro|hr)/],
  ["training", /^(steps|step|calories|kcal|elevation|exercise|week|today|control)/],
  ["date", /(^|_)(english|chinese|germany|spanish|french|japanese|thai|polish|portuguese|italian|korean|russian|date)(_|$)/],
  ["charts", /(^|_)chart(_|$)/],
  ["backgrounds", /(^|_)(background|thumbnail|thmb|arc_cut)/],
  ["fish", /(^|_)fish(_|$)/],
];

/** key → 分类；未知归 other。不猜“看起来像”的语义。 */
export function classifyAssetKey(key) {
  const k = String(key || "").toLowerCase();
  for (const [category, pattern] of CATEGORY_RULES) if (pattern.test(k)) return category;
  return "other";
}

/** 稳定 id：同一 key+path **且同一份像素** 才合并。
 *  FX-1285：以前只按 key+path 合并 ⇒ 146 个表盘的 `background.png` 被压成 1 条
 *  （浏览器里只能看到一张背景，而不是每个表盘一张）。加上首帧像素哈希后：
 *  真正相同的图仍去重，不同美术各占一条。 */
export function assetIdFor(key, value, hash = "") {
  const digest = crypto.createHash("sha1").update(`${key}|${value}|${hash}`).digest("hex").slice(0, 16);
  return `asset_${digest}`;
}

/** config.txt 行 → [{key,value}]；只认 [key]=value。 */
export function parseConfigEntries(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/);
    if (m) out.push({ key: m[1].trim(), value: m[2] });
  }
  return out;
}

/** 只有“图标/字模”引用会进资产库；颜色/坐标/布局键跳过。 */
export function assetRefsFromConfig(text) {
  const refs = [];
  for (const { key, value } of parseConfigEntries(text)) {
    if (!/_(?:icon|font|icon_dir)$/.test(key)) continue;
    if (!value || value === "0" || /^0x[0-9a-f]+$/i.test(value)) continue;
    if (/[^\x20-\x7e]/.test(value)) continue;
    refs.push({ key, value: value.replace(/\\/g, "/").replace(/^\.\//, "") });
  }
  return refs;
}

/** 从 watchface_390x390 这类目录名取屏幕尺寸；取不到返回 null。 */
export function screenFromLayout(layout) {
  const m = String(layout || "").match(/watchface_(\d{3,4})x\1/);
  return m ? Number(m[1]) : null;
}

/** 读索引；没有就返回空库（不报错）。 */
export async function readOfficialAssetLibrary(dataDir) {
  const indexPath = path.join(dataDir, ASSET_LIBRARY_DIR, "index.json");
  try {
    const parsed = JSON.parse(await fsp.readFile(indexPath, "utf8"));
    if (parsed && parsed.version === ASSET_LIBRARY_VERSION && Array.isArray(parsed.assets)) return parsed;
  } catch { /* 空库 */ }
  return { version: ASSET_LIBRARY_VERSION, builtAt: null, archives: 0, assets: [] };
}

/* FX-1285：索引可能有上万条（20MB JSON）——界面必须分页，不能一次全发。
   这里只读一次盘（按 mtime 缓存），之后按分类/搜索/帧数分页切。 */
const indexCache = new Map();
let indexCacheAt = 0;

async function cachedLibrary(dataDir, { force = false } = {}) {
  const indexPath = path.join(dataDir, ASSET_LIBRARY_DIR, "index.json");
  let mtime = 0;
  try { mtime = (await fsp.stat(indexPath)).mtimeMs; } catch { /* 空库 */ }
  const key = String(dataDir);
  const hit = indexCache.get(key);
  if (!force && hit && hit.mtime === mtime && Date.now() - indexCacheAt < 60_000) return hit.value;
  const value = await readOfficialAssetLibrary(dataDir);
  indexCache.set(key, { mtime, value });
  indexCacheAt = Date.now();
  return value;
}

/** 清掉索引缓存（重建资产库后调用）。 */
export function clearAssetLibraryCache() {
  indexCache.clear();
  indexCacheAt = 0;
}

/** 分页查询（与字体库同一个口径：分类计数 + 关键词 + 帧数 + 页）。
    FX-1954（站长 2026-12-04）：`officialOnly` 只返回来源为 `official-*`（COROS 官方下载包）
    的资产 —— 官方图标列表不许出现我们自己转换 / 投稿的表盘名。 */
export async function queryOfficialAssetLibrary({
  dataDir, category = "", q = "", frames = "all", offset = 0, limit = 60, force = false, officialOnly = false,
} = {}) {
  const index = await cachedLibrary(dataDir, { force });
  const all = Array.isArray(index.assets) ? index.assets : [];
  /* FX-1954：先按来源收口，再统计分类计数 —— 计数也不许把我方表盘算进官方库。 */
  const base = officialOnly
    ? all.filter((asset) => (Array.isArray(asset.faceNames) ? asset.faceNames : []).some(isOfficialFaceName))
    : all;
  const counts = new Map();
  for (const asset of base) counts.set(asset.category, (counts.get(asset.category) || 0) + 1);
  const needle = String(q || "").trim().toLowerCase();
  const wanted = String(category || "").trim();
  const filtered = base.filter((asset) => {
    if (wanted && asset.category !== wanted) return false;
    if (frames === "single" && (asset.frames || []).length !== 1) return false;
    if (frames === "multi" && (asset.frames || []).length <= 1) return false;
    if (!needle) return true;
    const faces = Array.isArray(asset.faceNames) ? asset.faceNames : [];
    return `${asset.key} ${asset.value} ${asset.category} ${faces.slice(0, 3).join(" ")}`.toLowerCase().includes(needle);
  });
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const lim = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)));
  const page = filtered.slice(off, off + lim).map((asset) => {
    /* FX-1954：只保留官方来源名 —— 同一份字节可能也被我们自己的包引用过。 */
    const faces = (Array.isArray(asset.faceNames) ? asset.faceNames : [])
      .filter((name) => !officialOnly || isOfficialFaceName(name));
    return {
      id: asset.id,
      key: asset.key,
      value: asset.value,
      category: asset.category,
      frames: asset.frames,
      width: asset.width,
      height: asset.height,
      face: faces[0] || "",
      faceCount: faces.length,
      screens: asset.screens || [],
    };
  });
  return {
    ok: true,
    builtAt: index.builtAt || null,
    archives: index.archives || 0,
    total: filtered.length,
    offset: off,
    limit: lim,
    hasMore: off + page.length < filtered.length,
    categories: ASSET_CATEGORIES
      .filter((id) => counts.get(id))
      .map((id) => ({ id, count: counts.get(id) })),
    allCount: all.length,
    assets: page,
  };
}

/* FX-1386：指标图标（不是背景/缩略图/裁切图）。图标库与图标包共用这一条判据。 */
export const ICON_KEY_RE = /_icon(_dir)?$/i;
/** FX-1395：CorosLink 来源里「禁止显示xxx」是**隐藏槽位的命名技巧**，不是可展示图标
 *  （官方样例 27 个归档把 time_second_* 改名成 time_禁止显示second_* 来隐藏秒，
 *   battery_/control_/date_ 同样写法；见 docs/EVIDENCE-FX1235.md）。
 *  本机图标包实测 877 条里混进 108 条这类键（9 类：colon/elevation/floor/hr/kcal/
 *   negative_sign/step/sunrise/sunset），它们只是变体名，选了也不是图标。
 *  站长要求「来源完全与 Link 一致」⇒ 整类剔除，不留给站长看着疑惑。 */
export const HIDDEN_SLOT_KEY_RE = /禁止显示|no_?show|forbidden/i;
export function isIconAssetKey(key) {
  const k = String(key || "").trim();
  if (!ICON_KEY_RE.test(k)) return false;
  if (HIDDEN_SLOT_KEY_RE.test(k)) return false;
  return !/(background|thumbnail|thmb|arc_cut)/i.test(k);
}

/* FX-1391：图标按目标分辨率排序（390 优先 390，其次 800 预览；不再混入 240/416）。 */
export function orderIconAssetsByScreen(assets, screen) {
  const want = Number(screen) || 0;
  const list = Array.isArray(assets) ? assets : [];
  if (!want) return list;
  const exact = [];
  const preview = [];
  const unknown = [];
  for (const asset of list) {
    const screens = Array.isArray(asset.screens) ? asset.screens.map(Number).filter(Number.isFinite) : [];
    if (!screens.length) unknown.push(asset);
    else if (screens.includes(want)) exact.push(asset);
    else if (screens.includes(800) && want !== 800) preview.push(asset);
  }
  return [...exact, ...preview, ...unknown];
}

/** 图标键的展示优先级：站长要一眼看到心率 / 卡路里 / 步数，而不是先看到一屏电池。 */
export const ICON_KEY_ORDER = [
  "control_hr_icon", "chart_heart_rate_icon", "control_step_icon", "chart_step_icon",
  "control_kcal_icon", "control_elevation_icon", "control_floor_icon", "control_temperature_icon",
  "control_exercise_icon", "battery_level_percent_icon", "sedentary_icon_dir", "sleep_mode_icon",
  "no_disturb_on_icon", "bluetooth_on_icon", "bluetooth_off_icon", "weather_icon_dir",
  "control_sunrise_icon", "control_sunset_icon",
];
export function iconKeyRank(key) {
  const index = ICON_KEY_ORDER.indexOf(String(key || ""));
  return index >= 0 ? index : 1000;
}
/** 图标展示分类（资产库的通用分类对 `control_hr_icon` 会落到 training，这里按语义纠正）。 */
export function iconCategoryOf(key, fallback) {
  const k = String(key || "").toLowerCase();
  if (/hr|heart/.test(k)) return "health";
  if (/kcal|step|exercise|floor|elevation|temperature|today_|week_run/.test(k)) return "training";
  if (/battery/.test(k)) return "battery";
  if (/sedentary|sleep|no_disturb|bluetooth|airplane/.test(k)) return "status";
  if (/weather|rain|snow|wind|humidity/.test(k)) return "weather";
  if (/sunrise|sunset|moon|tide/.test(k)) return "sun-moon";
  return String(fallback || "other");
}

/**
 * FX-1386：本机图标直读 —— 云端字体库能「直接加载」，是因为字体有 pack；
 * 图标没有必要先复制一份才算可用：本机已有资产索引时直接按图标键筛选返回。
 * 只读索引（`cachedLibrary` 已按 mtime 缓存），不读帧、不复制文件。
 */
export async function queryIconAssets({ dataDir, limit = 500, screen = 0, officialOnly = true } = {}) {
  const index = await cachedLibrary(dataDir);
  const all = orderIconAssetsByScreen(
    (Array.isArray(index.assets) ? index.assets : []).filter((asset) => isIconAssetKey(asset.key)
      /* FX-1954：官方图标列表只认 `official-*` 来源；我们自己转换/投稿的表盘不进这一组。 */
      && (!officialOnly || (Array.isArray(asset.faceNames) ? asset.faceNames : []).some(isOfficialFaceName))),
    screen,
  );
  /* 同 key 的像素近似项很多（919 个归档 ≈ 上万条）：按 id 去重后**按 key 轮流取一张**，
     否则第一页会全是同一个键的变体（实测电池图标能占满整页）。 */
  const seen = new Set();
  const groups = new Map();
  for (const asset of all) {
    const id = String(asset.id || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const key = String(asset.key || "");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(asset);
  }
  const keys = [...groups.keys()].sort((a, b) => iconKeyRank(a) - iconKeyRank(b) || a.localeCompare(b));
  const unique = [];
  for (let round = 0; unique.length < seen.size; round += 1) {
    let added = 0;
    for (const key of keys) {
      const item = groups.get(key)[round];
      if (!item) continue;
      unique.push(item);
      added += 1;
    }
    if (!added) break;
  }
  const lim = Math.max(1, Math.min(500, Number(limit) || 500));
  return {
    ok: true,
    builtAt: index.builtAt || null,
    total: unique.length,
    assets: unique.slice(0, lim).map((asset) => {
      const frames = Array.isArray(asset.frames) ? asset.frames : [];
      /* FX-1954：官方列表里只留官方来源名（同一份字节可能也被我们自己的包引用过）。 */
      const faces = (Array.isArray(asset.faceNames) ? asset.faceNames : [])
        .filter((name) => !officialOnly || isOfficialFaceName(name));
      return {
        id: asset.id, key: asset.key, value: asset.value,
        category: iconCategoryOf(asset.key, asset.category),
        frames, width: asset.width, height: asset.height,
        face: faces[0] || "", faceCount: faces.length, screens: asset.screens || [],
        source: "asset-library",
      };
    }),
  };
}

/** 一个 PNG 帧文件；file 是去重后的 basename。 */
function collectFrames(entries, names, layout, value) {
  const normalized = String(value || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized) return [];
  const candidates = [];
  if (/\.png$/i.test(normalized)) {
    candidates.push(`${layout}/${normalized}`, normalized);
  } else {
    candidates.push(`${layout}/${normalized}/`, `${normalized}/`);
  }
  let prefix = "";
  for (const c of candidates) {
    if (/\.png$/i.test(c)) {
      if (names.includes(c)) { prefix = c; break; }
    } else if (names.some((n) => n.startsWith(c))) { prefix = c; break; }
  }
  if (!prefix) return [];
  const single = /\.png$/i.test(prefix);
  const frames = [];
  for (const name of names) {
    if (!/\.png$/i.test(name)) continue;
    let file = "";
    if (single) {
      if (name !== prefix) continue;
      file = path.basename(name);
    } else {
      if (!name.startsWith(prefix)) continue;
      const rest = name.slice(prefix.length);
      if (!rest || rest.includes("/")) continue;
      file = rest;
    }
    const data = entries.get(name);
    if (!data || !data.length) continue;
    const img = decodePng(Buffer.from(data));
    if (!img) continue;
    frames.push({ file, width: img.width, height: img.height, data: Buffer.from(data) });
  }
  frames.sort((a, b) => a.file.localeCompare(b.file));
  return frames.slice(0, 255);
}

function archiveName(file) {
  return path.basename(file).replace(/\.(?:zip|z)$/i, "");
}

/** 处理一个归档；返回 assets（带 data，构建时写盘）。 */
export function assetsFromArchive(bytes, name = "archive") {
  let entries;
  try { entries = readZipEntries(Buffer.from(bytes)); } catch { return []; }
  const map = new Map(entries.map((e) => [String(e.name || ""), e.data]));
  const names = [...map.keys()];
  const configs = names.filter((n) => /\/config\.txt$/i.test(n) || /\/AODconfig\.txt$/i.test(n));
  const out = new Map();
  for (const cfgName of configs) {
    const layout = cfgName.slice(0, cfgName.lastIndexOf("/"));
    const text = Buffer.from(map.get(cfgName) || []).toString("utf8");
    for (const ref of assetRefsFromConfig(text)) {
      const frames = collectFrames(map, names, layout, ref.value);
      if (!frames.length) continue;
      /* FX-1285：id 带上首帧像素哈希 —— 不同表盘的同一路径背景不再互相覆盖。 */
      const hash = crypto.createHash("sha1").update(Buffer.concat(frames.map((frame) => frame.data))).digest("hex").slice(0, 16);
      const id = assetIdFor(ref.key, ref.value, hash);
      const category = classifyAssetKey(ref.key);
      const existing = out.get(id);
      const face = archiveName(name);
      if (existing) {
        existing.faceNames.add(face);
        existing.screens.add(screenFromLayout(layout));
        continue;
      }
      out.set(id, {
        id,
        key: ref.key,
        value: ref.value,
        category,
        frames,
        faceNames: new Set([face]),
        screens: new Set([screenFromLayout(layout)]),
      });
    }
  }
  return [...out.values()];
}

/** FX-1390：只把**官方来源**的归档算进官方素材库。
    为什么：以前扫 `archives` + `library` 里的所有 ZIP，连「我自己设计/转换出来的表盘」也进来了
    （实测 917 个来源里 623 个是 convert/本地稿）⇒ 官方图标库里能看到自己的图标。
    规则：只收 `.zip`，排除转换产物（名字带 convert / edited / .bak / ai.dat）和 `.z` 缓存。 */
export function isOfficialArchiveName(name) {
  const n = String(name || "").toLowerCase();
  if (!n.endsWith(".zip")) return false;
  if (/(^|[-_.])convert|edited|\.bak$|ai\.dat/.test(n)) return false;
  return true;
}

/** FX-1954（站长 2026-12-04）：「官方字库 / 官方图标只用官方来源，不要混进我们自己的表盘」。
    唯一判据：来源包名以 `official-` 开头 —— 那是 COROS 官方下载包的命名（实测 archives 里
    648 个 ZIP 有 467 个是 official-*，其余是 convert / 本地稿 / 投稿）。
    图标（资产库 / 图标包）与字库的读取都走这一条，不再各写一套前缀判断。 */
export function isOfficialFaceName(name) {
  return /^official-/i.test(String(name || "").trim());
}

function walkFiles(root, out, depth = 0) {
  if (depth > 5) return;
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(full, out, depth + 1);
    else if (e.isFile() && isOfficialArchiveName(e.name)) out.push(full);
  }
}

/** 构建索引并写缓存。返回摘要（不含每帧 data）。 */
export async function buildOfficialAssetLibrary({ dataDir, roots = [], maxArchives = 600, onProgress = null } = {}) {
  const list = [];
  for (const root of new Set(roots.filter(Boolean))) walkFiles(root, list);
  const unique = [...new Set(list)].sort((a, b) => {
    try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; }
  }).slice(0, Math.max(1, Math.min(2000, Number(maxArchives) || 600)));

  const root = path.join(dataDir, ASSET_LIBRARY_DIR);
  /* FX-1287：Windows 上目录里有正在被读的文件时 rm 会 ENOTEMPTY，重试几次再放弃。 */
  try {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 留给写入覆盖 */ }
  }
  await fsp.mkdir(path.join(root, "assets"), { recursive: true });

  /* FX-1287：边扫边写 —— 以前把所有帧字节留在内存里到最后才写，
     归档涨到 460+ 后直接把进程撑死（实测后台任务无声消失、索引没更新）。
     现在每发现一个新资产就立刻落盘，内存里只留元数据。 */
  const assets = new Map();
  let used = 0;
  let scanned = 0;
  for (const file of unique) {
    let bytes;
    try { bytes = await fsp.readFile(file); } catch { continue; }
    const found = assetsFromArchive(bytes, file);
    scanned += 1;
    if (found.length) used += 1;
    for (const asset of found) {
      const prev = assets.get(asset.id);
      if (prev) {
        for (const n of asset.faceNames) prev.faceNames.add(n);
        for (const s of asset.screens) prev.screens.add(s);
        continue;
      }
      const dir = path.join(root, "assets", asset.id);
      await fsp.mkdir(dir, { recursive: true });
      const frames = [];
      for (const frame of asset.frames) {
        await fsp.writeFile(path.join(dir, frame.file), frame.data);
        frames.push({ file: frame.file, width: frame.width, height: frame.height });
      }
      assets.set(asset.id, {
        id: asset.id,
        key: asset.key,
        value: asset.value,
        category: asset.category,
        frames,
        width: frames[0]?.width ?? 0,
        height: frames[0]?.height ?? 0,
        faceNames: asset.faceNames,
        screens: asset.screens,
      });
    }
    if (typeof onProgress === "function" && scanned % 25 === 0) {
      try { onProgress({ scanned, total: unique.length, assets: assets.size }); } catch { /* 旁路 */ }
    }
  }

  const indexAssets = [...assets.values()]
    .sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id))
    .map((asset) => ({
      id: asset.id,
      key: asset.key,
      value: asset.value,
      category: asset.category,
      frames: asset.frames,
      width: asset.width,
      height: asset.height,
      faceNames: [...asset.faceNames].sort(),
      screens: [...asset.screens].filter((n) => Number.isFinite(n)).sort((a, b) => a - b),
    }));
  const index = {
    version: ASSET_LIBRARY_VERSION,
    builtAt: new Date().toISOString(),
    archives: used,
    /** 只在本机使用；不导出、不打包进发布包，也不上传。 */
    license: "local-only: built from the user's own archives; do not redistribute or pack into published faces",
    assets: indexAssets,
  };
  await fsp.writeFile(path.join(root, "index.json"), `${JSON.stringify(index, null, 2)}\n`, "utf8");
  return {
    ok: true,
    version: index.version,
    builtAt: index.builtAt,
    archives: index.archives,
    assetCount: index.assets.length,
    categories: [...new Set(index.assets.map((a) => a.category))].sort(),
  };
}

/** 只读文件路径；调用方必须先校验 id/file（这里再兜一层）。 */
export function assetLibraryFilePath(dataDir, id, file) {
  const safeId = /^asset_[a-f0-9]{16}$/.test(String(id || "")) ? String(id) : "";
  const safeFile = /^[A-Za-z0-9._-]{1,80}\.png$/i.test(String(file || "")) ? String(file) : "";
  if (!safeId || !safeFile) return "";
  const root = path.resolve(dataDir, ASSET_LIBRARY_DIR, "assets", safeId);
  const full = path.resolve(root, safeFile);
  return full.startsWith(`${root}${path.sep}`) ? full : "";
}
