/* ============================================================
   FX-1353 · 图表柱/线（plot）——纯逻辑
   ------------------------------------------------------------
   工单原写 FX-1352，但 FX-1352 已被上一单（气压/潮汐页）占用；按协议顺延为 FX-1353。

   依据：上游 `study/coroslink-src/CorosLink-0.1.68/src/watchfaces/nativeData.ts`
     · 图表 readout 的 plot 键（:391-403）：
         chart_rect / chart_bar_width / chart_bar_interval /
         chart_selected_bar_color / chart_unselected_bar_color /
         chart_curves_upper_color / chart_curves_lower_color / chart_curves_width
       宽度规则 `value===0 ? "0" : max(1, round(value*scale))`；默认 barWidth 8 / barGap 4 / lineWidth 2；
       未选中柱 #555555、下线 #555555，选中/上线默认取 plot 颜色。
     · 结构素材（:404-408）：chart_bg+chart_pos / chart_bar_mask+chart_bar_mask_pos /
       chart_bar_nodata_mask+chart_bar_nodata_mask_pos，各自独立写。
     · **数字隐藏但页面保留**（:414-440）：value 关掉时写「不可见读数」——
       `chart_<source>_rect` = plot 原点 8×4 的小矩形、`chart_<source>_font` = 空白数字帧、
       `chart_<source>_icon` = 1×1 透明图（不删页面）。
     · 页面兜底（chartReadouts.ts `chartPageFillers`）：某页只要有一个读数在场，
       就把这一页 `required` 里缺的读数补成不可见读数（真机才会翻到它）。
   本模块只放判据/键值；PNG 字节与打包由编译侧生成。

   同构模块：不出现 document / window / Buffer / fs / node:*。
   ============================================================ */
import { colorValue, pixelPoint, pixelRect } from "./ChartPageShared.mjs";

/** 上游默认值（nativeData.ts :396-402）。 */
export const CHART_PLOT_DEFAULTS = Object.freeze({
  barWidth: 8,
  barGap: 4,
  lineWidth: 2,
  unselectedBarColor: "#555555",
  lowerColor: "#555555",
});

/** 1×1 透明图（不可见图标）与空白数字帧（不可见字库）在包里的固定目录。 */
export const CHART_BLANK_ICON_FOLDER = "chart_blank";
export const CHART_BLANK_DIGITS_FOLDER = "chart_blank_digits";
export const CHART_BLANK_ICON_VALUE = `studio\\${CHART_BLANK_ICON_FOLDER}\\00.png`;
export const CHART_BLANK_DIGITS_VALUE = `studio\\${CHART_BLANK_DIGITS_FOLDER}`;
export const CHART_BLANK_DIGITS_FRAMES = 10;

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

/** 上游宽度规则：0 = 关闭这一样式；其它至少 1px，并按目标分辨率缩放。 */
export function plotWidth(value, scale = 1) {
  const n = Number(value);
  if (Number.isFinite(n) && n === 0) return "0";
  const base = Number.isFinite(n) && n > 0 ? n : CHART_PLOT_DEFAULTS.barWidth;
  return String(Math.max(1, Math.round(base * (Number(scale) > 0 ? Number(scale) : 1))));
}

/**
 * plot 的 8 个键（chart_rect 由调用方给，因为它可能来自设计几何）。
 * @param {{style?:object, screen?:number, sourceScreen?:number, plotColor?:string}} input
 *   `style.chartPlot = { barWidth, barGap, lineWidth, selectedBarColor, unselectedBarColor, upperColor, lowerColor }`
 * @returns {Array<[string,string]>}
 */
export function chartPlotEntries({ style, screen = 800, sourceScreen = null, plotColor = "#FFFFFF" } = {}) {
  const chartPage = isObj(style?.chartPage) ? style.chartPage : {};
  const plot = isObj(style?.chartPlot) ? style.chartPlot : (isObj(chartPage.plot) ? chartPage.plot : {});
  /* 兼容 FX-1352 的写法（`chartPage.barWidth / barInterval / selectedColor / unselectedColor`）。 */
  const barWidth = plot.barWidth ?? chartPage.barWidth ?? CHART_PLOT_DEFAULTS.barWidth;
  const barGap = plot.barGap ?? chartPage.barInterval ?? CHART_PLOT_DEFAULTS.barGap;
  const selectedBarColor = plot.selectedBarColor ?? chartPage.selectedColor;
  const unselectedBarColor = plot.unselectedBarColor ?? chartPage.unselectedColor;
  const base = Number(sourceScreen) > 0 ? Number(sourceScreen) : 800;
  const k = (Number(screen) > 0 ? Number(screen) : 800) / base;
  const color = (value, fallback) => colorValue(value, fallback);
  return [
    ["chart_bar_width", plotWidth(barWidth, k)],
    ["chart_bar_interval", String(Math.max(0, Math.round((Number(barGap) >= 0 ? Number(barGap) : CHART_PLOT_DEFAULTS.barGap) * k)))],
    ["chart_selected_bar_color", color(selectedBarColor, plotColor)],
    ["chart_unselected_bar_color", color(unselectedBarColor, CHART_PLOT_DEFAULTS.unselectedBarColor)],
    ["chart_curves_upper_color", color(plot.upperColor, plotColor)],
    ["chart_curves_lower_color", color(plot.lowerColor, CHART_PLOT_DEFAULTS.lowerColor)],
    ["chart_curves_width", plotWidth(plot.lineWidth ?? CHART_PLOT_DEFAULTS.lineWidth, k)],
  ];
}

