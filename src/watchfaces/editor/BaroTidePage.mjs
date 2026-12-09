/* ============================================================
   FX-1352 · 图表页「气压」「潮汐」（设计驱动）——纯逻辑
   ------------------------------------------------------------
   工单原写 FX-1351，但 FX-1351 已被上一单（太阳页）占用；按协议顺延为 FX-1352。

   这两页共用一套「页素材 + 柱状图」结构，与太阳页共用 `ChartPageShared.mjs` 的
   素材规范化 / 三态 / 坐标缩放 / 颜色写法（**不复制第二套**）。

   证据（本机 7 个 official-*.zip 逐个解析，未重新下载）：
     7/7 都有 `chart_baro_icon` / `chart_baro_rect` / `chart_baro_font`、
            `chart_tide_icon` / `chart_tide_rect` / `chart_tide_font`、
            `chart_bar_mask` / `chart_bar_nodata_mask` / `chart_rect`、
            `chart_bar_width` / `chart_bar_interval` / `chart_selected_bar_color` / `chart_unselected_bar_color`；
     `chart_bg` 只有 4/7。
     参考几何（official-0e1fe2e040a0b60a · 390）：
       chart_rect={126,257,264,316}           chart_bar_width=5  chart_bar_interval=2
       chart_baro_rect={174,317,228,343}      chart_baro_icon_pos={147,317}（图标 27×27）
       chart_tide_rect={193,317,235,344}      chart_tide_icon_pos={156,317}（图标 37×27）
       chart_selected_bar_color=0xff0000      chart_unselected_bar_color=0xaaaaaa

   ⚠ 潮汐/气压数值**由手机同步**，本机算不出来；预览只画样例，不假装实时。
   ⚠ 同构模块：不出现 document / window / Buffer / fs / node:*。
   ============================================================ */
import { colorValue, normalizePageIcon, pageBox, pageIconRelativePath, pageState, pixelPoint, pixelRect } from "./ChartPageShared.mjs";
/* FX-1353：plot（柱/线）键与结构素材（背景/遮罩/无数据遮罩）共用同一套判据。 */
import {
  CHART_PLOT_ASSETS, CHART_SAMPLE_BARS, chartPlotEntries, chartReadoutEntries, plotAssetRelativePath,
} from "./ChartPlot.mjs";

/** 两页共用一份结构，只有 icon/rect/font 的键名与比例不同。 */
export const BAROTIDE_PAGES = Object.freeze([
  {
    id: "barometer", role: "baro", label: "气压页",
    iconKey: "chart_baro_icon", iconPosKey: "chart_baro_icon_pos",
    rectKey: "chart_baro_rect", fontKey: "chart_baro_font",
    value: Object.freeze({ rx: 0.3478, ry: 0.6977, rw: 0.3913, rh: 0.3023 }),
    iconPos: Object.freeze({ rx: 0.1522, ry: 0.6977 }),
    sample: "1013", sampleLabel: "1013 hPa",
  },
  {
    id: "tide", role: "tide", label: "潮汐页",
    iconKey: "chart_tide_icon", iconPosKey: "chart_tide_icon_pos",
    rectKey: "chart_tide_rect", fontKey: "chart_tide_font",
    value: Object.freeze({ rx: 0.4855, ry: 0.6977, rw: 0.3043, rh: 0.3140 }),
    iconPos: Object.freeze({ rx: 0.2174, ry: 0.6977 }),
    sample: "2", sampleLabel: "2 m（小数位由 chart_point_icon 决定，本单不写该键）",
  },
]);

/** 柱状图区域占图层框的上半部分（官方 chart_rect 不含底部读数行）。 */
const CHART_AREA_RH = 0.6977;

export const BAROTIDE_WARNING = "气压/潮汐页：数据由手机同步（预览是样例，不是实时）；柱状图背景/遮罩只来自源模板，真机翻页与观感未确认。";

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

export function baroTidePageOf(pageId) {
  return BAROTIDE_PAGES.find((page) => page.id === String(pageId || "")) || null;
}

/** 页素材：`style.chartPage.icon`；两页共用这一个字段（一个组件只属于一页）。 */
export function baroTideIcon(style) {
  return normalizePageIcon(style?.chartPage?.icon);
}

