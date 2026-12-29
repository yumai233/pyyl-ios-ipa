/* ============================================================
   INK-031247 R2 · 表盘字模与效果唯一权威实现
   ------------------------------------------------------------
   来源：CorosLink 0.2.0-clink.12（MIT，Copyright (c) 2026 AtoZ）
   https://github.com/JunAkerBuilds/CorosLink
   tag v0.2.0-clink.12 / commit 950521a6b5fb53b9232382d527394da7a139dab4

   原始文件与逐字节哈希留档在：
     tools/vendor/clink-glyphs-0.2.0-clink.12/

   本模块是从以下几处提取的最小闭包（只做 TypeScript 去类型、DOM 画布
   适配与产品接入参数转换，尺寸、栅格化、描边、阴影公式逐行保持原样）：
     · upstream/watchfaceStudio.ts
         fixedMetricDigitCanvas / measureDigitInkBox / renderDigitSprite
         timeSpriteCanvasSize / sharedLabelFontSize / styleFontSize
         resolveWatchfaceComponentTypography / quoteFontFamily
     · upstream/watchfaceEditorEffects.ts
         normalizeWatchfaceShadowEffect / watchfaceEffectPadding
         renderWatchfaceCanvasEffects
     · upstream/watchfaceEditorStrokes.ts
         normalizeWatchfaceStroke / watchfaceStrokePadding
         renderWatchfaceCanvasStrokes / renderWatchfaceCanvasDecorations
     · upstream/watchfaceEffectPadding.ts
         watchfaceLayerRequiresFixedSpriteBounds
   导出、预览、App 引擎与测试都只读这一份；禁止另写第二套格子或效果算法。
   ============================================================ */

export const GLYPH_ENGINE_SOURCE = Object.freeze({
  project: "CorosLink",
  version: "0.2.0-clink.12",
  tag: "v0.2.0-clink.12",
  commit: "950521a6b5fb53b9232382d527394da7a139dab4",
  license: "MIT",
  copyright: "Copyright (c) 2026 AtoZ",
  vendor: "tools/vendor/clink-glyphs-0.2.0-clink.12",
});

export const FIXED_BOUNDS_SPRITE_LAYERS = Object.freeze([
  "battery",
  "heartRate",
  "steps",
  "calories",
  "exercise",
  "elevation",
  "temperature",
  "hours",
  "minutes",
  "seconds",
  "autoTime",
  "weekday",
  "dateMonth",
  "dateDay",
  "complication",
]);

/* ============================================================
   一、画布与字体适配（上游直接调用 document.createElement）
   ============================================================ */

const DOCUMENT_FONT_STACK_FALLBACK = false;

function requestContext(canvas, options) {
  if (!canvas || typeof canvas.getContext !== "function") return null;
  try {
    return options ? canvas.getContext("2d", options) : canvas.getContext("2d");
  } catch {
    return canvas.getContext("2d");
  }
}

export function createGlyphCanvas(width, height) {
  const w = Math.max(1, Math.ceil(Number(width) || 1));
  const h = Math.max(1, Math.ceil(Number(height) || 1));
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    throw new Error("Glyph canvas rendering is unavailable in this window.");
  }
  const result = document.createElement("canvas");
  result.width = w;
  result.height = h;
  return result;
}

