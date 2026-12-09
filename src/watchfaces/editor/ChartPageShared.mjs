/* ============================================================
   FX-1352 · 图表页共用件（太阳页 / 气压页 / 潮汐页）
   ------------------------------------------------------------
   工单原写 FX-1351，但 FX-1351 已被上一单（太阳页）占用；按协议顺延为 FX-1352。

   为什么单独抽出来：太阳页（FX-1351）与气压/潮汐页（本单）在**素材形状、可用性三态、
   坐标缩放、颜色写法**上是同一套东西。要求「共用页面状态/素材提取逻辑，不复制第二套」，
   所以这里放唯一的实现，`SunPage.mjs` / `BaroTidePage.mjs` 都 import 它。

   同构模块：不出现 document / window / Buffer / fs / node:*。
   ============================================================ */

export const PAGE_ICON_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i;

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clampInt = (value, min, max) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));

/** 单张页素材：`{dataUrl,width,height}`；不是 PNG / 尺寸非法 ⇒ null（不猜、不占位）。 */
export function normalizePageIcon(raw) {
  if (!isObj(raw)) return null;
  const dataUrl = String(raw.dataUrl || "");
  if (!PAGE_ICON_DATA_URL_RE.test(dataUrl)) return null;
  const width = clampInt(raw.width, 1, 4096);
  const height = clampInt(raw.height, 1, 4096);
  if (!width || !height) return null;
  return { dataUrl, width, height };
}

/** 图层框：四个有限数字且 w/h > 0，否则 null。 */
export function pageBox(component) {
  const box = component?.box;
  if (!box) return null;
  const values = [box.x, box.y, box.w, box.h].map((value) => Number(value));
  if (!values.every((value) => Number.isFinite(value))) return null;
  const [x, y, w, h] = values;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/**
 * 三态：设计素材齐全 = `design`；不齐但有源模板 = `template`；否则 `blocked`。
 * 两条路**互不覆盖**（设计优先），调用方据此决定编译走哪条。
 */
export function pageState({ ready, templateReady = false, missingReason = "", templateReason = "" } = {}) {
  if (ready) return { state: "design", reason: "" };
  if (templateReady) return { state: "template", reason: templateReason };
  return { state: "blocked", reason: missingReason };
}

/** 包内路径：`studio/<prefix>-<role>/00.png`（config 里写反斜杠）。 */
export function pageIconRelativePath(prefix, role) {
  const safePrefix = String(prefix || "chartpage").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  const safeRole = String(role || "icon").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  return `studio/${safePrefix}-${safeRole}/00.png`;
}

/** 母版坐标 → 目标屏 rect 文本（`{x0,y0,x1,y1,flags}`，官方 config 的写法）。 */
export function pixelRect(rect, screen, flags = "left|top") {
  const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
  const fmt = (value) => Math.max(0, Math.round(Number(value) * k));
  return `{${fmt(rect.x)},${fmt(rect.y)},${fmt(rect.x + rect.w)},${fmt(rect.y + rect.h)},${flags}}`;
}

/** 母版坐标 → 目标屏 pos 文本（`{x,y}`）。 */
export function pixelPoint(point, screen) {
  const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
  return `{${Math.max(0, Math.round(Number(point.x) * k))},${Math.max(0, Math.round(Number(point.y) * k))}}`;
}

/** 颜色写法：官方 config 用 `0xRRGGBB`（与编译器 `hex6` 同一条口径）。 */
export function colorValue(value, fallback) {
  const text = /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : fallback;
  return `0x${String(text).slice(1).toUpperCase()}`;
}