/** 设计驱动是否可用：1 张真实 PNG + 合法图层框。 */
export function baroTideReadiness(component) {
  const page = baroTidePageOf(component?.binding?.chartPage);
  const icon = baroTideIcon(component?.style);
  const box = pageBox(component);
  const missing = [];
  if (!icon) missing.push("icon");
  if (!box) missing.push("box");
  const reason = !page
    ? "不是气压/潮汐页"
    : !icon
      ? `${page.label}在这台设备上不可用：需要 1 张真实图标 PNG（${page.iconKey}），没有就不启用。`
      : !box
        ? "图表页图层框不合法"
        : "";
  return { ready: Boolean(page) && Boolean(icon) && Boolean(box), page, icon, box, missing, reason };
}

/** 母版坐标布局：柱状图区（上）+ 读数 rect / 图标锚点（下）。 */
export function baroTideLayout(box, pageId) {
  const page = baroTidePageOf(pageId) || BAROTIDE_PAGES[0];
  const b = box || { x: 0, y: 0, w: 300, h: 180 };
  const rectOf = (ratio) => ({
    x: b.x + b.w * ratio.rx,
    y: b.y + b.h * ratio.ry,
    w: b.w * ratio.rw,
    h: b.h * ratio.rh,
  });
  return {
    box: { ...b },
    chart: { x: b.x, y: b.y, w: b.w, h: b.h * CHART_AREA_RH },
    value: rectOf(page.value),
    icon: { x: b.x + b.w * page.iconPos.rx, y: b.y + b.h * page.iconPos.ry },
  };
}

/** 源模板里能拿到的柱状图素材（背景/遮罩/无数据遮罩）——**只透传，不伪造**。 */
export function templateBarAssets(templateFonts) {
  const keys = templateFonts?.chartKeys && isObj(templateFonts.chartKeys) ? templateFonts.chartKeys : null;
  if (!keys) return [];
  return ["chart_bg", "chart_pos", "chart_bar_mask", "chart_bar_mask_pos", "chart_bar_nodata_mask", "chart_bar_nodata_mask_pos"]
    .filter((key) => Object.prototype.hasOwnProperty.call(keys, key) && String(keys[key] || "").trim())
    .map((key) => [key, String(keys[key]).trim()]);
}

/**
 * 设计驱动的编译计划。
 * @param {{component:object, screen?:number, fontDir?:string, templateFonts?:object}} input
 */