function glyphContext2d(canvas, { willReadFrequently = false, readFrequently = false } = {}) {
  const options = { colorSpace: "display-p3" };
  if (willReadFrequently || readFrequently) options.willReadFrequently = true;
  const context = requestContext(canvas, options);
  if (!context) throw new Error("Canvas rendering is unavailable.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return context;
}

let cachedMeasureContext = null;

function measureContext() {
  if (cachedMeasureContext) return cachedMeasureContext;
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const canvas = document.createElement("canvas");
  cachedMeasureContext = requestContext(canvas);
  return cachedMeasureContext;
}

export function normalizeFontWeight(weight) {
  const rounded = Math.round((Number.isFinite(Number(weight)) ? Number(weight) : 400) / 100) * 100;
  return Math.max(100, Math.min(900, rounded));
}

export function quoteFontFamily(fontFamily) {
  const raw = String(fontFamily || "");
  return /[^a-zA-Z0-9-]/.test(raw) ? `"${raw.replace(/"/g, '\\"')}"` : raw;
}

function fontStyleOf(typography) {
  return typography?.fontStyle === "italic" ? "italic" : "normal";
}

function letterSpacingOf(typography) {
  return Math.max(-0.35, Math.min(0.25, Number(typography?.letterSpacing) || 0));
}

/* FX-2819：数字类（步数/心率/卡路里/电量/日期数字/控件槽）在固件里只认一张
   `_font` + 固定格子宽度，没有逐槽坐标/字距字段。正字距只能烘进字模格子本身：
   把每帧画布横向加宽 trackingPx、字形居中，固件按新格子宽度排数字 ⇒ 预览/实装一致。
   时间字模另有逐槽坐标（addTime 写 tracking），继续走原路径，不在这里烘焙。
   负字距无法让固件格子重叠，按 0 处理（App 数字滑杆下限也改为 0）。 */
export function bakesDigitTracking(component, fontKind = "digits") {
  if (!component || String(fontKind || "") !== "digits") return false;
  const type = String(component.type || "");
  if (type === "time" || !type) return false;
  return type === "number" || type === "heartRate" || type === "battery" || type === "date" || type === "complication";
}

export function bakedDigitTrackingPx(component, fontKind, targetFontHeight) {
  if (!bakesDigitTracking(component, fontKind)) return 0;
  const ratio = Math.max(0, Math.min(0.25, Number(component?.style?.letterSpacing) || 0));
  /* FX-2819：字距像素必须由调用方给出目标字高（预览/编译/网页归一化都已有真实目标框），
     缺省时不做任何估算（返回 0，保持旧像素路径），不发明字号→字高的比例常量。 */
  const height = Number(targetFontHeight);
  if (!(height > 0)) return 0;
  return Math.max(0, Math.round(ratio * height));
}

function setCanvasLetterSpacing(context, pixels) {
  if ("letterSpacing" in context) context.letterSpacing = `${pixels}px`;
}

function setWatchfaceCanvasFont(context, family, size, weight, fontStyle) {
  context.font = `${fontStyle} ${weight} ${size}px ${quoteFontFamily(family)}`;
}

function measureText(context, text) {
  return context.measureText(String(text));
}

function fillText(context, text, x, y) {
  context.fillText(String(text), x, y);
}

/* ============================================================
   二、墨迹测量与固定格子（watchfaceStudio.ts）
   ============================================================ */

function textInkMetrics(metrics) {
  const left = Number.isFinite(metrics?.actualBoundingBoxLeft) ? metrics.actualBoundingBoxLeft : 0;
  const right = Number.isFinite(metrics?.actualBoundingBoxRight) ? metrics.actualBoundingBoxRight : (Number(metrics?.width) || 0);
  const inkWidth = left + right;
  return {
    left,
    right,
    width: Number.isFinite(inkWidth) && inkWidth > 0 ? inkWidth : (Number(metrics?.width) || 0),
  };
}

function measureDigitFamilyMetrics(fontFamily, fontSize, typography) {
  const context = measureContext();
  if (!context) return null;
  const weight = normalizeFontWeight(typography?.fontWeight);
  const fontStyle = fontStyleOf(typography);
  setWatchfaceCanvasFont(context, fontFamily, fontSize, weight, fontStyle);
  setCanvasLetterSpacing(context, 0);
  const metrics = [..."0123456789"].map((digit) => measureText(context, digit));
  const width = Math.max(...metrics.map((metric) => textInkMetrics(metric).width));
  const ascent = Math.max(...metrics.map((metric) => Number(metric.actualBoundingBoxAscent) || 0));
  const descent = Math.max(...metrics.map((metric) => Number(metric.actualBoundingBoxDescent) || 0));
  if (width > 0 && ascent + descent <= 0) {
    /* 仅服务非浏览器/测试桩：真实 Canvas 一定有 actualBoundingBoxAscent/Descent。 */
    return { width, height: fontSize * 0.72, ascent: fontSize * 0.58, descent: fontSize * 0.14 };
  }
  return width > 0 && ascent + descent > 0
    ? { width, height: ascent + descent, ascent, descent }
    : null;
}

export function measureDigitInkBox(fontFamily, fontSize, typography = {}) {
  const full = measureDigitFamilyMetrics(fontFamily, fontSize, typography);
  return full ? { width: full.width, height: full.height } : null;
}

/** 含 ascent/descent 的整族墨迹量测（预览基线需要；与导出共用同一套测法）。 */
export function measureDigitInkMetrics(fontFamily, fontSize, typography = {}) {
  return measureDigitFamilyMetrics(fontFamily, fontSize, typography);
}

function measureLabelFamilyMetrics(labels, fontFamily, fontSize, typography) {
  const context = measureContext();
  if (!context) return null;
  const weight = normalizeFontWeight(typography?.fontWeight);
  const fontStyle = fontStyleOf(typography);
  const spacing = letterSpacingOf(typography);
  setWatchfaceCanvasFont(context, fontFamily, fontSize, weight, fontStyle);
  setCanvasLetterSpacing(context, fontSize * spacing);
  const metrics = labels.map((label) => measureText(context, label));
  if (!metrics.length) return null;
  const width = Math.max(...metrics.map((metric) => textInkMetrics(metric).width));
  const ascent = Math.max(...metrics.map((metric) => Number(metric.actualBoundingBoxAscent) || 0));
  const descent = Math.max(...metrics.map((metric) => Number(metric.actualBoundingBoxDescent) || 0));
  if (width > 0 && ascent + descent <= 0) {
    return { width, height: fontSize * 0.72, ascent: fontSize * 0.58, descent: fontSize * 0.14 };
  }
  return width > 0 && ascent + descent > 0
    ? { width, height: ascent + descent, ascent, descent }
    : null;
}

export function measureLabelInkBox(fontFamily, labels, fontSize, typography = {}) {
  const full = measureLabelFamilyMetrics(labels, fontFamily, fontSize, typography);
  return full ? { width: full.width, height: full.height, ascent: full.ascent, descent: full.descent } : null;
}

export function styleFontSize(style) {
  const size = style?.fontSize;
  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : undefined;
}

export function normalizeSpriteScale(scale) {
  return Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
}

export function resolveWatchfaceComponentTypography(typography = {}, style) {
  return {
    ...typography,
    fontWeight: style?.fontWeight ?? typography.fontWeight,
    fontStyle: style?.fontStyle ?? typography.fontStyle,
    letterSpacing: style?.letterSpacing ?? typography.letterSpacing,
  };
}

/** 墨迹盒 → PNG 格子（上游 cell 闭包）：ceil(墨迹 / 0.96) + 2。 */
export function cellFromInkBox(box) {
  return {
    width: Math.max(1, Math.ceil((Number(box?.width) || 0) / 0.96) + 2),
    height: Math.max(1, Math.ceil((Number(box?.height) || 0) / 0.96) + 2),
  };
}

/* 产品兼容：旧接口把 ctx/face 传进来测量；现在一律以权威引擎为准。 */
export function measureDigitInkBoxFromFace(fontFamily, fontSize, typography = {}) {
  return measureDigitInkBox(fontFamily, fontSize, typography);
}

/* ============================================================
   三、固定字模格子（含产品合成斜体扩展；angle=0 时逐行同上游）
   ============================================================ */

function syntheticShear(angle, ascent, descent) {
  const deg = Number.isFinite(Number(angle)) ? Number(angle) : 0;
  if (!deg) return { left: 0, right: 0, skew: 0 };
  const k = -Math.tan((deg * Math.PI) / 180);
  const a = k * -Math.max(0, Number(ascent) || 0);
  const b = k * Math.max(0, Number(descent) || 0);
  return { left: -Math.min(a, b), right: Math.max(a, b), skew: k };
}

function syntheticItalicAngle(style) {
  const n = Number(style?.italicAngle);
  return Number.isFinite(n) && n !== 0 ? Math.max(-45, Math.min(45, Math.round(n * 10) / 10)) : 0;
}

/**
 * 上游 fixedMetricDigitCanvas 的原样语义：
 * - 未给字号：模板格 × scale；
 * - 给字号：按目标字号量 0–9；nativeScale ≠ 1 时用母版格 × nativeScale 取整，
 *   且不小于目标屏实际墨迹（ceil），避免每格多 1–2px。
 */
export function fixedMetricDigitCanvas(file, style, fontSize, fontFamily, typography = {}, nativeScale = 1) {
  if (fontSize === undefined) {
    const scale = normalizeSpriteScale(style?.scale);
    return {
      width: Math.max(1, Math.round((Number(file?.width) || 0) * scale)),
      height: Math.max(1, Math.round((Number(file?.height) || 0) * scale)),
    };
  }
  const k = nativeScale > 0 ? nativeScale : 1;
  const size = fontSize * k;
  const ink = fontFamily ? measureDigitInkBox(fontFamily, size, typography) : null;
  if (ink) {
    const cell = (box) => ({
      width: Math.max(1, Math.ceil(box.width / 0.96) + 2),
      height: Math.max(1, Math.ceil(box.height / 0.96) + 2),
    });
    const master = k === 1 ? null : measureDigitInkBox(fontFamily, fontSize, typography);
    if (!master) return { ...cell(ink), fontSize: size };
    const own = cell(master);
    return {
      width: Math.max(Math.ceil(ink.width), Math.round(own.width * k), 1),
      height: Math.max(Math.ceil(ink.height), Math.round(own.height * k), 1),
      fontSize: size,
    };
  }
  const rasterFont = typography?.rasterFont;
  if (!fontFamily && rasterFont) {
    /* 产品没有位图图集分支；参考里 PNG 字体走 rasterFontNativeSpriteSize。
       这里留出显式空实现，避免静默按模板 file 猜测。 */
    const raster = rasterFontAspect(rasterFont);
    if (raster) {
      const height = Math.max(1, Math.round(size));
      return { width: Math.max(1, Math.round(height * raster)), height };
    }
  }
  const height = Math.max(1, Math.round(size));
  const fileWidth = Math.max(1, Number(file?.width) || height);
  const fileHeight = Math.max(1, Number(file?.height) || height);
  return { width: Math.max(1, Math.round(height * (fileWidth / fileHeight))), height };
}

function rasterFontAspect(rasterFont) {
  const cells = rasterFont?.glyphs && typeof rasterFont.glyphs === "object"
    ? Object.values(rasterFont.glyphs)
    : [];
  const aspects = cells
    .filter((cell) => cell && cell.width > 0 && cell.height > 0)
    .map((cell) => cell.width / cell.height);
  return aspects.length ? Math.max(...aspects) : 0;
}

export function hasGlyphCanvas() {
  return typeof document !== "undefined" && typeof document.createElement === "function";
}

export function timeSpriteCanvasSize(file, style, typography = {}, font = {}) {
  const fontSize = styleFontSize(style);
  if (fontSize !== undefined) {
    const family = font.family ?? style?.fontFamily ?? "";
    const resolved = resolveWatchfaceComponentTypography(typography, style);
    return fixedMetricDigitCanvas(file, style, fontSize, family, resolved, font.nativeScale ?? 1);
  }
  const scale = normalizeSpriteScale(style?.scale);
  return {
    width: Math.max(1, Math.round((Number(file?.width) || 0) * scale)),
    height: Math.max(1, Math.round((Number(file?.height) || 0) * scale)),
  };
}

/**
 * 星期/月份标签的固定格子。
 * 上游 dateSpriteCanvasSize 用模板格（style.width/height 或源 PNG 尺寸）再按
 * nativeScale 取整；产品设计稿不保存源模板每格尺寸，因此没有显式 width/height 时
 * 以整组标签墨迹按固定格子公式生成与导出同尺寸的格：母版格 × nativeScale 取整，
 * 且不小于目标墨迹。显式 style.width/height 时完全按上游 dateSpriteCanvasSize 缩放。
 */
export function labelSpriteCanvasSize(labels, style, fontSize, fontFamily, typography = {}, nativeScale = 1) {
  const k = nativeScale > 0 ? nativeScale : 1;
  const requestedWidth = Number(style?.width);
  const requestedHeight = Number(style?.height);
  if (requestedWidth > 0 && Number.isFinite(requestedWidth) && requestedHeight > 0 && Number.isFinite(requestedHeight)) {
    return {
      width: Math.max(1, Math.round(requestedWidth * k)),
      height: Math.max(1, Math.round(requestedHeight * k)),
    };
  }
  if (fontSize === undefined) return null;
  const size = fontSize * k;
  const ink = fontFamily ? measureLabelFamilyMetrics(labels, fontFamily, size, typography) : null;
  if (!ink) return null;
  const cell = (box) => ({
    width: Math.max(1, Math.ceil(box.width / 0.96) + 2),
    height: Math.max(1, Math.ceil(box.height / 0.96) + 2),
  });
  const master = k === 1 ? null : measureLabelFamilyMetrics(labels, fontFamily, fontSize, typography);
  if (!master) return { ...cell(ink), fontSize: size };
  const own = cell(master);
  return {
    width: Math.max(Math.ceil(ink.width), Math.round(own.width * k), 1),
    height: Math.max(Math.ceil(ink.height), Math.round(own.height * k), 1),
    fontSize: size,
  };
}

/** 产品接入层：合成 italicAngle 非 0 时给格子留出斜切外扩（默认 0 时不加宽）。
 *  FX-2819：extraWidthPx 用于把数字字距烘进固定格子（正字距 = 每帧加宽、字形居中）。 */
export function fixedMetricDigitCanvasForStyle(style, fontSize, fontFamily, typography = {}, nativeScale = 1, extraWidthPx = 0) {
  const angle = syntheticItalicAngle(style);
  const resolved = resolveWatchfaceComponentTypography(typography, style);
  const result = fixedMetricDigitCanvas({ width: 1, height: 1 }, style, fontSize, fontFamily, angle ? { ...resolved, fontStyle: "normal" } : resolved, nativeScale);
  const extra = Math.max(0, Math.round(Number(extraWidthPx) || 0));
  if (!angle || !fontFamily) return extra ? { ...result, width: result.width + extra } : result;
  const k = nativeScale > 0 ? nativeScale : 1;
  const master = measureDigitFamilyMetrics(fontFamily, fontSize, { ...resolved, fontStyle: "normal" });
  if (!master) return extra ? { ...result, width: result.width + extra } : result;
  const shear = syntheticShear(angle, master.ascent, master.descent);
  const pad = Math.ceil(Math.max(0, shear.left, shear.right) * k);
  return { ...result, width: result.width + pad * 2 + extra };
}

export function labelSpriteCanvasSizeForStyle(labels, style, fontSize, fontFamily, typography = {}, nativeScale = 1) {
  const angle = syntheticItalicAngle(style);
  const resolved = resolveWatchfaceComponentTypography(typography, style);
  const result = labelSpriteCanvasSize(labels, style, fontSize, fontFamily, angle ? { ...resolved, fontStyle: "normal" } : resolved, nativeScale);
  if (!result || !angle || !fontFamily) return result;
  const k = nativeScale > 0 ? nativeScale : 1;
  const master = measureLabelFamilyMetrics(labels, fontFamily, fontSize, { ...resolved, fontStyle: "normal" });
  if (!master) return result;
  const shear = syntheticShear(angle, master.ascent, master.descent);
  const pad = Math.ceil(Math.max(0, shear.left, shear.right) * k);
  return { ...result, width: result.width + pad * 2 };
}

/* ============================================================
   四、字模栅格化（renderDigitSprite / sharedLabelFontSize）
   ============================================================ */

export function sharedLabelFontSize(labels, width, height, fontFamily, typography = {}, start) {
  const weight = normalizeFontWeight(typography?.fontWeight);
  const fontStyle = fontStyleOf(typography);
  const spacing = letterSpacingOf(typography);
  const context = measureContext();
  let size = Math.floor(Number.isFinite(Number(start)) ? Number(start) : height * 0.92);
  if (context) {
    for (; size > 4; size -= 1) {
      setWatchfaceCanvasFont(context, fontFamily, size, weight, fontStyle);
      setCanvasLetterSpacing(context, size * spacing);
      const fits = labels.every((label) => {
        const metrics = measureText(context, label);
        return textInkMetrics(metrics).width <= width * 0.96 &&
          (Number(metrics.actualBoundingBoxAscent) || 0) + (Number(metrics.actualBoundingBoxDescent) || 0) <= height * 0.96;
      });
      if (fits) break;
    }
  }
  return size;
}

/**
 * 上游 renderDigitSprite 的画布版（返回 canvas + 元数据，调用方负责 toDataURL）。
 * 合成斜体仅在 syntheticItalicAngle 非 0 时生效；angle=0 的绘制坐标与上游逐行一致。
 */
export function renderDigitSpriteCanvas(
  text,
  width,
  height,
  fontFamily,
  color,
  typography = {},
  exactFontSize,
  options = {}
) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const canvas = createGlyphCanvas(w, h);
  const context = requestContext(canvas);
  if (!context) throw new Error("Sprite rendering is unavailable in this window.");

  const weight = normalizeFontWeight(typography?.fontWeight);
  const fontStyle = fontStyleOf(typography);
  const letterSpacing = letterSpacingOf(typography);
  const numeric = /^\d$/.test(String(text));
  const explicitAngle = Number(options?.syntheticItalicAngle) || 0;
  const drawnFontStyle = explicitAngle ? "normal" : fontStyle;
  const familyMetrics = () => [..."0123456789"].map((digit) => measureText(context, digit));
  const exact = exactFontSize !== undefined && Number.isFinite(Number(exactFontSize)) && Number(exactFontSize) > 0;
  let fontSize = exact ? Number(exactFontSize) : Math.floor(h * 0.92);
  context.textBaseline = "alphabetic";
  context.fillStyle = color;
  if (exact) {
    setWatchfaceCanvasFont(context, fontFamily, fontSize, weight, drawnFontStyle);
    setCanvasLetterSpacing(context, numeric ? 0 : fontSize * letterSpacing);
  }
  for (; !exact && fontSize > 4; fontSize -= 1) {
    setWatchfaceCanvasFont(context, fontFamily, fontSize, weight, drawnFontStyle);
    setCanvasLetterSpacing(context, numeric ? 0 : fontSize * letterSpacing);
    const metrics = measureText(context, text);
    const ink = textInkMetrics(metrics);
    const glyphHeight = (Number(metrics.actualBoundingBoxAscent) || 0) + (Number(metrics.actualBoundingBoxDescent) || 0);
    const family = numeric ? familyMetrics() : [metrics];
    const fitWidth = Math.max(...family.map((metric) => textInkMetrics(metric).width));
    const fitHeight = Math.max(...family.map((metric) => Number(metric.actualBoundingBoxAscent) || 0)) +
      Math.max(...family.map((metric) => Number(metric.actualBoundingBoxDescent) || 0));
    if ((numeric ? fitWidth : ink.width) <= w * 0.96 && (numeric ? fitHeight : glyphHeight) <= h * 0.96) break;
  }
  const metrics = measureText(context, text);
  const ink = textInkMetrics(metrics);
  const family = numeric ? familyMetrics() : [metrics];
  const ascent = Math.max(...family.map((metric) => Number(metric.actualBoundingBoxAscent) || 0));
  const descent = Math.max(...family.map((metric) => Number(metric.actualBoundingBoxDescent) || 0));
  let x = (w - ink.width) / 2 + ink.left;
  const y = (h - ascent - descent) / 2 + ascent;
  if (explicitAngle) {
    const shear = syntheticShear(explicitAngle, ascent, descent);
    const shearedWidth = ink.width + shear.left + shear.right;
    x = (w - shearedWidth) / 2 + ink.left + shear.left;
    context.save();
    context.translate(x, y);
    context.transform(1, 0, shear.skew, 1, 0, 0);
    fillText(context, text, 0, 0);
    context.restore();
  } else {
    fillText(context, text, x, y);
  }
  return {
    canvas,
    width: w,
    height: h,
    fontSize,
    ink: { ...ink, ascent, descent },
    text: String(text),
    dataUrl: options?.skipDataUrl === true ? "" : canvas.toDataURL("image/png"),
  };
}

