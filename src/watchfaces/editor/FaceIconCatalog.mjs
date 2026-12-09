/* ============================================================
   FaceIconCatalog —— 表盘图标目录（内置 Material + 开源图标）
   ------------------------------------------------------------
   FX-1233 的 Material Symbols 子集仍在 FaceIconLibrary.mjs（自动生成）；
   FX-1387 起把开源图标并入同一个目录；FX-1392 增加「运行时注册」：
   大规模图标不随首屏加载，只在使用 / 打开选择器时从同源分片注册进来。

   绘制数据统一为：
     { viewBox, paths: [{ d, mode: "fill"|"stroke"|"fill+stroke",
                          strokeWidth?, linecap?, linejoin?, fillRule?, alpha? }] }
   预览与烘焙都走这一份；用户数据里只存稳定 id。
   ============================================================ */
import { FACE_ICONS as BASE_ICONS } from "./FaceIconLibrary.mjs";
import { OPEN_ICONS, OPEN_ICON_SOURCES } from "./OpenIconLibrary.mjs";
/* FX-2026g（站长 2026-12-08）：「很多键压根儿没有图标」——
   蓝牙 / 勿扰这两枚默认字形内置精选里没有，从已入库的开源图标分片补进来
   （`tools/vendor/open-icons/gen-metric-glyphs.mjs`，可复跑）。 */
import { EXTRA_GLYPH_ICONS } from "./ExtraGlyphIcons.mjs";

export const FACE_ICONS = [...BASE_ICONS, ...OPEN_ICONS, ...EXTRA_GLYPH_ICONS];
const paintOfLegacy = (item) => ({
  viewBox: String(item.viewBox || "0 -960 960 960"),
  paths: [{ d: item.d, mode: "fill", fillRule: "nonzero" }],
});

export const FACE_ICON_PATHS = Object.fromEntries(
  FACE_ICONS.filter((item) => item && item.id && item.d).map((item) => [item.id, item.d]),
);
export const FACE_ICON_VIEWBOX = Object.fromEntries(
  FACE_ICONS.map((item) => [item.id, String(item.viewBox || "0 -960 960 960")]),
);
export const FACE_ICON_BY_ID = new Map(FACE_ICONS.map((item) => [item.id, item]));
export const FACE_ICON_PAINT = new Map(
  FACE_ICONS.filter((item) => item && item.id && item.d).map((item) => [item.id, paintOfLegacy(item)]),
);

/** 运行时注册一份绘制数据（来源分片 / 草稿预取）。旧 id 不被覆盖。 */
export function registerIconPaint(id, paint) {
  const key = String(id || "");
  if (!key || !paint || !Array.isArray(paint.paths) || !paint.paths.length) return false;
  if (FACE_ICON_PAINT.has(key)) return true;
  FACE_ICON_PAINT.set(key, paint);
  FACE_ICON_PATHS[key] = paint.paths.map((item) => item.d).filter(Boolean).join(" ");
  FACE_ICON_VIEWBOX[key] = String(paint.viewBox || "0 0 24 24");
  return true;
}

export function getIconPaint(id) {
  return FACE_ICON_PAINT.get(String(id || "")) || null;
}

export function hasIconPaint(id) {
  return FACE_ICON_PAINT.has(String(id || ""));
}

export { OPEN_ICONS, OPEN_ICON_SOURCES };

/* ============================================================
   P33：官方素材索引 → 图标选择器模型
   ------------------------------------------------------------
   规则（都是硬约束，别在 UI 里再写一遍）：
     · **同一机型内选**：只读 `index.screens[watch]`，同 key 不同尺寸**绝不混排**；
     · 只留图标类键（`*_icon` / `*_icon_dir`），排除背景/缩略图/弧形切口/禁止显示；
     · 每条带：配置键、尺寸、分类、用途、来源表盘、帧数、首帧（assetId+file）；
     · 切机型 = 换 watch 重新取（调用方负责发新请求），这里只做纯投影。
   ============================================================ */
export const OFFICIAL_ICON_HIDDEN_RE = /禁止显示|no_?show|forbidden/i;
export function isOfficialIconKey(key) {
  const k = String(key || "");
  if (!/_icon(_dir)?$/i.test(k)) return false;
  if (/background|thumbnail|thmb|arc_cut/i.test(k)) return false;
  if (OFFICIAL_ICON_HIDDEN_RE.test(k)) return false;
  return true;
}

/** 机型列表（供下拉）：按屏宽升序，带 keyCount/faceCount。 */
export function officialIconWatches(index) {
  return Object.values(index?.screens || {})
    .map((bucket) => ({ screen: Number(bucket?.screen) || 0, keyCount: Number(bucket?.keyCount) || 0, faceCount: Number(bucket?.faceCount) || 0 }))
    .filter((item) => item.screen > 0)
    .sort((a, b) => a.screen - b.screen);
}

/**
 * 某机型的图标条目（已过滤、已带展示字段）。
 * @param {object} index `/api/official-assets/index` 的 body
 * @param {{watch:number|string, query?:string, category?:string}} options
 */
export function officialIconEntries(index, { watch, query = "", category = "" } = {}) {
  const screen = String(Number(watch) || 0);
  const bucket = index?.screens?.[screen];
  if (!bucket) return { watch: Number(screen) || 0, entries: [], categories: [], total: 0, empty: true };
  const needle = String(query || "").trim().toLowerCase();
  const all = [];
  for (const entry of Object.values(bucket.keys || {})) {
    if (!isOfficialIconKey(entry?.key)) continue;
    const sources = Array.isArray(entry.sources) ? entry.sources.map(String) : [];
    all.push({
      assetId: String(entry.assetId || ""),
      file: String(entry.file || (entry.frameList?.[0]?.file) || "00.png"),
      key: String(entry.key || ""),
      category: String(entry.category || "other"),
      role: String(entry.role || ""),
      tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
      width: Number(entry.width) || 0,
      height: Number(entry.height) || 0,
      frames: Number(entry.frames) || 0,
      sources,
      source: sources[0] || "",
      screen: Number(bucket.screen) || 0,
    });
  }
  const categories = [...all.reduce((map, item) => map.set(item.category, (map.get(item.category) || 0) + 1), new Map()).entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count);
  const filtered = all.filter((item) => {
    if (category && item.category !== category) return false;
    if (!needle) return true;
    return `${item.key} ${item.category} ${item.role} ${item.source} ${item.width}x${item.height}`.toLowerCase().includes(needle);
  });
  return { watch: Number(screen) || 0, entries: filtered, categories, total: filtered.length, empty: all.length === 0 };
}