export function baroTideConfigPlan({ component, screen = 800, fontDir = "", templateFonts = null } = {}) {
  const readiness = baroTideReadiness(component);
  if (!readiness.ready) {
    return { ok: false, reason: readiness.reason, entries: [], icons: [], warnings: [], missingTemplate: [], hideValue: false };
  }
  const page = readiness.page;
  const layout = baroTideLayout(readiness.box, page.id);
  const style = isObj(component?.style) ? component.style : {};
  const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
  /* FX-1353：「只画柱」= 上游的不可见读数（不删页面、柱子/背景/遮罩照写）。 */
  const hideValue = component?.binding?.hideChartValue === true;
  const source = page.id === "barometer" ? "chart_baro" : "chart_tide";
  const entries = [["chart_rect", pixelRect(layout.chart, screen, "hcenter|vcenter")]];
  if (hideValue) {
    entries.push(...chartReadoutEntries({ source, plotRect: layout.chart, screen }));
  } else {
    const relativePath = pageIconRelativePath(`baropage`, page.role);
    entries.push([page.iconKey, relativePath.replace(/\//g, "\\")]);
    entries.push([page.iconPosKey, pixelPoint(layout.icon, screen)]);
    entries.push([page.rectKey, pixelRect(layout.value, screen, "left|top")]);
    if (fontDir) entries.push([page.fontKey, fontDir]);
  }
  /* FX-1353：plot（柱宽/间隔/颜色/线宽）——与上游 nativeData.ts:391-403 同一份规则。 */
  entries.push(...chartPlotEntries({ style, screen, plotColor: style.color || "#FFFFFF" }));
  /* 结构素材：设计自带优先（PNG 随包），否则从源模板透传；两者都没有就不写（不造）。 */
  const icons = [];
  const assets = isObj(style.chartPage?.assets) ? style.chartPage.assets : {};
  const writtenAssetKeys = new Set();
  for (const def of CHART_PLOT_ASSETS) {
    const icon = normalizePageIcon(assets[def.role]);
    if (!icon) continue;
    const relativePath = plotAssetRelativePath(def.role);
    entries.push([def.key, relativePath.replace(/\//g, "\\")]);
    entries.push([def.posKey, pixelPoint(layout.chart, screen)]);
    icons.push({
      role: def.role,
      key: def.key,
      relativePath,
      value: relativePath.replace(/\//g, "\\"),
      dataUrl: icon.dataUrl,
      width: Math.max(1, Math.round(icon.width * k)),
      height: Math.max(1, Math.round(icon.height * k)),
    });
    writtenAssetKeys.add(def.key);
  }
  const templateEntries = templateBarAssets(templateFonts).filter(([key]) => !writtenAssetKeys.has(key));
  for (const [key, raw] of templateEntries) entries.push([key, raw]);
  if (!hideValue) {
    icons.push({
      role: page.role,
      key: page.iconKey,
      relativePath: pageIconRelativePath("baropage", page.role),
      value: pageIconRelativePath("baropage", page.role).replace(/\//g, "\\"),
      dataUrl: readiness.icon.dataUrl,
      width: Math.max(1, Math.round(readiness.icon.width * k)),
      height: Math.max(1, Math.round(readiness.icon.height * k)),
    });
  }
  const warnings = [
    `${component?.id || "chart"}: ${page.label}按本机设计写入 chart_rect / plot（柱宽·间隔·颜色）/ ${hideValue ? "不可见读数（只画柱）" : `${page.iconKey} / ${page.rectKey}`}；${BAROTIDE_WARNING}`,
  ];
  const missingTemplate = ["chart_bg", "chart_bar_mask", "chart_bar_nodata_mask"].filter((key) => !writtenAssetKeys.has(key) && !templateEntries.some(([entry]) => entry === key));
  if (missingTemplate.length) {
    warnings.push(`${component?.id || "chart"}: ${page.label}没有图表结构素材（${missingTemplate.join(" / ")}）—— 只能来自本机选择或源模板，本单不造；表上柱状图的观感会因此不同。`);
  }
  return { ok: true, entries, icons, warnings, missingTemplate, hideValue };
}

/** 包内图标/结构素材文件（目标布局 + 800 布局各一份，按各自分辨率缩放）。 */
export function baroTideIconFiles(design, { screen = 800 } = {}) {
  const files = [];
  const seen = new Set();
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    if (!component || component.visible === false) continue;
    const page = baroTidePageOf(component?.binding?.chartPage);
    if (!page) continue;
    const readiness = baroTideReadiness(component);
    if (!readiness.ready) continue;
    const k = Number(screen) > 0 ? Number(screen) / 800 : 1;
    const assets = isObj(component?.style?.chartPage?.assets) ? component.style.chartPage.assets : {};
    const push = (key, relativePath, icon) => {
      if (!icon || seen.has(key)) return;
      seen.add(key);
      files.push({
        key,
        relativePath,
        dataUrl: icon.dataUrl,
        width: Math.max(1, Math.round(icon.width * k)),
        height: Math.max(1, Math.round(icon.height * k)),
      });
    };
    for (const def of CHART_PLOT_ASSETS) {
      push(def.key, plotAssetRelativePath(def.role), normalizePageIcon(assets[def.role]));
    }
    if (component?.binding?.hideChartValue !== true) {
      push(page.iconKey, pageIconRelativePath("baropage", page.role), readiness.icon);
    }
  }
  return files;
}

/** 源模板是否具备这一页的必需键（图标 + 读数 rect + 页面 rect）。 */
export function templateBaroTideReady(templateFonts, pageId) {
  const page = baroTidePageOf(pageId);
  const keys = templateFonts?.chartKeys;
  if (!page || !keys || typeof keys !== "object") return false;
  const has = (key) => Object.prototype.hasOwnProperty.call(keys, key) && String(keys[key] || "").trim();
  return Boolean(has(page.iconKey) && has(page.rectKey) && has("chart_rect"));
}

/** 三态：设计素材 / 源模板（FX-1337 直通）/ 不可用。 */
export function baroTideState(component, templateFonts = null) {
  const readiness = baroTideReadiness(component);
  const page = readiness.page;
  const templateReady = Boolean(page && templateBaroTideReady(templateFonts, page.id));
  return {
    ...pageState({
      ready: readiness.ready,
      templateReady,
      missingReason: readiness.reason,
      templateReason: "跟随源模板（实验）：图标/几何来自源模板",
    }),
    readiness,
  };
}

/** 源模板直通的键（有就带，几何按 sourceScreen → 目标屏缩放）。 */
export function templateBaroTideKeys(pageId) {
  const page = baroTidePageOf(pageId);
  if (!page) return [];
  return [
    page.iconKey, page.iconPosKey, page.rectKey, page.fontKey,
    "chart_rect", "chart_bg", "chart_pos",
    "chart_bar_mask", "chart_bar_mask_pos", "chart_bar_nodata_mask", "chart_bar_nodata_mask_pos",
    "chart_bar_width", "chart_bar_interval",
    "chart_selected_bar_color", "chart_unselected_bar_color",
  ];
}

/** 预览计划：柱/线 + 图标 + 样例值；没有素材 ⇒ `{show:false}`（不画占位）。 */
export function baroTidePreviewPlan({ component, scale = 1, noData = false, barsOnly = null } = {}) {
  const readiness = baroTideReadiness(component);
  if (!readiness.ready) return { show: false, reason: readiness.reason || "缺素材" };
  const page = readiness.page;
  const layout = baroTideLayout(readiness.box, page.id);
  const k = Number(scale) > 0 ? Number(scale) : 1;
  const style = isObj(component?.style) ? component.style : {};
  const plot = isObj(style.chartPlot) ? style.chartPlot : {};
  const hideValue = barsOnly === null ? component?.binding?.hideChartValue === true : barsOnly === true;
  const assets = isObj(style.chartPage?.assets) ? style.chartPage.assets : {};
  return {
    show: true,
    pageId: page.id,
    componentId: String(component?.id || ""),
    scale: k,
    image: `baropage:${String(component?.id || "")}:${page.role}`,
    icon: {
      point: layout.icon,
      width: (readiness.icon.width || 0) * k,
      height: (readiness.icon.height || 0) * k,
    },
    value: { x: layout.value.x * k, y: layout.value.y * k, w: layout.value.w * k, h: layout.value.h * k },
    chart: { x: layout.chart.x * k, y: layout.chart.y * k, w: layout.chart.w * k, h: layout.chart.h * k },
    sample: page.sample,
    sampleLabel: page.sampleLabel,
    label: page.label,
    hideValue,
    /* FX-1353：柱/线样例（固定样例，不是真实数据）；noData = 画「无数据遮罩」。 */
    bars: CHART_SAMPLE_BARS,
    barWidth: Math.max(1, Math.round((Number(plot.barWidth) > 0 ? Number(plot.barWidth) : 8) * k)),
    barGap: Math.max(0, Math.round((Number(plot.barGap) >= 0 ? Number(plot.barGap) : 4) * k)),
    selectedColor: /^#[0-9a-f]{6}$/i.test(String(plot.selectedBarColor || "")) ? plot.selectedBarColor : (style.color || "#FF0000"),
    unselectedColor: /^#[0-9a-f]{6}$/i.test(String(plot.unselectedBarColor || "")) ? plot.unselectedBarColor : "#AAAAAA",
    noData,
    noDataImage: noData ? `chartplot:${String(component?.id || "")}:noDataMask` : "",
    assets: Object.fromEntries(CHART_PLOT_ASSETS
      .filter((def) => normalizePageIcon(assets[def.role]))
      .map((def) => [def.role, `chartplot:${String(component?.id || "")}:${def.role}`])),
    hasNoDataMask: Boolean(normalizePageIcon(assets.noDataMask)),
  };
}