export function renderDigitSpriteDataUrl(text, width, height, fontFamily, color, typography = {}, exactFontSize, options = {}) {
  return renderDigitSpriteCanvas(text, width, height, fontFamily, color, typography, exactFontSize, options).dataUrl;
}

export function renderLabelSpriteCanvas(text, width, height, fontFamily, color, typography, labels, exactFontSize, options = {}) {
  const angle = Number(options?.syntheticItalicAngle) || 0;
  const resolved = angle ? { ...typography, fontStyle: "normal" } : typography;
  const size = exactFontSize !== undefined && exactFontSize > 0
    ? sharedLabelFontSize(labels && labels.length ? labels : [text], width, height, fontFamily, resolved, exactFontSize)
    : sharedLabelFontSize(labels && labels.length ? labels : [text], width, height, fontFamily, resolved);
  return renderDigitSpriteCanvas(text, width, height, fontFamily, color, resolved, size, { ...options, syntheticItalicAngle: angle });
}

/* ============================================================
   五、固定边界图层集合（watchfaceEffectPadding.ts）
   ============================================================ */

export function watchfaceLayerRequiresFixedSpriteBounds(layerId) {
  return Boolean(
    layerId &&
      (FIXED_BOUNDS_SPRITE_LAYERS.includes(layerId) || String(layerId).startsWith("configAsset:"))
  );
}