/** 不可见读数：plot 原点 8×4 的小矩形（上游 `hiddenRect`）。 */
export function hiddenReadoutRect(plotRect, screen = 800, sourceScreen = null) {
  const base = Number(sourceScreen) > 0 ? Number(sourceScreen) : 800;
  const k = (Number(screen) > 0 ? Number(screen) : 800) / base;
  const x = Math.max(0, Math.round(Number(plotRect?.x) * k));
  const y = Math.max(0, Math.round(Number(plotRect?.y) * k));
  return `{${x},${y},${x + 8},${y + 4},left|vcenter}`;
}

/** 8×4 的「不可见读数」矩形，母版口径（预览/编译共用同一判据）。 */
export function tinyReadoutRect(plotRect) {
  return { x: Number(plotRect?.x) || 0, y: Number(plotRect?.y) || 0, w: 8, h: 4 };
}

/**
 * 一个读数的「显示 / 不可见」两组键。
 * @param {{source:string, plotRect:object, screen:number, sourceScreen?:number, time?:boolean, valueRect?:object, fontDir?:string}} input
 */
export function chartReadoutEntries({
  source, plotRect, screen, sourceScreen = null, time = false, valueRect = null, fontDir = "",
} = {}) {
  const prefix = `chart_${String(source || "").replace(/^chart_/, "")}`;
  const entries = [];
  if (valueRect) {
    entries.push([`${prefix}_rect`, pixelRect(valueRect, screen, "left|top")]);
    if (fontDir) entries.push([`${prefix}_font`, fontDir]);
    return entries;
  }
  entries.push([`${prefix}_rect`, hiddenReadoutRect(plotRect, screen, sourceScreen)]);
  entries.push([`${prefix}_font`, CHART_BLANK_DIGITS_VALUE]);
  if (time) {
    entries.push([`${prefix}_hour_rect`, hiddenReadoutRect(plotRect, screen, sourceScreen)]);
    entries.push([`${prefix}_minute_rect`, hiddenReadoutRect(plotRect, screen, sourceScreen)]);
  }
  entries.push([`${prefix}_icon_pos`, pixelPoint(plotRect, screen)]);
  entries.push([`${prefix}_icon`, CHART_BLANK_ICON_VALUE]);
  return entries;
}

/**
 * 页面兜底（上游 chartReadouts.ts `chartPageFillers`）：返回要补成不可见读数的 source。
 * @param {Array<{id:string, sources:string[], required:string[]}>} pages
 * @param {Iterable<string>} shown 已经真实显示（有 rect+font）的 source
 */
export function chartPageFillers(pages, shown) {
  const present = new Set(shown);
  const out = [];
  for (const page of Array.isArray(pages) ? pages : []) {
    const required = Array.isArray(page?.required) ? page.required : [];
    if (!required.length) continue;
    if (!(page.sources || []).some((source) => present.has(source))) continue;
    for (const source of required) if (!present.has(source)) out.push(source);
  }
  return [...new Set(out)];
}

/** 图表结构素材（背景 / 柱遮罩 / 无数据遮罩）在 config 里的键。 */
export const CHART_PLOT_ASSETS = Object.freeze([
  { role: "background", key: "chart_bg", posKey: "chart_pos", label: "图表背景" },
  { role: "mask", key: "chart_bar_mask", posKey: "chart_bar_mask_pos", label: "柱状遮罩" },
  { role: "noDataMask", key: "chart_bar_nodata_mask", posKey: "chart_bar_nodata_mask_pos", label: "无数据遮罩" },
]);

/** 结构素材在包里的路径（`studio/chartpage-<role>/00.png`）。 */
export function plotAssetRelativePath(role) {
  const safe = String(role || "asset").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  return `studio/chartpage-${safe}/00.png`;
}

/** 预览用的样例柱高（0–1，7 根；**固定样例**，不是任何人的真实数据）。 */
export const CHART_SAMPLE_BARS = Object.freeze([0.35, 0.62, 0.48, 0.81, 0.55, 0.72, 0.44]);

/** 样例折线点（与 CHART_SAMPLE_BARS 对应）。 */
export const CHART_SAMPLE_LINE = CHART_SAMPLE_BARS;