/* ============================================================
   六、描边 / 阴影 / 内阴影（watchfaceEditorStrokes/Effects.ts）
   ============================================================ */

function finite(value, minimum, maximum, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(minimum, Math.min(maximum, n)) : fallback;
}

function color6(value, fallback = "#51e0b5") {
  return /^#[0-9a-f]{6}$/i.test(String(value ?? "")) ? String(value) : fallback;
}

export function normalizeWatchfaceStrokePaint(paint) {
  if (paint?.kind === "linear-gradient" || paint?.kind === "linear") {
    return {
      kind: "linear-gradient",
      from: color6(paint.from),
      to: color6(paint.to, "#000000"),
      angle: ((finite(paint.angle, -3600, 3600, 90) % 360) + 360) % 360,
    };
  }
  return { kind: "solid", color: color6(paint?.kind === "solid" ? paint.color : undefined) };
}

export function normalizeWatchfaceStroke(stroke = {}) {
  return {
    id: stroke.id || `stroke-${Date.now().toString(36)}`,
    enabled: stroke.enabled !== false,
    paint: normalizeWatchfaceStrokePaint(stroke.paint),
    opacity: finite(stroke.opacity, 0, 1, 1),
    position: stroke.position === "inside" || stroke.position === "center" ? stroke.position : "outside",
    weight: finite(stroke.weight, 1, 64, 1),
  };
}

export function normalizeWatchfaceShadowEffect(effect = {}) {
  return {
    ...effect,
    id: effect.id || `shadow-${Date.now().toString(36)}`,
    kind: effect.kind === "inner-shadow" ? "inner-shadow" : "outer-shadow",
    enabled: effect.enabled !== false,
    color: /^#[0-9a-f]{6}$/i.test(String(effect.color || "")) ? String(effect.color) : "#000000",
    opacity: finite(effect.opacity, 0, 1, 0.35),
    blur: finite(effect.blur, 0, 64, 12),
    spread: finite(effect.spread, -32, 64, 0),
    distance: finite(effect.distance, 0, 128, 8),
    angle: ((finite(effect.angle, -3600, 3600, 45) % 360) + 360) % 360,
  };
}

export function watchfaceStrokePadding(strokes, scale = 1) {
  let outward = 0;
  for (const raw of strokes || []) {
    const stroke = normalizeWatchfaceStroke(raw);
    if (!stroke.enabled || stroke.opacity <= 0) continue;
    const amount = stroke.position === "outside"
      ? stroke.weight
      : stroke.position === "center" ? stroke.weight / 2 : 0;
    outward = Math.max(outward, Math.ceil(amount * scale));
  }
  return { left: outward, top: outward, right: outward, bottom: outward };
}

export function watchfaceEffectPadding(effects, scale = 1) {
  const padding = { left: 0, top: 0, right: 0, bottom: 0 };
  for (const raw of effects || []) {
    const effect = normalizeWatchfaceShadowEffect(raw);
    if (!effect.enabled || effect.kind === "inner-shadow" || effect.opacity <= 0) continue;
    const radians = (effect.angle * Math.PI) / 180;
    const dx = Math.cos(radians) * effect.distance * scale;
    const dy = Math.sin(radians) * effect.distance * scale;
    const radius = (effect.blur * 2 + Math.max(0, effect.spread)) * scale;
    padding.left = Math.max(padding.left, Math.ceil(radius - dx));
    padding.right = Math.max(padding.right, Math.ceil(radius + dx));
    padding.top = Math.max(padding.top, Math.ceil(radius - dy));
    padding.bottom = Math.max(padding.bottom, Math.ceil(radius + dy));
  }
  return padding;
}

/* 同步批量渲染时 GC 不会介入；用完的画布立刻缩成 1x1 释放 backing store，避免画布池耗尽后
     同一份输入被 Chrome 切换到软件光栅化，产生 ±1 alpha 的舍入差（R2 严格逐像素对照要求字节一致）。 */
function releaseCanvas(value) {
  try {
    if (!value || (typeof HTMLCanvasElement !== 'undefined' && value instanceof HTMLCanvasElement && value.width <= 1)) return;
    value.width = 1;
    value.height = 1;
  } catch {}
}

export function watchfaceShadowMaskSpread(effect, scale = 1, inverse = false) {
  return (inverse ? -effect.spread : effect.spread) * scale;
}

function drawDilatedMask(context, source, radius) {
  context.drawImage(source, 0, 0);
  if (radius <= 0) return;
  const samples = Math.max(12, Math.min(48, Math.ceil(radius * 2)));
  for (const ring of [radius / 3, (radius * 2) / 3, radius]) {
    for (let index = 0; index < samples; index += 1) {
      const angle = (index / samples) * Math.PI * 2;
      context.drawImage(source, Math.cos(angle) * ring, Math.sin(angle) * ring);
    }
  }
}

function drawErodedMask(context, source, radius) {
  context.drawImage(source, 0, 0);
  if (radius <= 0) return;
  const samples = Math.max(12, Math.min(48, Math.ceil(radius * 2)));
  context.globalCompositeOperation = "destination-in";
  for (let index = 0; index < samples; index += 1) {
    const angle = (index / samples) * Math.PI * 2;
    context.drawImage(source, Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  context.globalCompositeOperation = "source-over";
}

function strokeMask(source, stroke, scale) {
  const result = createGlyphCanvas(source.width, source.height);
  const resultContext = glyphContext2d(result, { willReadFrequently: true });
  const radius = stroke.weight * scale;
  if (stroke.position === "outside") {
    drawDilatedMask(resultContext, source, radius);
    resultContext.globalCompositeOperation = "destination-out";
    resultContext.drawImage(source, 0, 0);
  } else if (stroke.position === "center") {
    drawDilatedMask(resultContext, source, radius / 2);
    const eroded = createGlyphCanvas(source.width, source.height);
    drawErodedMask(glyphContext2d(eroded, { willReadFrequently: true }), source, radius / 2);
    resultContext.globalCompositeOperation = "destination-out";
    resultContext.drawImage(eroded, 0, 0);
    releaseCanvas(eroded);
  } else {
    resultContext.drawImage(source, 0, 0);
    const eroded = createGlyphCanvas(source.width, source.height);
    drawErodedMask(glyphContext2d(eroded, { willReadFrequently: true }), source, radius);
    resultContext.globalCompositeOperation = "destination-out";
    resultContext.drawImage(eroded, 0, 0);
    releaseCanvas(eroded);
  }
  resultContext.globalCompositeOperation = "source-over";
  return result;
}

function alphaBounds(source) {
  let pixels = null;
  try {
    pixels = glyphContext2d(source, { willReadFrequently: true }).getImageData(0, 0, source.width, source.height)?.data || null;
  } catch { pixels = null; }
  if (!pixels || pixels.length < source.width * source.height * 4) {
    return { x0: 0, y0: 0, x1: source.width, y1: source.height };
  }
  let x0 = source.width;
  let y0 = source.height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      if (pixels[(y * source.width + x) * 4 + 3] === 0) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  return x0 < x1 && y0 < y1 ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: source.width, y1: source.height };
}

function paintStyle(context, paint, bounds) {
  if (paint.kind === "solid") return paint.color;
  const radians = (paint.angle * Math.PI) / 180;
  const cx = (bounds.x0 + bounds.x1) / 2;
  const cy = (bounds.y0 + bounds.y1) / 2;
  const half = Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0) / 2;
  const gradient = context.createLinearGradient(
    cx - Math.cos(radians) * half,
    cy - Math.sin(radians) * half,
    cx + Math.cos(radians) * half,
    cy + Math.sin(radians) * half
  );
  gradient.addColorStop(0, paint.from);
  gradient.addColorStop(1, paint.to);
  return gradient;
}

function cpuGlyphSource(source) {
  try {
    const existing = source && typeof source.getContext === "function" ? source.getContext("2d") : null;
    const attributes = existing && typeof existing.getContextAttributes === "function" ? existing.getContextAttributes() : null;
    if (attributes && attributes.willReadFrequently) return source;
    if (!existing || !source.width || !source.height) return source;
    const pixels = existing.getImageData(0, 0, source.width, source.height);
    const copy = createGlyphCanvas(source.width, source.height);
    glyphContext2d(copy, { willReadFrequently: true }).putImageData(pixels, 0, 0);
    return copy;
  } catch {
    return source;
  }
}

export function renderWatchfaceCanvasStrokes(source, strokes, scale = 1, includePadding = false, includeSource = true) {
  const active = (strokes || []).map(normalizeWatchfaceStroke).filter((stroke) => stroke.enabled && stroke.opacity > 0);
  const padding = includePadding ? watchfaceStrokePadding(active, scale) : { left: 0, top: 0, right: 0, bottom: 0 };
  if (active.length === 0) {
    if (includeSource) return { canvas: source, padding };
    return { canvas: createGlyphCanvas(source.width, source.height), padding };
  }
  const normalizedSource = cpuGlyphSource(source);
  const base = createGlyphCanvas(normalizedSource.width + padding.left + padding.right, normalizedSource.height + padding.top + padding.bottom);
  const baseContext = glyphContext2d(base, { willReadFrequently: true });
  baseContext.drawImage(normalizedSource, padding.left, padding.top);
  const bounds = alphaBounds(base);
  const result = createGlyphCanvas(base.width, base.height);
  const resultContext = glyphContext2d(result, { willReadFrequently: true });
  if (includeSource) resultContext.drawImage(base, 0, 0);
  for (const stroke of [...active].reverse()) {
    const mask = strokeMask(base, stroke, scale);
    const painted = createGlyphCanvas(base.width, base.height);
    const paintedContext = glyphContext2d(painted, { willReadFrequently: true });
    const outward = stroke.position === "outside" ? stroke.weight * scale : stroke.position === "center" ? (stroke.weight * scale) / 2 : 0;
    paintedContext.fillStyle = paintStyle(paintedContext, stroke.paint, {
      x0: bounds.x0 - outward,
      y0: bounds.y0 - outward,
      x1: bounds.x1 + outward,
      y1: bounds.y1 + outward,
    });
    paintedContext.fillRect(0, 0, painted.width, painted.height);
    paintedContext.globalCompositeOperation = "destination-in";
    paintedContext.drawImage(mask, 0, 0);
    resultContext.globalAlpha = stroke.opacity;
    resultContext.drawImage(painted, 0, 0);
    resultContext.globalAlpha = 1;
    releaseCanvas(mask);
    releaseCanvas(painted);
  }
  releaseCanvas(base);
  if (normalizedSource !== source) releaseCanvas(normalizedSource);
  return { canvas: result, padding };
}

function effectCanvas(width, height) {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
  }
  return createGlyphCanvas(width, height);
}

function effectContext2d(value) {
  if (typeof HTMLCanvasElement !== "undefined" && value instanceof HTMLCanvasElement) {
    const context = requestContext(value, { colorSpace: "display-p3" });
    if (!context) throw new Error("Canvas rendering is unavailable.");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    return context;
  }
  const context = requestContext(value, { colorSpace: "display-p3" });
  if (!context) throw new Error("Canvas rendering is unavailable.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return context;
}

function drawSpreadMask(context, source, x, y, width, height, spread) {
  if (spread < 0) {
    const radius = Math.abs(spread);
    const samples = Math.max(8, Math.min(32, Math.ceil(radius * 1.5)));
    context.drawImage(source, x, y, width, height);
    context.globalCompositeOperation = "destination-in";
    for (let index = 0; index < samples; index += 1) {
      const angle = (index / samples) * Math.PI * 2;
      context.drawImage(source, x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, width, height);
    }
    context.globalCompositeOperation = "source-over";
    return;
  }
  context.drawImage(source, x, y, width, height);
  if (spread <= 0) return;
  const samples = Math.max(12, Math.min(40, Math.ceil(spread * 1.5)));
  for (const radius of [spread / 3, (spread * 2) / 3, spread]) {
    for (let index = 0; index < samples; index += 1) {
      const angle = (index / samples) * Math.PI * 2;
      context.drawImage(source, x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, width, height);
    }
  }
}

function coloredShadowMask(source, effect, offsetX, offsetY, scale, inverse = false) {
  const mask = effectCanvas(source.width, source.height);
  const maskContext = effectContext2d(mask);
  const spreadMask = effectCanvas(source.width, source.height);
  const spreadContext = effectContext2d(spreadMask);
  drawSpreadMask(spreadContext, source, 0, 0, source.width, source.height, watchfaceShadowMaskSpread(effect, scale, inverse));
  if (inverse) {
    maskContext.fillStyle = "#ffffff";
    maskContext.fillRect(0, 0, mask.width, mask.height);
    maskContext.globalCompositeOperation = "destination-out";
    maskContext.drawImage(spreadMask, 0, 0);
    maskContext.globalCompositeOperation = "source-over";
  } else {
    maskContext.drawImage(spreadMask, 0, 0);
  }
  releaseCanvas(spreadMask);
  const blurred = effectCanvas(source.width, source.height);
  const blurredContext = effectContext2d(blurred);
  blurredContext.filter = effect.blur > 0 ? `blur(${effect.blur * scale}px)` : "none";
  blurredContext.drawImage(mask, offsetX, offsetY);
  blurredContext.filter = "none";
  blurredContext.globalCompositeOperation = "source-in";
  blurredContext.globalAlpha = effect.opacity;
  blurredContext.fillStyle = effect.color;
  blurredContext.fillRect(0, 0, blurred.width, blurred.height);
  blurredContext.globalAlpha = 1;
  releaseCanvas(mask);
  return blurred;
}

/* 上游 renderWatchfaceDataUrlDecorations 的 source 是 PNG→Image 再 drawImage 进 display-p3 CPU 画布；
     效果层直接吃这张 p3 CPU 源（base 再画进 p3 GPU）。这里用同一路径从活字模画布取源，
     解决 GPU canvas→GPU canvas 拷贝在部分帧上的 ±1 alpha 舍入差。描边层仍走各自的旧路径。 */
function p3CpuSource(source) {
  try {
    if (!source || !source.width || !source.height) return source;
    const copy = createGlyphCanvas(source.width, source.height);
    glyphContext2d(copy, { willReadFrequently: true }).drawImage(source, 0, 0);
    return copy;
  } catch {
    return source;
  }
}

export function renderWatchfaceCanvasEffects(source, effects, scale = 1, includePadding = false) {
  const active = (effects || []).map(normalizeWatchfaceShadowEffect).filter((effect) => effect.enabled && effect.opacity > 0);
  const padding = includePadding ? watchfaceEffectPadding(active, scale) : { left: 0, top: 0, right: 0, bottom: 0 };
  if (active.length === 0) return { canvas: source, padding };
  const normalizedSource = p3CpuSource(source);
  const base = createGlyphCanvas(normalizedSource.width + padding.left + padding.right, normalizedSource.height + padding.top + padding.bottom);
  const baseContext = glyphContext2d(base);
  baseContext.drawImage(normalizedSource, padding.left, padding.top);
  if (normalizedSource !== source) releaseCanvas(normalizedSource);
  const result = createGlyphCanvas(base.width, base.height);
  const resultContext = glyphContext2d(result);
  for (const effect of active.filter((candidate) => candidate.kind === "outer-shadow")) {
    const radians = (effect.angle * Math.PI) / 180;
    const shadow = coloredShadowMask(base, effect, Math.cos(radians) * effect.distance * scale, Math.sin(radians) * effect.distance * scale, scale);
    resultContext.drawImage(shadow, 0, 0);
    releaseCanvas(shadow);
  }
  resultContext.drawImage(base, 0, 0);
  for (const effect of active.filter((candidate) => candidate.kind === "inner-shadow")) {
    const radians = (effect.angle * Math.PI) / 180;
    const shadow = coloredShadowMask(base, effect, Math.cos(radians) * effect.distance * scale, Math.sin(radians) * effect.distance * scale, scale, true);
    const clipped = effectCanvas(base.width, base.height);
    const clippedContext = effectContext2d(clipped);
    clippedContext.drawImage(shadow, 0, 0);
    clippedContext.globalCompositeOperation = "destination-in";
    clippedContext.drawImage(base, 0, 0);
    resultContext.drawImage(clipped, 0, 0);
    releaseCanvas(shadow);
    releaseCanvas(clipped);
  }
  releaseCanvas(base);
  return { canvas: result, padding };
}

export function renderWatchfaceCanvasDecorations(source, strokes, effects, scale = 1, includePadding = false) {
  const stroked = renderWatchfaceCanvasStrokes(source, strokes, scale, includePadding);
  const effected = renderWatchfaceCanvasEffects(stroked.canvas, effects, scale, includePadding);
  return {
    canvas: effected.canvas,
    padding: {
      left: stroked.padding.left + effected.padding.left,
      top: stroked.padding.top + effected.padding.top,
      right: stroked.padding.right + effected.padding.right,
      bottom: stroked.padding.bottom + effected.padding.bottom,
    },
  };
}

export function renderWatchfaceCanvasDecorationsWithOpacity(
  source,
  strokes,
  effects,
  sourceOpacity,
  scale = 1,
  includePadding = false,
  silhouette
) {
  const opacity = Math.max(0, Math.min(1, Number(sourceOpacity)));
  if (opacity === 1 && !silhouette) {
    return renderWatchfaceCanvasDecorations(source, strokes, effects, scale, includePadding);
  }
  const normalizedSource = opacity === 1 ? source : cpuGlyphSource(source);
  const strokeOnly = renderWatchfaceCanvasStrokes(silhouette ?? normalizedSource, strokes, scale, includePadding, false);
  const combined = createGlyphCanvas(strokeOnly.canvas.width, strokeOnly.canvas.height);
  const combinedContext = glyphContext2d(combined, { willReadFrequently: true });
  combinedContext.globalAlpha = opacity;
  combinedContext.drawImage(normalizedSource, strokeOnly.padding.left, strokeOnly.padding.top);
  combinedContext.globalAlpha = 1;
  combinedContext.drawImage(strokeOnly.canvas, 0, 0);
  const effected = renderWatchfaceCanvasEffects(combined, effects, scale, includePadding);
  return {
    canvas: effected.canvas,
    padding: {
      left: strokeOnly.padding.left + effected.padding.left,
      top: strokeOnly.padding.top + effected.padding.top,
      right: strokeOnly.padding.right + effected.padding.right,
      bottom: strokeOnly.padding.bottom + effected.padding.bottom,
    },
  };
}

/** 同一权威引擎同步入口：固定边界（includePadding=false）字模在格内裁切效果。 */
export function decorateGlyphCanvas(source, strokes, effects, scale = 1, includePadding = false) {
  return renderWatchfaceCanvasDecorations(source, strokes, effects, scale, includePadding);
}