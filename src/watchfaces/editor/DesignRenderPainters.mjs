/* ============================================================
   R03 · 组件绘制分派（按 type 的唯一一张表）
   ------------------------------------------------------------
   R03 §2.2 的原话：「**新加组件只改这里一处**（配合 R02 的注册表）」。
   ⇒ 本文件是唯一的分派点：键必须与 `DESIGN_COMPONENT_TYPES` **一一对应**，
     这条由 `test/fx751-design-render.test.mjs` 钉住（少一个 = 画不出，多一个 = 画个不存在的组件）。
   `docs/adding-a-component.md` 的第 ③ 步现在是有牙的：登记类型却没在这里加绘制 ⇒ 判据红。

   每个绘制函数的合同（R03 §6.2 要的 dump 靠它）：
     paint(ctx, info) → { paint: {x,y,w,h} }   // **画布像素**；主入口统一换算回 800 母版
                     → { paint:…, skipped: "原因" }
   info 由主入口给：`{ component, boxPx, scale, style, binding, value, face, assets, warnings, fontAvailable }`。

   为什么不抄 `drawSpritePreservingCore`（R03 §1 第 3 条）：
   它的存在理由写在原文注释里（`watchfaceGlyphLayout.ts:13-21`）——
   "the AOD cleanup keeps only opaque pixels as a stroke's core, so a resized thin outline broke apart on the watch"。
   那次 AOD 清理属 R15，本轮预览里没有它，就没有要补偿的对象；
   而它每次绘制都要对目标区域做 `getImageData` 全扫描（:41-46），正是宪法 §六 点名的手机禁地。
   决策与代价记在 docs/R03-STATUS.md。
   ============================================================ */

import { hexToRgba, isHexColor } from "./DesignRenderColor.mjs";
import { faceFromStyle, fontString, layoutText, drawLayout, shearOffsets, TEXT_ALIGNS, DEFAULT_FONT_FAMILY } from "./DesignRenderText.mjs";
/* FX-1177：格子几何的唯一真源（与导出的 PNG 帧同一份算法）。 */
import { applyFace, cellSizeFromInk, digitInkBox, fillTextSheared, inkCenteredOrigin, labelInkBox } from "./GlyphGeometry.mjs";
import {
  bakedDigitTrackingPx,
  bakesDigitTracking,
  decorateGlyphCanvas,
  fixedMetricDigitCanvasForStyle,
  hasGlyphCanvas,
  labelSpriteCanvasSizeForStyle,
  measureDigitInkMetrics,
  renderDigitSpriteCanvas,
  renderLabelSpriteCanvas,
  resolveWatchfaceComponentTypography,
} from "./GlyphEngine.mjs";
import { watchfaceDateLabels } from "./WatchfaceLanguages.mjs";
import { DEFAULT_DATE_LANGUAGE } from "./DateLanguageDefaults.mjs";
import { effectPadding, hasEffects, toReferenceEffectStack, toReferenceStrokeStack } from "./DesignRenderEffects.mjs";
import { DESIGN_TYPE_DEFAULTS, DESIGN_SHAPE_KINDS, DESIGN_IMAGE_FITS, DESIGN_PROGRESS_KINDS, DESIGN_CHART_PAGES, DESIGN_CHART_SOURCES } from "./DesignComponentDefaults.mjs";
import { DEFAULT_TEXT_STYLE } from "./DesignDefaults.mjs";
import { normalizeCropRect, normalizeSkew, normalizeTint } from "./SpriteTransform.mjs";
import { drawAssetIcon, drawBatteryLevel, drawMetricIcon, drawImageCover, iconKindFor, metricIconReservesText, complicationIconChosen, slotIconStyleOf, METRIC_UNITS } from "./DesignRenderIcons.mjs";
/* FX-1363：图标槽几何（预览 / 烘焙 / 编译同一份）。 */
import { metricIconSlot, textBoxAfterIcon, clampIconScale } from "./IconSlot.mjs";
/* FX-1638（S24）：控件槽日期的语言 / 三段几何 / 样例（预览与编译同一份）。 */
import { controlDateBoxes, controlDateLanguageOf, controlDatePartsAt, controlPreviewOf } from "./ControlDate.mjs";
/* FX-1927：控件槽双值时间（运动时长 / 日出 / 日落）的时/分切分与冒号位置（预览与编译同一份）。 */
import { controlValueSplit, controlSlotParts, isControlTimeMetric, controlColonMetrics } from "./ControlValue.mjs";
/* FX-1192：官方字体的「这套字形能干什么」只有一个判据（DesignFontExport.officialKindFor），
   预览、发布、界面都读它，避免第 N 份「哪些组件能选官方字体」的清单。 */
import { officialKindFor } from "./DesignFontExport.mjs";
/* FX-1346：电量 12 帧尺寸的唯一纯函数（预览与发布共用）。 */
import { batteryFrameSizeFor } from "./BatteryIconSizing.mjs";
/* CLINK-G20：天气三风格的选择与素材读取（预览与导出同一份）。 */
import { weatherStyleOf, weatherStylePair } from "./WeatherStyles.mjs";
/* FX-1351：太阳页（设计驱动）的预览布局 —— 与编译同一份纯函数。 */
import { sunPagePreviewPlan } from "./SunPage.mjs";
/* FX-1352：气压 / 潮汐页预览布局（与太阳页共用 ChartPageShared）。 */
import { baroTidePreviewPlan } from "./BaroTidePage.mjs";
/* G34F：固件文本只按真实字模帧画（预览与编译同一份帧）。 */
import { renderFirmwareText } from "./FirmwareTextRenderer.mjs";
/* G34G：固件图标只按真实帧画（电量/状态/天气……）。 */
import { renderFirmwareIcon } from "./FirmwareIconRenderer.mjs";
/* FX-2784：预览与编译共用设备像素网格（日期月/日底部平齐不再差 1 格）。 */
import { deviceFrameRectPx, deviceFrameRectPxFromAuthoringBox, boxDeviceToAuthoring800 } from "./DeviceFrameGrid.mjs";

/** 母版 px → 画布 px（铁律 3：style 里的数字全部是母版单位）。 */const scaled = (value, fallback, scale) => ((Number.isFinite(Number(value)) ? Number(value) : fallback) * (Number.isFinite(scale) ? scale : 1));

/**
 * `contain` 的实现依据：`watchfaceStudio.ts:3519-3523`
 * "Fits a whole image, transparent padding included, into a firmware canvas
 *  with its center kept on the canvas center."
 * ⇒ 整图装进盒子、保持宽高比、中心对齐中心。**不裁切**（`cover` 要裁，固件没有这个语义）。
 */
function containRect(iw, ih, box) {
  const s = Math.min(box.w / iw, box.h / ih);
  const w = iw * s, h = ih * s;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** 颜色：合法就用，不合法退回白并报警（**不猜**成黑 —— 黑底上等于直接消失，最难查）。 */
function colorOf(style, key, warnings, fallback = "#FFFFFF") {
  const raw = style?.[key];
  if (raw === null || raw === undefined || raw === "") return null;
  if (isHexColor(raw)) return raw;
  warnings.push(`STYLE_COLOR_INVALID: ${key}="${raw}" 不是 #RRGGBB，退回 ${fallback}（FORMAT §4.2 只承认 6 位十六进制）`);
  return fallback;
}

function hexColorOf(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : "";
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  if (radius === 0) { ctx.rect(x, y, w, h); return; }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

/** 正多边形 / 星形的顶点（中心 + 半径；start=-90° 表示尖朝上）。 */
function polygonPoints(cx, cy, radius, sides, startDeg = -90) {
  const out = [];
  for (let i = 0; i < sides; i += 1) {
    const a = ((startDeg + (360 / sides) * i) * Math.PI) / 180;
    out.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return out;
}

/**
 * FX-1500（站长 2026-11-23）：形状是**烘进背景图**的，不写固件键 ⇒ 形状可以自由扩充。
 * 这里只负责「按 kind 生成一条路径」，填色 / 渐变 / 描边 / 空心由 shape() 统一处理。
 * 坐标全在画布像素（boxPx 已按 screen 缩放过）。
 */
function shapePath(ctx, kind, box, radius) {
  const { x, y, w, h } = box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const short = Math.min(w, h);
  switch (kind) {
    case "capsule": roundedRectPath(ctx, x, y, w, h, short / 2); return;
    case "circle": {
      const r = short / 2;
      if (typeof ctx.arc === "function") ctx.arc(cx, cy, r, 0, Math.PI * 2);
      else roundedRectPath(ctx, cx - r, cy - r, r * 2, r * 2, r);
      return;
    }
    case "ellipse": {
      if (typeof ctx.ellipse === "function") ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
      else roundedRectPath(ctx, x, y, w, h, short / 2);
      return;
    }
    case "triangle": {
      ctx.moveTo(cx, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      return;
    }
    case "diamond": {
      ctx.moveTo(cx, y);
      ctx.lineTo(x + w, cy);
      ctx.lineTo(cx, y + h);
      ctx.lineTo(x, cy);
      ctx.closePath();
      return;
    }
    case "pentagon":
    case "hexagon": {
      const sides = kind === "pentagon" ? 5 : 6;
      const pts = polygonPoints(cx, cy, Math.min(w, h) / 2, sides);
      pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
      ctx.closePath();
      return;
    }
    case "star": {
      const outer = Math.min(w, h) / 2;
      const inner = outer * 0.42;
      for (let i = 0; i < 10; i += 1) {
        const r = i % 2 === 0 ? outer : inner;
        const a = ((-90 + i * 36) * Math.PI) / 180;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      return;
    }
    case "ring": {
      const outer = Math.min(w, h) / 2;
      const inner = Math.max(1, outer * 0.62);
      /* 外圈顺时针、内圈逆时针 ⇒ 非零填充规则下自然挖空。 */
      if (typeof ctx.arc === "function") {
        ctx.arc(cx, cy, outer, 0, Math.PI * 2, false);
        ctx.moveTo(cx + inner, cy);
        ctx.arc(cx, cy, inner, 0, Math.PI * 2, true);
      } else {
        roundedRectPath(ctx, cx - outer, cy - outer, outer * 2, outer * 2, outer);
      }
      return;
    }
    case "semicircle": {
      if (typeof ctx.arc === "function") {
        ctx.moveTo(cx - short / 2, cy + short / 2);
        ctx.arc(cx, cy + short / 2, short / 2, Math.PI, Math.PI * 2, false);
        ctx.closePath();
      } else {
        roundedRectPath(ctx, cx - short / 2, cy, short, short / 2, short / 2);
      }
      return;
    }
    case "arrow": {
      const notch = w * 0.28;
      const mid = cy;
      ctx.moveTo(x, y + h * 0.28);
      ctx.lineTo(x + w - notch, y + h * 0.28);
      ctx.lineTo(x + w - notch, y);
      ctx.lineTo(x + w, mid);
      ctx.lineTo(x + w - notch, y + h);
      ctx.lineTo(x + w - notch, y + h * 0.72);
      ctx.lineTo(x, y + h * 0.72);
      ctx.closePath();
      return;
    }
    case "cross": {
      const t = Math.min(w, h) * 0.34;
      ctx.moveTo(x + t, y);
      ctx.lineTo(x + w - t, y);
      ctx.lineTo(x + w - t, y + t);
      ctx.lineTo(x + w, y + t);
      ctx.lineTo(x + w, y + h - t);
      ctx.lineTo(x + w - t, y + h - t);
      ctx.lineTo(x + w - t, y + h);
      ctx.lineTo(x + t, y + h);
      ctx.lineTo(x + t, y + h - t);
      ctx.lineTo(x, y + h - t);
      ctx.lineTo(x, y + t);
      ctx.lineTo(x + t, y + t);
      ctx.closePath();
      return;
    }
    default:
      roundedRectPath(ctx, x, y, w, h, radius);
  }
}

const deg2rad = (deg) => (Number(deg) * Math.PI) / 180;

/* ---------------------------------------------------------------- 文本族 ------------------------------------------------ */

/** 所有"读出一个字符串再画上去"的组件共用的一条路径（time / number / heartRate / date / text / battery）。 */
function paintTextComponent(ctx, info, text) {
  const { boxPx, scale = 1, warnings, fontAvailable, cache } = info;
  // 样式垫在 DEFAULT_TEXT_STYLE 之上：R02 给 battery/progress 的默认 style 里**没有字体字段**，
  // 一旦这些组件走文本路径就必须有兜底，否则 fontSize=0 ⇒ 静默什么都不画（实测踩到）。
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  if (text === null || text === undefined || String(text) === "") {
    return { paint: { x: boxPx.x, y: boxPx.y, w: 0, h: 0 }, skipped: "没有可显示的文本" };
  }
  const face = faceFromStyle(style);
  if (!face.fontSize) {
    warnings.push(`FONT_SIZE_INVALID: ${info.component.id} 的 fontSize=${info.style?.fontSize} 不合法，这一条不画（否则按 0px 静默消失）`);
    return { paint: { x: boxPx.x, y: boxPx.y, w: 0, h: 0 }, skipped: "fontSize 不合法" };
  }
  // ★`style.fontSize` 是**母版 px**（铁律 3），落到画布必须乘 scale。
  //   漏了这一处，416 画布上的字会比盒本身大一倍 —— 判据 ⑬「paint 落在盒内」专抓它。
  face.fontSize = face.fontSize * scale;
  if (face.fontId) {
    warnings.push(`RASTER_FONT_NOT_SUPPORTED: style.fontId="${face.fontId}" 指向位图字库，本轮不加载（字体快照与位图字库属 R15），改用 fontFamily 渲染`);
  }
  if (face.fontFamily && typeof fontAvailable === "function" && !fontAvailable(face.fontFamilyRequested || face.fontFamily)) {
    // R03 §3：「本轮遇字体缺失：明确提示，不要静默。」
    warnings.push(`FONT_UNAVAILABLE: 这台设备上没有字体族 "${face.fontFamilyRequested || face.fontFamily}"，预览用的是浏览器替补字体 ⇒ 画面与真机可能不一致（字体快照属 R15）`);
  }
  const color = colorOf(style, "color", warnings) || "#FFFFFF";
  const layout = layoutText(ctx, String(text), {
    face,
    tracking: style?.letterSpacing,
    align: TEXT_ALIGNS.includes(style?.align) ? style.align : "center",
    box: boxPx,
    warnings,
    ...(cache ? { cache } : {}),
  });
  drawLayout(ctx, layout, color, style, scale);
  // baseline / capHeight 一起交出去：它们是**与字符串无关**的量（整族量测决定），
  // R04 要靠它们判「换成 08:08 数字有没有跑位」——墨迹矩形做不到这件事。
  return { paint: { ...layout.ink }, baseline: layout.baseline, capHeight: layout.capHeight };
}

/* ------------------------------------------------------------------
   FX-1177：固件字模几何 —— **CorosLink 的格子**
   ------------------------------------------------------------------
   `fixedMetricDigitCanvas()`：格 = ceil(整族墨迹 / 0.96) + 2；
   `renderDigitSprite()`：每个字按自己的墨迹盒在格内**水平+垂直居中**。
   预览、导出 PNG、烘背景的冒号现在都读 GlyphGeometry.mjs 这一份，
   所以「编辑器里看到的」就是「表上贴出来的」。
   ------------------------------------------------------------------ */
/* FX-1520n：矩形纵向锚点（`style.alignV`）→ 行首 y。
   导入的 `left|top` / `right|bottom` 必须原样生效，画布才和表上同一处。 */
export function alignVStartY(info, cellHeight) {
  const h = Number(cellHeight) || 0;
  const box = info.boxPx || { y: 0, h: 0 };
  const a = String(info.style?.alignV || "center").toLowerCase();
  if (a === "top") return Number(box.y) || 0;
  if (a === "bottom") return (Number(box.y) || 0) + (Number(box.h) || 0) - h;
  return (Number(box.y) || 0) + ((Number(box.h) || 0) - h) / 2;
}

/** V2-11：电量 12 帧（00 充电 / 01 0% / 02…11 10%…100%）的预览帧号。 */
export function batteryFrameIndexOf(percent, charging = false) {
  if (charging === true) return 0;
  const value = Number(percent);
  const raw = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return raw >= 100 ? 11 : 1 + Math.floor(raw / 10);
}

function requestedFamilyOf(style) {
  return String(style?.fontFamily || "").trim() || DEFAULT_FONT_FAMILY;
}

function engineTypographyOf(style, face) {
  const resolved = resolveWatchfaceComponentTypography({}, style);
  return face?.italicAngle
    ? { ...resolved, fontStyle: "normal" }
    : resolved;
}

function firmwareCellLayout(ctx, info, slots, { expandItalic = true } = {}) {
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  const face = faceFromStyle(style);
  if (!face.fontSize) return null;
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  const count = Math.max(1, Number(slots) || 1);
  const colonAt = Number.isFinite(Number(info.colonAt)) ? Number(info.colonAt) : -1;
  const align = style.align === "left" ? "left" : style.align === "right" ? "right" : "center";
  /* 2026-12-27：字距与固件同一口径 —— 固件每个槽位只认整数坐标，编译端先把
     letterSpacing 乘字号后四舍五入成 px 再逐槽 round；预览以前用浮点字距直接画，
     带字距的稿子会和表上每槽差 1px。这里先取整再逐槽 round，预览=表上。
     FX-2819：数字类（控件槽/步数/心率/电量/日期数字）没有逐槽坐标，正字距烘进每帧格子宽度；
     此时 tracking=0，宽度随 cell.width 增长，预览/实装同一份。 */
  const bakeTracking = bakesDigitTracking(info.component, "digits");
  const bakedTrackingPx = bakeTracking
    ? bakedDigitTrackingPx({ ...info.component, style }, "digits", face.fontSize * scale)
    : 0;
  const trackingRaw = Math.max(-0.35, Math.min(0.25, Number(style.letterSpacing) || 0)) * face.fontSize * scale;
  const tracking = Math.round(bakeTracking ? 0 : trackingRaw);
  let canvasFace = { ...face, fontSize: face.fontSize * scale };
  let ink;
  let cell;
  let glyphFontSize = canvasFace.fontSize;
  if (hasGlyphCanvas()) {
    /* R2：与导出字库同一条权威格子 —— 母版格 × nativeScale 取整，不低于目标墨迹。 */
    cell = fixedMetricDigitCanvasForStyle(style, face.fontSize, requestedFamilyOf(style), {}, scale, bakedTrackingPx);
    const metrics = measureDigitInkMetrics(requestedFamilyOf(style), face.fontSize * scale, engineTypographyOf(style, face));
    ink = metrics || { width: 0, height: 0, ascent: 0, descent: 0 };
    glyphFontSize = Number(cell.fontSize) > 0 ? Number(cell.fontSize) : canvasFace.fontSize;
  } else {
    /* 仅 Node 假 ctx 单测路径（没有 document / 真 canvas）；浏览器与 App 永远走上面的权威实现。 */
    const legacyInk = digitInkBox(ctx, canvasFace, { expandItalic });
    cell = cellSizeFromInk(legacyInk);
    if (bakedTrackingPx > 0) cell = { ...cell, width: cell.width + bakedTrackingPx };
    ink = legacyInk;
  }
  /* FX-1312：冒号要占一条 gutter（见 colonGutter 注释），否则会压在数字接缝上。 */
  const gutter = colonAt >= 0 ? colonGutter(cell.height) : 0;
  const totalW = cell.width * count + tracking * (count - 1) + gutter;
  const startX = align === "left" ? Math.round(info.boxPx.x)
    : align === "right" ? Math.round(info.boxPx.x + info.boxPx.w - totalW)
      : Math.round(info.boxPx.x + (info.boxPx.w - totalW) / 2);
  /* 固件把 PNG 贴在整数坐标上（parsePos 也是整数）⇒ 预览也取整。
     FX-1520n：纵向锚点跟 config 的 rect 标记走（`top` / `vcenter` / `bottom`）。 */
  const startY = Math.round(alignVStartY(info, cell.height));
  const baseline = startY + (cell.height - ink.ascent - ink.descent) / 2 + ink.ascent;
  return {
    face: { ...canvasFace, fontSize: glyphFontSize },
    ink,
    cellW: cell.width,
    cellH: cell.height,
    totalW,
    startX,
    startY,
    baseline,
    scale,
    gutter,
    colonAt,
    tracking,
    slotX: (i) => Math.round(slotXAt(i, startX, cell.width, colonAt, gutter, tracking)),
  };
}

/**
 * FX-1177 / R2：星期/月份标签在表上是一张**整组共用格子**的 PNG，预览直接复用
 * 同一权威引擎（`sharedLabelFontSize` + `renderLabelSpriteCanvas` + 固定边界效果），
 * 再按 rect 的对齐贴上去——落点与导出帧逐像素同源。
 */
function paintDateLabels(ctx, info, text, kind, language) {
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  const face = faceFromStyle(style);
  if (!face.fontSize) return paintTextComponent(ctx, info, text);
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  const labels = watchfaceDateLabels(kind, String(style.labelStyle || "upper"), String(language || DEFAULT_DATE_LANGUAGE));
  const family = requestedFamilyOf(style);
  const group = labels.length ? labels : [text];
  if (!hasGlyphCanvas()) {
    const canvasFace = { ...face, fontSize: face.fontSize * scale };
    const legacyInk = labelInkBox(ctx, canvasFace, group, { expandItalic: false });
    const legacyBase = cellSizeFromInk(legacyInk);
    const alignLegacy = style.align === "left" ? "left" : style.align === "right" ? "right" : "center";
    const xPlain = alignLegacy === "left" ? info.boxPx.x
      : alignLegacy === "right" ? info.boxPx.x + info.boxPx.w - legacyBase.width
        : info.boxPx.x + (info.boxPx.w - legacyBase.width) / 2;
    const x = Math.round(xPlain);
    const y = Math.round(alignVStartY(info, legacyBase.height));
    const color = colorOf(style, "color", info.warnings) || "#FFFFFF";
    ctx.save();
    applyFace(ctx, canvasFace, { letterSpacing: canvasFace.fontSize * Math.max(-0.35, Math.min(0.25, Number(style.letterSpacing) || 0)) });
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = color;
    const origin = inkCenteredOrigin(ctx, text, legacyBase, legacyInk, canvasFace.italicAngle);
    fillTextSheared(ctx, text, x + origin.x, y + origin.y, canvasFace, { color, style, scale });
    ctx.restore();
    return { paint: { x, y, w: legacyBase.width, h: legacyBase.height }, baseline: y + origin.y, capHeight: legacyInk.ascent };
  }
  const cell = labelSpriteCanvasSizeForStyle(group, style, face.fontSize, family, {}, scale);
  if (!cell) return paintTextComponent(ctx, info, text);
  const align = style.align === "left" ? "left" : style.align === "right" ? "right" : "center";
  const x = Math.round(align === "left" ? info.boxPx.x
    : align === "right" ? info.boxPx.x + info.boxPx.w - cell.width
      : info.boxPx.x + (info.boxPx.w - cell.width) / 2);
  const y = Math.round(alignVStartY(info, cell.height));
  const color = colorOf(style, "color", info.warnings) || "#FFFFFF";
  const typography = resolveWatchfaceComponentTypography({}, style);
  const sprite = renderLabelSpriteCanvas(
    text,
    cell.width,
    cell.height,
    family,
    color,
    typography,
    group,
    face.fontSize * scale,
    { syntheticItalicAngle: Number(style.italicAngle) || 0 }
  );
  const strokes = toReferenceStrokeStack(style);
  const effects = toReferenceEffectStack(style);
  const canvas = strokes.length || effects.length
    ? decorateGlyphCanvas(sprite.canvas, strokes, effects, scale, false).canvas
    : sprite.canvas;
  ctx.drawImage(canvas, x, y);
  return { paint: { x, y, w: cell.width, h: cell.height }, baseline: y + (sprite.ink?.ascent || 0), capHeight: sprite.ink?.ascent || cell.height };
}

/* ------------------------------------------------------------------
   FX-1180：源模板字模（CorosLink 的默认）
   ------------------------------------------------------------------
   没选字体时不再现画 system-ui，而是画**模板自己的 PNG**（服务端从源模板归档里取），
   与表上同一个目录、同一批像素。位置按 CorosLink `buildSeparateTimeOverrides`
   的口径：槽宽 = 字模宽，整块居中。
   ------------------------------------------------------------------ */
function templateSourceOf(info) {
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  if (String(style.fontFamily || "").trim()) return "custom";
  return style.fontSource === "custom" ? "custom" : "template";
}

function templateRole(info, role) {
  const pack = info.templateFonts;
  const entry = pack && pack.roles ? pack.roles[role] : null;
  return entry && Array.isArray(entry.frames) && entry.frames.length ? entry : null;
}

function templateCell(info, role) {
  const pack = info.templateFonts;
  const base = pack && Number(pack.screen) > 0 ? 800 / Number(pack.screen) : 1;
  const k = base * (Number(info.scale) > 0 ? Number(info.scale) : 1);
  return { k, w: role.w * k, h: role.h * k };
}

/* FX-1336：本机导入的 AM-PM 2 帧优先于源模板图标；尺寸按字号一半等比算。 */
function ampmRole(info) {
  const entry = info.customAmpm;
  if (entry && Array.isArray(entry.images) && entry.images.length >= 2) {
    return { frames: entry.images, w: entry.w, h: entry.h, custom: true };
  }
  return templateRole(info, "ampm");
}

function ampmCellSize(info, role) {
  if (!role.custom) return templateCell(info, role);
  const h = Math.max(6, (Number(info.style?.fontSize) || 40) * (Number(info.scale) || 1) * 0.5);
  const ratio = (Number(role.w) || 1) / Math.max(1, Number(role.h) || 1);
  return { w: Math.max(1, Math.round(h * ratio)), h };
}

/* ------------------------------------------------------------------
   FX-1192：官方字体（从解包的官方表盘里取出来的 PNG 字模）
   ------------------------------------------------------------------
   与模板字模的区别：模板是**源模板**自带的那一套；官方字体是用户从归档里
   挑的另一套。两者都是现成 PNG，所以落点共用同一套「槽宽 = 帧宽、整块居中」。
   预览/发布共用 `ensureOfficialFonts()` 归一化后的同一份格子。
   ------------------------------------------------------------------ */
/* FX-2721：息屏（AOD）若源稿/覆盖里带了独立字模 `style.aodFont`，预览必须与
   DesignCorosCompile 同口径 —— AOD 用 `${id}:aod` 那一套（编译端 aod 角色 digits
   走 `aodFont` / `aodFontId`），不能继续贴亮屏的 `style.officialFont`。
   否则「亮屏一套、息屏另一套字模」的源包（如 466 Vertix）预览与编译/真机像素不一致。 */
function aodOfficialEntryOf(info) {
  if (String(info.mode || "") !== "aod") return null;
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  const aodFont = style?.aodFont && typeof style.aodFont === "object" ? style.aodFont : null;
  if (!aodFont || !String(aodFont.id || "").trim()) return null;
  const entry = info.officialFonts instanceof Map
    ? info.officialFonts.get(`${String(info.component?.id || "")}:aod`)
    : null;
  if (!entry || !Array.isArray(entry.images) || !entry.images.length) return null;
  if (String(entry.kind || "") !== officialKindFor(info.component)) return null;
  return entry;
}

function officialEntryOf(info) {
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  const id = String(style?.officialFont?.id || "").trim();
  if (!id) return null;
  const entry = aodOfficialEntryOf(info)
    || (info.officialFonts instanceof Map ? info.officialFonts.get(String(info.component?.id || "")) : null);
  if (!entry || !Array.isArray(entry.images) || !entry.images.length) return null;
  if (String(entry.kind || "") !== officialKindFor(info.component)) return null;
  return entry;
}

function officialRefOf(info) {
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  return String(style?.officialFont?.id || "").trim();
}

/** 选了官方字体却没取到帧：当场说，并退回源模板字模（不静默画成系统字体）。 */
function warnOfficialUnavailable(info) {
  if (!officialRefOf(info)) return;
  if (info.warnings.some((w) => String(w).startsWith("OFFICIAL_FONT_UNAVAILABLE"))) return;
  info.warnings.push(`OFFICIAL_FONT_UNAVAILABLE: ${info.component.id} 选了官方字体但这次没取到帧（或用途不匹配）⇒ 预览先用源模板字模；刷新页面或重选字体可恢复`);
}

function officialCell(info, entry) {
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  /* FX-1692（站长 2026-11-29：「编辑表盘，元素大小丢失」）：
     官方字模的 `entry.w/h` 是**在哪套坐标里归一的**，就得按那套坐标贴。
     `ensureOfficialFonts()` 以前固定按 466 归一化，而预览按高分辨率 backing
     渲染（520…1024，design 已按 screen/466 放大）⇒ `entry.h * scale` 把 466
     的格子贴到 800 画布上，数字只有应有的 58%（真机/公开页正常、编辑器变小）。
     Map 上带 `baseWidth`（归一化时的母版宽度）时，按 `master.width / baseWidth`
     换算；没有这个字段的旧 map（测试/第三方）保持原行为 = 1。 */
  const masterWidth = Number(info.master?.width) || 800;
  /* FX-2726：App 预览已按目标屏像素归一（entry.w/h 在 screen 坐标系、entry.baseWidth=screen），
     必须优先读 entry.baseWidth；map.baseWidth 保留给网页 ensureOfficialFonts 的整表口径。 */
  const baseWidth = Number(entry?.baseWidth) || Number(info.officialFonts?.baseWidth) || 0;
  const space = baseWidth > 0 ? masterWidth / baseWidth : 1;
  return {
    w: Math.max(1, (Number(entry.w) || 1) * space * scale),
    h: Math.max(1, (Number(entry.h) || 1) * space * scale),
  };
}

/* FX-1312（站长 2026-11-15：「元素杂糅叠在一起」「100:08 变成 1008」）：
   冒号以前是**画在两格接缝上**的（`startX + colonAt * cellW`，textAlign:center）——
   数字格是墨迹宽、格子紧贴，冒号宽 ~0.3×字号 ⇒ 两条笔画直接压在左右两个数字上。
   固件里冒号是独立 icon，本来就该有自己的位置；编辑器这边给它一条 gutter：
     · 冒号落在 gutter 正中；
     · 冒号**之后**的数字整体右移 gutter；
     · 整串仍按「含 gutter 的总宽」在盒内居中。
   只改预览排布；导出/BIN 的 rect 仍由 DesignCorosCompile 计算（口径一行不动）。 */
function colonGutter(cellH) {
  return Math.max(2, Math.round((Number(cellH) || 40) * 0.16));
}
function slotXAt(i, startX, cellW, colonAt, gutter, tracking = 0) {
  return startX + i * (cellW + tracking) + (colonAt >= 0 && i >= colonAt ? gutter : 0);
}
/** FX-1661：导入稿的时分**每个槽位自己的坐标**（`style.slotPos`）。
 *  预览以前忽略它、按盒子均分 ⇒ 编辑器看着对齐、表上是原始坐标（错位）。
 *  这里把原坐标按画布比例落到预览；没有/不完整就返回 null，仍走均分。 */
function explicitSlotAnchors(info, count) {
  const sp = info.style?.slotPos;
  if (!sp || typeof sp !== "object" || count > 2) return null;
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const level = i === 0 ? "high" : "low";
    const p = sp[level];
    if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) return null;
    out.push({ x: Math.round(Number(p.x) * scale), y: Math.round(Number(p.y) * scale) });
  }
  return out;
}

/** 官方数字字形：统一格宽 = 帧宽，整块在盒内居中（与模板/固件同一条几何）。 */
function paintOfficialDigits(ctx, info, text, { slots = [...String(text)].length, colonAt = -1, suffix = "", suffixAt = "block" } = {}) {
  const entry = officialEntryOf(info);
  if (!entry || entry.kind !== "digits") return null;
  const cell = officialCell(info, entry);
  const count = Math.max(1, slots);
  /* FX-1967：十位 / 个位可以是两套源字模（style.slotFonts + officialFonts 的 `${cid}:high|low`）。
     有就按槽位各贴各的：2 槽 = high/low；4/6 槽 = high,low,high,low…。
     FX-2721：AOD 用独立 `style.aodFont` 时编译端把 high/low 都指向同一套 AOD 字模
     （DesignCorosCompile `aod && role === 'digits'`），预览不再混用亮屏槽位字模。 */
  const aodEntry = aodOfficialEntryOf(info);
  const slotFonts = !aodEntry && info.style?.slotFonts && typeof info.style.slotFonts === "object" ? info.style.slotFonts : null;
  const componentKey = String(info.component?.id || "");
  const entryAt = (index) => {
    if (!slotFonts) return entry;
    const level = index % 2 === 0 ? "high" : "low";
    if (!String(slotFonts[level]?.id || "")) return entry;
    const slotEntry = info.officialFonts instanceof Map ? info.officialFonts.get(`${componentKey}:${level}`) : null;
    return slotEntry && Array.isArray(slotEntry.images) && slotEntry.images.length ? slotEntry : entry;
  };
  const cells = Array.from({ length: count }, (_, index) => officialCell(info, entryAt(index)));
  /* FX-2001：官方字模的字距也要生效（只给时间层；编译 `addTime` 用同一算式逐槽右移）。
     其它数字没有逐槽坐标键，硬加字距会预览/真机不一致 ⇒ 保持 0。 */
  const tracking = info.component?.type === "time"
    ? Math.round(Math.max(-0.35, Math.min(0.25, Number(info.style?.letterSpacing) || 0)) * ((Number(info.style?.fontSize) || 0) * (Number(info.scale) || 1)))
    : 0;
  const totalW = cells.reduce((sum, item) => sum + item.w, 0) + tracking * Math.max(0, count - 1);
  const align = (info.style?.align === "left") ? "left" : (info.style?.align === "right") ? "right" : "center";
  const startX = Math.round(align === "left" ? info.boxPx.x
    : align === "right" ? info.boxPx.x + info.boxPx.w - totalW
      : info.boxPx.x + (info.boxPx.w - totalW) / 2);
  const startYFor = (item) => Math.round(info.boxPx.y + (info.boxPx.h - item.h) / 2);
  /* FX-1520q：颜色由 `ensureOfficialFonts()` 统一决定（蒙版才染，已上色的艺术字模保持原像素），
     这里只负责贴帧 —— 一个颜色逻辑只允许有一个主人。 */
  const chars = [...String(text)];
  const anchors = explicitSlotAnchors(info, count);
  let cursorX = startX;
  let topY = Number.POSITIVE_INFINITY;
  let bottomY = 0;
  for (let i = 0; i < chars.length && i < count; i += 1) {
    if (!/[0-9]/.test(chars[i])) { cursorX += cells[i].w + (i < count - 1 ? tracking : 0); continue; }
    const item = entryAt(i);
    const image = item.images[Number(chars[i])];
    const at = anchors?.[i];
    /* V2-09：官方时间两位字模使用显式槽位时，字距与编译 addTime 一样按槽序累加
       （`x = explicit.x + index * tracking`；负字距不再被显式锚点吞掉）。 */
    const x = at ? at.x + i * tracking : cursorX;
    const y = at ? at.y : startYFor(cells[i]);
    if (image) ctx.drawImage(image, x, y, cells[i].w, cells[i].h);
    topY = Math.min(topY, y);
    bottomY = Math.max(bottomY, y + cells[i].h);
    cursorX += cells[i].w + (i < count - 1 ? tracking : 0);
  }
  if (!Number.isFinite(topY)) topY = startYFor(cell);
  if (!bottomY) bottomY = topY + cell.h;
  if (colonAt >= 0) {
    /* FX-1312：官方字模的帧宽自带留白，冒号就落在两格接缝上（几何不动，见 fx1177 ④）。 */
    const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
    const face = faceFromStyle({ ...style, fontSize: Math.max(8, (Number(style.fontSize) || 40) * (Number(info.scale) || 1)) });
    ctx.save();
    ctx.font = fontString(face);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = colorOf(style, "color", info.warnings) || "#FFFFFF";
    ctx.fillText(":", startX + colonAt * cell.w, topY + cell.h / 2);
    ctx.restore();
  }
  if (suffix) {
    /* 官方字体没有 AM/PM 帧（官方表盘里 AM/PM 是模板的单文件图标）⇒ 优先模板图标。 */
    const ampm = ampmRole(info);
    if (ampm) {
      const ampmCell = ampmCellSize(info, ampm);
      const image = ampm.frames[/^PM$/i.test(suffix) ? 1 : 0];
      if (image) {
        const x = Math.round(startX + totalW + 4 * (Number(info.scale) || 1));
        const y = Math.round(info.boxPx.y + (info.boxPx.h - ampmCell.h) / 2);
        ctx.drawImage(image, x, y, ampmCell.w, ampmCell.h);
      }
    } else {
      const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
      const face = faceFromStyle({ ...style, fontSize: Math.max(8, (Number(style.fontSize) || 40) * (Number(info.scale) || 1) * 0.5) });
      const suffixX = suffixAt === "block" ? startX + totalW + 4 * (Number(info.scale) || 1) : info.boxPx.x + info.boxPx.w + 4;
      ctx.save();
      ctx.font = fontString(face);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = colorOf(style, "color", info.warnings) || "#FFFFFF";
      ctx.fillText(suffix, suffixX, info.boxPx.y + info.boxPx.h / 2);
      ctx.restore();
    }
  }
  return { paint: { x: startX, y: topY, w: Math.max(cell.w, totalW), h: Math.max(cell.h, bottomY - topY) } };
}

/**
 * FX-2713：COROS 官方/源包月份字模 12 帧顺序是
 * 00=DEC, 01=JAN, 02=FEB, …, 11=NOV（`data-web/editor-fonts` 与源包 config 一致）。
 * 日期取值 `stateIndex` 是日历月（0=JAN … 11=DEC），取月份帧必须 +1 取模；
 * 否则 12 月会显示 11=NOV、1 月会显示 00=DEC。
 */
export function corosMonthSpriteIndex(monthIndex) {
  const n = Math.trunc(Number(monthIndex) || 0);
  return ((n + 1) % 12 + 12) % 12;
}

function isMonthRoleName(roleName) {
  return /^month(?:$|_)/.test(String(roleName || ""));
}

/** 官方星期/月份标签：一张图贴进 rect（帧序与固件一致）。 */
function paintOfficialLabel(ctx, info, text, roleName) {
  const entry = officialEntryOf(info);
  if (!entry || entry.kind !== roleName) return null;
  const cell = officialCell(info, entry);
  let index = Math.max(0, Math.min(entry.images.length - 1, Number(info.value?.stateIndex) || 0));
  /* FX-2713：官方字库 / 上传 / 语言替代的月份字模按 COROS DEC-first 帧序取图。 */
  if (isMonthRoleName(roleName) || String(entry.kind || "") === "month") {
    index = Math.min(entry.images.length - 1, corosMonthSpriteIndex(index));
  }
  const image = entry.images[index];
  if (!image) return null;
  const align = (info.style?.align === "left") ? "left" : (info.style?.align === "right") ? "right" : "center";
  const x = Math.round(align === "left" ? info.boxPx.x
    : align === "right" ? info.boxPx.x + info.boxPx.w - cell.w
      : info.boxPx.x + (info.boxPx.w - cell.w) / 2);
  const y = Math.round(info.boxPx.y + (info.boxPx.h - cell.h) / 2);
  ctx.drawImage(image, x, y, cell.w, cell.h);
  void text;
  return { paint: { x, y, w: cell.w, h: cell.h } };
}

function paintTemplateDigits(ctx, info, text, { slots = [...String(text)].length, colonAt = -1, suffix = "", suffixAt = "box" } = {}) {
  const role = templateRole(info, "digits");
  if (!role) return null;
  const cell = templateCell(info, role);
  const count = Math.max(1, slots);
  /* V2-09：模板字模与编译 addTime 共用时间字距（仅时间层；其它数字没有逐槽坐标）。 */
  const tracking = info.component?.type === "time"
    ? Math.round(Math.max(-0.35, Math.min(0.25, Number(info.style?.letterSpacing) || 0)) * ((Number(info.style?.fontSize) || 0) * (Number(info.scale) || 1)))
    : 0;
  const totalW = cell.w * count + tracking * Math.max(0, count - 1);
  const align = (info.style?.align === "left") ? "left" : (info.style?.align === "right") ? "right" : "center";
  const startX = Math.round(align === "left" ? info.boxPx.x
    : align === "right" ? info.boxPx.x + info.boxPx.w - totalW
      : info.boxPx.x + (info.boxPx.w - totalW) / 2);
  const startY = Math.round(info.boxPx.y + (info.boxPx.h - cell.h) / 2);
  const chars = [...String(text)];
  const anchors = explicitSlotAnchors(info, count);
  for (let i = 0; i < chars.length && i < count; i += 1) {
    if (!/[0-9]/.test(chars[i])) continue;
    const image = role.frames[Number(chars[i])];
    const at = anchors?.[i];
    if (image) ctx.drawImage(image, at ? at.x + i * tracking : startX + i * (cell.w + tracking), at ? at.y : startY, cell.w, cell.h);
  }
  if (colonAt >= 0) {
    /* FX-1312：模板帧宽同样自带留白，几何不动（fx1180② 钉着「按帧宽排」）。 */
    const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
    const face = faceFromStyle({ ...style, fontSize: Math.max(8, (Number(style.fontSize) || 40) * (Number(info.scale) || 1)) });
    ctx.save();
    ctx.font = fontString(face);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = colorOf(style, "color", info.warnings) || "#FFFFFF";
    ctx.fillText(":", startX + colonAt * cell.w, startY + cell.h / 2);
    ctx.restore();
  }
  if (suffix) {
    /* FX-1182：模板自带的 AM/PM 图标优先（与表上同一个文件）。 */
    const ampm = ampmRole(info);
    if (ampm) {
      const ampmCell = ampmCellSize(info, ampm);
      const image = ampm.frames[/^PM$/i.test(suffix) ? 1 : 0];
      if (image) {
        const x = Math.round(startX + totalW + 4 * (Number(info.scale) || 1));
        const y = Math.round(info.boxPx.y + (info.boxPx.h - ampmCell.h) / 2);
        ctx.drawImage(image, x, y, ampmCell.w, ampmCell.h);
      }
    } else {
      const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
      const face = faceFromStyle({ ...style, fontSize: Math.max(8, (Number(style.fontSize) || 40) * (Number(info.scale) || 1) * 0.5) });
      const suffixX = suffixAt === "block" ? startX + totalW + 4 * (Number(info.scale) || 1) : info.boxPx.x + info.boxPx.w + 4;
      ctx.save();
      ctx.font = fontString(face);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = colorOf(style, "color", info.warnings) || "#FFFFFF";
      ctx.fillText(suffix, suffixX, info.boxPx.y + info.boxPx.h / 2);
      ctx.restore();
    }
  }
  return { paint: { x: startX, y: startY, w: Math.max(cell.w, totalW), h: cell.h } };
}

function paintTemplateLabel(ctx, info, text, roleName) {
  const role = templateRole(info, roleName);
  if (!role) return null;
  const cell = templateCell(info, role);
  const pack = info.templateFonts;
  const lang = String(info.binding?.language || DEFAULT_DATE_LANGUAGE);
  const frames = pack?.roles?.[roleName] ? role.frames : role.frames;
  /* 帧序：星期 周一=0；月份 COROS 帧序 00=DEC、01=JAN…11=NOV（FX-2713 映射，覆盖模板/语言字模）。 */
  let index = Math.max(0, Math.min(frames.length - 1, Number(info.value?.stateIndex) || 0));
  if (isMonthRoleName(roleName)) index = Math.min(frames.length - 1, corosMonthSpriteIndex(index));
  const image = frames[index];
  if (!image) return null;
  const align = (info.style?.align === "left") ? "left" : (info.style?.align === "right") ? "right" : "center";
  const x = Math.round(align === "left" ? info.boxPx.x
    : align === "right" ? info.boxPx.x + info.boxPx.w - cell.w
      : info.boxPx.x + (info.boxPx.w - cell.w) / 2);
  const y = Math.round(info.boxPx.y + (info.boxPx.h - cell.h) / 2);
  ctx.drawImage(image, x, y, cell.w, cell.h);
  void text; void lang;
  return { paint: { x, y, w: cell.w, h: cell.h } };
}

/* FX-1269：着色（只给图片）。离屏画布由外壳注入（内核不许碰 document/OffscreenCanvas），
   没有注入能力时报警并画原图。 */
function tintedImage(image, color, strength, createCanvas) {
  try {
    const w = Math.max(1, Number(image?.width || image?.naturalWidth) || 0);
    const h = Math.max(1, Number(image?.height || image?.naturalHeight) || 0);
    if (!w || !h || typeof createCanvas !== "function") return null;
    const off = createCanvas(w, h);
    const c = off && off.getContext ? off.getContext("2d") : null;
    if (!c) return null;
    c.drawImage(image, 0, 0, w, h);
    c.globalCompositeOperation = "source-atop";
    c.globalAlpha = Math.max(0, Math.min(1, strength));
    c.fillStyle = color;
    c.fillRect(0, 0, w, h);
    return off;
  } catch { return null; }
}

function withMetricIconPaintBox(result, info) {
  const box = info.metricIconPaintBox;
  if (!box || !result || !result.paint) return result;
  const p = result.paint;
  const x = Math.min(p.x, box.x);
  const y = Math.min(p.y, box.y);
  const r = Math.max(p.x + p.w, box.x + box.w);
  const b = Math.max(p.y + p.h, box.y + box.h);
  return { ...result, paint: { x, y, w: r - x, h: b - y } };
}

/* FX-2784：日期预览按**目标屏整数像素**落 rect（与编译 fitStudioFontRectBox + rectValue 同口径）。
   月/日两层盒子高度不同（例：数码 240 模板月盒 14×14、日盒 27×27），预览按高分辨率连续居中时
   用户能把两层底部对齐得肉眼一致；固件把每层各自四舍五入到整数设备 px，两层取整方向不同就会
   差 1 格（表上「日」掉下去）。这里把预览的盒子换成固件最终拿到的那个整数 rect（换算回画布坐标），
   让编辑器里看到的落点 = 表上贴出来的落点。 */
function rawCanvasBoxOf(info) {
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  const m = info.boxMaster;
  if (m && ["x", "y", "w", "h"].every((axis) => Number.isFinite(Number(m[axis])))) {
    return {
      x: Number(m.x) * scale,
      y: Number(m.y) * scale,
      w: Math.max(0, Number(m.w) * scale),
      h: Math.max(0, Number(m.h) * scale),
    };
  }
  return info.boxPx;
}

function dateTargetFrameCell(info, { labelRole = "", k }) {
  let cellW = 0;
  let cellH = 0;
  const entry = officialEntryOf(info);
  if (entry && (labelRole ? entry.kind === labelRole : entry.kind === "digits")) {
    const cell = officialCell(info, entry);
    cellW = cell.w;
    cellH = cell.h;
  }
  if (!(cellW > 0) || !(cellH > 0)) {
    const firmware = info.firmwareFonts instanceof Map ? info.firmwareFonts.get(String(info.component?.id || "")) : null;
    if (firmware?.frames) {
      const first = typeof firmware.frames.values === "function"
        ? firmware.frames.values().next().value
        : (Array.isArray(firmware.frames) ? firmware.frames[0] : firmware.frames[0]);
      cellW = Number(firmware.cellW) || Number(first?.width) || 0;
      cellH = Number(firmware.cellH) || Number(first?.height) || 0;
    }
  }
  if (!(cellW > 0) || !(cellH > 0)) {
    /* App 引擎的随包字模在绘制时按 firmwareCellLayout 现场栅格（同样按字号得固定格）。 */
    const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
    const face = faceFromStyle(style);
    if (!face.fontSize) return null;
    if (labelRole) return null; /* 自建标签走 paintDateLabels，另行处理 */
    const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
    const bakedTrackingPx = info.component
      ? bakedDigitTrackingPx({ ...info.component, style }, "digits", face.fontSize * scale)
      : 0;
    const cell = fixedMetricDigitCanvasForStyle(style, face.fontSize, requestedFamilyOf(style), {}, scale, bakedTrackingPx);
    cellW = Number(cell?.width) || 0;
    cellH = Number(cell?.height) || 0;
  }
  if (!(cellW > 0) || !(cellH > 0)) return null;
  return { fw: Math.max(1, Math.round(cellW * k)), fh: Math.max(1, Math.round(cellH * k)) };
}

function quantizedDateInfo(info, { digits = 1, labelRole = "", box = null, deviceBox = null, authoringBox = null } = {}) {
  const targetScreen = Number(info.targetScreen) || 0;
  if (!(targetScreen > 0)) return info;
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  const masterWidth = Number(info.master?.width) || 800;
  const canvasWidth = masterWidth * scale;
  if (!(canvasWidth > 0)) return info;
  const k = targetScreen / canvasWidth; /* 画布 px → 设备 px */
  const cell = dateTargetFrameCell(info, { labelRole, k });
  if (!cell) return info;
  let rect = null;
  /* FX-2784：优先用**目标屏 ParityScene 盒**（与编译 buildCorosConfig 同一个 scene@target），
     再用同一串 roundBack/取整运算得 rect —— 预览和固件逐像素一致；没有设备盒时退回按画布盒换算。 */
  let box800 = null;
  if (authoringBox && ["x", "y", "w", "h"].every((axis) => Number.isFinite(Number(authoringBox[axis])))) {
    box800 = authoringBox;
  } else {
    const sceneBox = deviceBox || info.deviceBox || null;
    if (sceneBox && ["x", "y", "w", "h"].every((axis) => Number.isFinite(Number(sceneBox[axis])))) {
      box800 = boxDeviceToAuthoring800(sceneBox, targetScreen);
    }
  }
  if (box800) {
    rect = deviceFrameRectPxFromAuthoringBox(
      box800, cell.fw, cell.fh, targetScreen,
      info.style?.align, info.style?.alignV, digits,
    );
  }
  if (!rect) {
    const src = box || rawCanvasBoxOf(info);
    const boxTarget = { x: src.x * k, y: src.y * k, w: src.w * k, h: src.h * k };
    rect = deviceFrameRectPx(
      boxTarget, cell.fw, cell.fh, targetScreen,
      info.style?.align, info.style?.alignV, digits,
    );
  }
  if (!rect) return info;
  const inv = 1 / k;
  return {
    ...info,
    boxPx: {
      x: rect.x0 * inv,
      y: rect.y0 * inv,
      w: (rect.x1 - rect.x0) * inv,
      h: (rect.y1 - rect.y0) * inv,
    },
    dateDeviceRect: rect,
  };
}

function paintFirmwareDigits(ctx, info, text, { slots = [...String(text)].length, colonAt = -1, suffix = "", suffixAt = "box", effectsExpand = false } = {}) {
  /* FX-1192：官方字体优先 —— 它也是现成 PNG，几何与模板字模同一套。 */
  const official = paintOfficialDigits(ctx, info, text, { slots, colonAt, suffix, suffixAt });
  if (official) return withMetricIconPaintBox(official, info);
  if (officialRefOf(info)) {
    /* 选了官方字体但这次没取到帧：退回源模板，并留一条明确的码（不冒充系统字体）。 */
    warnOfficialUnavailable(info);
    const fallback = paintTemplateDigits(ctx, info, text, { slots, colonAt, suffix, suffixAt });
    if (fallback) return withMetricIconPaintBox(fallback, info);
  }
  if (templateSourceOf(info) === "template") {
    const painted = paintTemplateDigits(ctx, info, text, { slots, colonAt, suffix, suffixAt });
    if (painted) return withMetricIconPaintBox(painted, info);
  }  if (!String(text)) {
    return { paint: { x: info.boxPx.x, y: info.boxPx.y, w: 0, h: 0 }, skipped: "没有数字" };
  }
  const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
  /* G34F：有随包字模帧时，只按帧画（不再走下面的 fillText）。帧是预览侧按目标分辨率
     生成/缓存的同一份（见 face-editor 的 ensurePreviewFirmwareFonts）。 */
  const firmware = info.firmwareFonts instanceof Map ? info.firmwareFonts.get(String(info.component?.id || "")) : null;
  if (firmware?.frames) {
    const framed = renderFirmwareText(ctx, {
      text: String(text),
      frames: firmware.frames,
      box: info.boxPx,
      target: info.screen,
      align: style.align,
      gutter: colonAt >= 0 ? colonGutter(firmware.cellH || style.fontSize || 40) : 0,
      colonAt,
      minusFrame: firmware.minusFrame || null,
    });
    if (!framed.ok) {
      info.warnings.push(`${framed.code}: ${info.component?.id || ""} ${framed.message}`);
      return { paint: { x: info.boxPx.x, y: info.boxPx.y, w: 0, h: 0 }, skipped: "缺字模帧（BLOCKED）" };
    }
    return withMetricIconPaintBox({ paint: { x: framed.slots[0]?.x ?? info.boxPx.x, y: framed.slots[0]?.y ?? info.boxPx.y, w: framed.width, h: framed.height } }, info);
  }
  const layout = firmwareCellLayout(ctx, { ...info, colonAt }, slots, { expandItalic: !effectsExpand });
  if (!layout) return paintTextComponent(ctx, info, text);
  if (layout.face.fontId && !officialRefOf(info)) {
    info.warnings.push(`RASTER_FONT_NOT_SUPPORTED: style.fontId="${layout.face.fontId}" 指向位图字库，本轮不加载（字体快照与位图字库属 R15），改用 fontFamily 渲染`);
  }
  if (layout.face.fontFamily && typeof info.fontAvailable === "function" && !info.fontAvailable(layout.face.fontFamilyRequested || layout.face.fontFamily)) {
    info.warnings.push(`FONT_UNAVAILABLE: 这台设备上没有字体族 "${layout.face.fontFamilyRequested || layout.face.fontFamily}"，预览用的是浏览器替补字体 ⇒ 画面与真机可能不一致（字体快照属 R15）`);
  }
  const color = colorOf(style, "color", info.warnings) || "#FFFFFF";
  const useEffects = hasEffects(style);
  const chars = [...String(text)];
  const cell = { width: layout.cellW, height: layout.cellH };
  const useEngineSprites = hasGlyphCanvas();
  if (useEngineSprites) {
    /* R2：预览直接画权威引擎生成的同一张字模帧（含固定边界效果），
       与导出 PNG / 固件贴图逐像素同源；不再用 fillText 另算一套落点。 */
    const family = requestedFamilyOf(style);
    const typography = engineTypographyOf(style, faceFromStyle(style));
    const strokes = toReferenceStrokeStack(style);
    const effects = toReferenceEffectStack(style);
    for (let i = 0; i < chars.length && i < slots; i += 1) {
      if (!/[0-9]/.test(chars[i])) continue;
      const sprite = renderDigitSpriteCanvas(
        chars[i],
        cell.width,
        cell.height,
        family,
        color,
        resolveWatchfaceComponentTypography({}, style),
        layout.face.fontSize,
        { syntheticItalicAngle: Number(style.italicAngle) || 0 }
      );
      const canvas = strokes.length || effects.length
        ? decorateGlyphCanvas(sprite.canvas, strokes, effects, layout.scale, false).canvas
        : sprite.canvas;
      ctx.drawImage(canvas, layout.slotX(i), layout.startY);
    }
  } else {
    /* 仅 Node 假 ctx 单测路径（没有 document / 真 canvas）。 */
    ctx.save();
    applyFace(ctx, layout.face);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = color;
    for (let i = 0; i < chars.length && i < slots; i += 1) {
      if (!/[0-9]/.test(chars[i])) continue;
      const origin = inkCenteredOrigin(ctx, chars[i], cell, layout.ink, layout.face.italicAngle);
      const x = layout.slotX(i) + origin.x;
      const y = layout.startY + origin.y;
      if (!useEffects && !layout.face.italicAngle) { ctx.fillText(chars[i], x, y); continue; }
      ctx.save();
      if (!effectsExpand) {
        ctx.beginPath();
        ctx.rect(layout.slotX(i), layout.startY, Math.max(1, layout.cellW + layout.tracking), layout.cellH);
        ctx.clip();
      }
      fillTextSheared(ctx, chars[i], x, y, layout.face, {
        color, style: useEffects ? style : null, scale: layout.scale,
        paintBox: { x: layout.startX, y: layout.startY, w: layout.cellW * slots, h: layout.cellH },
      });
      ctx.restore();
    }
    ctx.restore();
  }
  if (colonAt >= 0) {
    /* 冒号在格内垂直居中（与烘背景的 drawDesignExtras 同一落点）—— 横向上落在 gutter 正中。 */
    ctx.save();
    applyFace(ctx, layout.face);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    fillTextSheared(ctx, ":", layout.startX + colonAt * layout.cellW + layout.gutter / 2, layout.startY + layout.cellH / 2, layout.face, { color });
    ctx.restore();
  }
  if (suffix) {
    const suffixFace = { ...layout.face, fontSize: Math.max(6, layout.face.fontSize * 0.5) };
    /* FX-1176：AM/PM 是固件图标，位置 = 数字块右缘 + 4px（与 DesignCorosCompile.addTime
       的 am_pm_icon_pos 同一算式）；单位是烘进背景的，仍在盒右缘 + 4px。 */
    const suffixX = suffixAt === "block"
      ? layout.startX + layout.totalW + 4 * layout.scale
      : info.boxPx.x + info.boxPx.w + 4;
    ctx.save();
    ctx.font = fontString(suffixFace);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = color;
    fillTextSheared(ctx, suffix, suffixX, info.boxPx.y + info.boxPx.h / 2, suffixFace, { color });
    ctx.restore();
  }
  const shear = shearOffsets(layout.face.italicAngle, layout.ink.ascent, layout.ink.descent);
  const ex = effectsExpand ? Math.ceil(Math.max(0, shear.left, shear.right)) : 0;
  return withMetricIconPaintBox({
    paint: { x: layout.startX - ex, y: layout.startY, w: Math.max(layout.cellW, layout.totalW) + ex * 2, h: layout.cellH },
    baseline: layout.baseline,
    capHeight: layout.ink.ascent,
  }, info);
}

/* ---------------------------------------------------------------- 分派表 ------------------------------------------------ */

/**
 * 图标槽：预览与发布用同一个 `drawMetricIcon`（FX-1169）。
 * 以前只发警告、什么都不画 —— 用户按默认 `showIcon:true` 加一个步数，
 * 预览里没有图标，表上也没有，等于这个开关不存在。
 */
/* FX-1363：勾了「显示图标」时，把文字盒子让到图标右边（图标仍画在原盒子左侧）。
   烘焙（drawDesignIcons）与编译（addNumber 的 rect）用同一份 IconSlot 几何。 */
function textInfoAfterMetricIcon(info) {
  /* FX-2672：独立图标层不画数字，不需要让位。 */
  if (info.binding?.iconOnly === true) return info;
  if (!metricIconReservesText(info)) return info;
  /* FX-1383：让位宽度固定为「默认图标槽」——数字与图标的位置/大小各自独立，
     拖图标不会把数字一起拖走（默认 scale=1、无偏移 ⇒ 两者仍不会叠）。 */
  const slot = metricIconSlot(info.boxPx);
  return {
    ...info,
    boxPx: textBoxAfterIcon(info.boxPx, slot, { scale: info.scale }),
    metricIconPaintBox: { x: slot.x, y: slot.y, w: slot.size, h: slot.size },
  };
}

function paintIcon(ctx, info) {
  /* FX-1251：图表页只画读数，不画占位图标。
     FX-1532：控件槽默认不画"我们配的"图标（源包图标由透传层画）；
     FX-1613：**用户选了图标**之后才画（与烘焙/编译同一判据）。 */
  const metric = String(info.binding?.metric || "");
  const iconOnly = info.binding?.iconOnly === true;
  if (metric === "chart_page") return;
  /* FX-1661：控件槽的图标按**当前预览指标**取（卡路里不再借用步数那枚）。
     FX-1705：与烘焙/编译共用同一份 `slotIconStyleOf`，预览与表上不再分叉。 */
  const slotStyle = slotIconStyleOf(info.component, info.binding, info.style);
  const iconSet = slotStyle?.iconSet && typeof slotStyle.iconSet === "object" ? slotStyle.iconSet : null;
  /* FX-1247：状态图标只画选中的样例状态；没有素材就什么都不画。 */
  if (iconSet && String(iconSet.kind || "").startsWith("status_")) {
    const states = iconSet.states && typeof iconSet.states === "object" ? iconSet.states : {};
    const kind = String(iconSet.kind).slice("status_".length);
    const sample = String(info.binding?.statusSample ?? Object.keys(states)[0] ?? "");
    const frameBased = kind === "sedentary" || kind === "sleep_hrv" || kind === "weather_direction";
    const stateKey = frameBased ? (kind === "sedentary" ? "sedentary" : "level") : sample;
    const id = String(states?.[stateKey]?.id || "");
    const frame = frameBased ? Math.max(0, Math.round(Number(sample) || 0)) : NaN;
    const key = id ? (Number.isInteger(frame) && frame >= 0 ? `iconset:${id}:${frame}` : `iconset:${id}`) : "";
    const image = key && info.iconAssets instanceof Map ? info.iconAssets.get(key) : null;
    if (!image) return;
    drawAssetIcon(ctx, image, info.boxPx, {
      iconScale: info.style?.iconScale,
      dx: (Number(info.style?.iconOffsetX) || 0) * info.scale,
      dy: (Number(info.style?.iconOffsetY) || 0) * info.scale,
    });
    return;
  }
  /* FX-2237n：控件槽每个指标的源包图标是**绝对位置**（`control_<metric>_icon_pos`），
     不是文字盒左侧的图标槽。按 `iconAt` 原样贴，避免图标和数字/别的指标叠在一起。
     2026-12-26：只对「未拆分的源包数据层」生效；独立图标层（iconOnly）的盒子本身就是图标盒，
     必须按盒子画（与编译端 iconGeomOf 同一份几何）——否则残留的 iconAt 会让图标尺寸脱离「大小」设定。 */
  if (metric === "complication") {
    const at = slotStyle?.iconAt && typeof slotStyle.iconAt === "object" ? slotStyle.iconAt : null;
    /* 2026-12-26：独立图标层（iconOnly）不走源包绝对坐标 —— 它的盒子就是图标盒，按盒子画才和「大小」滑杆、编译端一致。 */
    if (at && !iconOnly) {
      const image = info.iconAssets instanceof Map ? info.iconAssets.get(String(slotStyle?.iconAssetId || "")) : null;
      if (!image) return;
      const size = Math.max(1, Number(at.size) || 0) * info.scale;
      const iw = Math.max(1, Number(image.width || image.naturalWidth) || 1);
      const ih = Math.max(1, Number(image.height || image.naturalHeight) || 1);
      const k = size > 0 ? Math.min(size / iw, size / ih) : 1;
      ctx.drawImage(image, (Number(at.x) || 0) * info.scale, (Number(at.y) || 0) * info.scale, iw * k, ih * k);
      return;
    }
  }
  /* CLINK-G20：天气选了风格就按 `styles[style]` 的日/夜引用取缓存；没有则回退基础 day/night。 */
  const weatherStyle = iconSet?.kind === "weather" ? weatherStyleOf(info.component) : "";
  const weatherPair = weatherStyle ? weatherStylePair(iconSet, weatherStyle) : null;
  const weatherDay = weatherPair?.day || iconSet?.day || null;
  const weatherNight = weatherPair?.night || iconSet?.night || null;
  const iconSetKey = iconSet
    ? `iconset:${String(iconSet.kind === "weather"
      ? (info.weatherNight === true
        ? String(weatherNight?.id || "")
        : String(weatherDay?.id || weatherNight?.id || ""))
      : iconSet.set?.id) || ""}`
    : "";
  const wantsWeatherIcon = info.binding.showWeatherIcon === true && iconSetKey;
  const wantsSolarIcon = (info.binding.showSunriseIcon === true || info.binding.showSunsetIcon === true) && iconSetKey;
  /* FX-1350：夜间预览只画夜间帧；没有夜间帧就什么都不画（面板写明「夜间不可用」），
     不许拿日间帧冒充夜间。 */
  if (info.weatherNight === true && iconSet?.kind === "weather" && !weatherNight?.id) return;
  if (wantsWeatherIcon || wantsSolarIcon) {
    const image = info.iconAssets instanceof Map ? info.iconAssets.get(iconSetKey) : null;
    if (!image) return;
    /* FX-1520n：导入的天气图标自带**绝对位置 + 原图尺寸**（`style.iconAt`，来自
       `weather_icon_pos` 与帧图本身）。固件就是按左上角贴原图，所以预览也必须照这个画，
       不能再按文字盒推图标槽 —— 否则大图标（390 上实测 43–67px）会被缩成一小点。 */
    const at = slotStyle?.iconAt && typeof slotStyle.iconAt === "object" ? slotStyle.iconAt : null;
    if (at && Number(at.size) > 0) {
      const size = Math.max(1, Number(at.size)) * info.scale;
      const iw = Math.max(1, Number(image.width || image.naturalWidth) || 1);
      const ih = Math.max(1, Number(image.height || image.naturalHeight) || 1);
      const k = Math.min(size / iw, size / ih);
      ctx.drawImage(image, (Number(at.x) || 0) * info.scale, (Number(at.y) || 0) * info.scale, iw * k, ih * k);
      return;
    }
    drawAssetIcon(ctx, image, info.boxPx, {
      iconScale: slotStyle?.iconScale,
      dx: (Number(slotStyle?.iconOffsetX) || 0) * info.scale,
      dy: (Number(slotStyle?.iconOffsetY) || 0) * info.scale,
    });
    return;
  }
  if (info.binding.showIcon !== true && !complicationIconChosen(info.component, info.binding, slotStyle)) return;
  const kind = iconKindFor(info.component, info.binding, slotStyle);
  if (!kind) return;
  const color = colorOf(slotStyle, "iconColor", info.warnings) || colorOf(slotStyle, "color", info.warnings) || "#FFFFFF";
  const assetImage = info.iconAssets instanceof Map ? info.iconAssets.get(String(slotStyle?.iconAssetId || "")) : null;
  /* FX-1382：所有指标图标都必须走同一个「左侧图标槽」——否则图片图标会铺满数字盒、压在数字上。
     FX-2672：拆分后的独立图标层 box 本身就是图标盒（不再套左侧槽）。 */
  const iconSlotBox = () => {
    if (iconOnly) {
      return { x: info.boxPx.x, y: info.boxPx.y, w: info.boxPx.w, h: info.boxPx.h };
    }
    const slot = metricIconSlot(info.boxPx, {
      iconScale: slotStyle?.iconScale,
      dx: (Number(slotStyle?.iconOffsetX) || 0) * info.scale,
      dy: (Number(slotStyle?.iconOffsetY) || 0) * info.scale,
    });
    return { x: slot.x, y: slot.y, w: slot.size, h: slot.size };
  };
  /* FX-1983：控件槽换成用户自己的图片 —— 铺满图标格（允许裁切），
     预览与烘进背景/发布用同一张图、同一条 cover 几何。 */
  const slotImageId = String(info.component?.style?.slotImage?.imageId || "");
  const slotEntry = slotImageId && info.assets instanceof Map ? info.assets.get(slotImageId) : null;
  const slotDrawable = slotEntry?.image || slotEntry;
  if (slotDrawable && drawImageCover(ctx, slotDrawable, iconSlotBox())) return;
  if (slotStyle?.iconAssetId && assetImage) {
    /* FX-1496：与烘焙（DesignRenderIcons）同一口径 —— 只有勾了「按图标颜色重新着色」才染，
       默认保持原图。这里多传 alpha（预览与烘焙都吃 alpha）。 */
    const tintColor = String(slotStyle?.iconColor || "");
    const tint = slotStyle?.iconRecolor === true && /^#[0-9a-f]{6}$/i.test(tintColor) ? { color: tintColor, strength: 1 } : null;
    drawAssetIcon(ctx, assetImage, iconSlotBox(), { alpha: 1, fit: true, tint });
    return;
  }
  /* FX-1380：源模板自带的步数 / 心率小图标优先（CorosLink 默认也用它们）；
     用户选了其它样式或 Material 图形才走自绘。 */
  const templateImage = info.iconAssets instanceof Map ? info.iconAssets.get(`template:${kind}`) : null;
  const iconStyleKind = String(slotStyle?.iconStyle || "simple");
  if (templateImage && !slotStyle?.iconGlyph && iconStyleKind === "simple") {
    drawAssetIcon(ctx, templateImage, iconSlotBox(), { fit: true });
    return;
  }
  const metricOptions = {
    variant: slotStyle?.iconStyle,
    glyph: slotStyle?.iconGlyph,
    iconScale: slotStyle?.iconScale,
    dx: (Number(slotStyle?.iconOffsetX) || 0) * info.scale,
    dy: (Number(slotStyle?.iconOffsetY) || 0) * info.scale,
    gradient: slotStyle?.iconGradient,
    fillBox: iconOnly,
  };
  /* R2：矢量图标经透明离屏画布再 drawImage 落到主画布。
     直接在主 ctx 上 fill(path) 时，GPU 光栅器对「不透明底 / 透明切片底」的抗锯齿结果不同，
     会让拖动切片合成（底图+切片+上层）与完整帧出现边缘像素差；先画到同一张透明离屏再贴，
     两种底得到逐像素一致的图标像素。没有画布工厂的 Node 假 ctx 测试仍走直接绘制。 */
  if (typeof info.createCanvas !== "function") {
    drawMetricIcon(ctx, kind, info.boxPx, color, info.scale, metricOptions);
    return;
  }
  const pad = Math.max(2, Math.ceil(Math.abs(metricOptions.dx) + Math.abs(metricOptions.dy) + 4));
  const offX = Math.floor(info.boxPx.x - pad);
  const offY = Math.floor(info.boxPx.y - pad);
  const offW = Math.max(1, Math.ceil(info.boxPx.w + pad * 2));
  const offH = Math.max(1, Math.ceil(info.boxPx.h + pad * 2));
  const off = info.createCanvas(offW, offH);
  const offCtx = off && typeof off.getContext === "function" ? off.getContext("2d", { willReadFrequently: true }) : null;
  if (!offCtx) {
    drawMetricIcon(ctx, kind, info.boxPx, color, info.scale, metricOptions);
    return;
  }
  offCtx.translate(-offX, -offY);
  drawMetricIcon(offCtx, kind, info.boxPx, color, info.scale, metricOptions);
  ctx.drawImage(off, offX, offY);
}

/** FX-1970：源包图表页（太阳页）—— 按源坐标画曲线 / SUNRISE 图标 / 06:24。
    只用于画布（组件 previewOnly），导出仍按源包 chart_* 透传。 */
function paintSourceChart(ctx, info) {
  const chart = info.style?.sourceChart;
  if (!chart) return null;
  const k = (Number(info.screen) || 800) / 800;
  const rect = (r) => (r ? { x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k } : null);
  const hours = rect(chart.hourRect);
  const minutes = rect(chart.minuteRect);
  const curve = rect(chart.curveRect);
  if (curve) {
    ctx.save();
    ctx.strokeStyle = String(chart.upperColor || "#ff5500");
    ctx.lineWidth = Math.max(1, (Number(chart.lineWidth) || 9) * k);
    ctx.lineCap = "round";
    ctx.beginPath();
    const midX = curve.x + curve.w / 2;
    ctx.moveTo(curve.x, curve.y + curve.h * 0.88);
    ctx.quadraticCurveTo(midX, curve.y + curve.h * 0.02, curve.x + curve.w, curve.y + curve.h * 0.88);
    ctx.stroke();
    ctx.restore();
  }
  for (const role of ["sunriseIcon", "angleIcon", "colonIcon", "pointIcon"]) {
    const slot = chart[role];
    const image = slot?.assetId && info.assets ? info.assets.get(slot.assetId)?.image : null;
    if (!image) continue;
    const w = Math.max(1, (Number(slot.width) || 1) * k);
    const h = Math.max(1, (Number(slot.height) || 1) * k);
    ctx.drawImage(image, (Number(slot.x) || 0) * k, (Number(slot.y) || 0) * k, w, h);
  }
  if (hours) paintFirmwareDigits(ctx, { ...info, boxPx: hours }, String(chart.hourText || "06"), { slots: 2 });
  if (minutes) paintFirmwareDigits(ctx, { ...info, boxPx: minutes }, String(chart.minuteText || "24"), { slots: 2 });
  return { paint: { ...info.boxPx } };
}

/** FX-1251 / FX-1267：图表页预览 —— 只画该页**可见**读数的样例值，等分盒子；不画图线/图标。 */
function paintChartPage(ctx, info) {
  if (info.style?.sourceChart) {
    const painted = paintSourceChart(ctx, info);
    if (painted) return painted;
  }
  const pageId = String(info.binding?.chartPage || "daily-a");
  /* FX-1351：太阳页（设计驱动）—— 4 张真实图标 + 日出/日落/角度样例。
     没有素材就什么都不画（面板已写明不可用），绝不画占位图。 */
  if (pageId === "sun") {
    const plan = sunPagePreviewPlan({ component: info.component, scale: info.scale });
    if (!plan.show) return { paint: { ...info.boxPx, w: 0, h: 0 }, skipped: plan.reason || "太阳页没有素材" };
    const phase = info.sunPhase === "sunset" ? "sunset" : "sunrise";
    for (const icon of plan.icons) {
      if (icon.role === "sunrise" || icon.role === "sunset") {
        if (icon.role !== phase) continue;
      }
      const image = info.iconAssets instanceof Map ? info.iconAssets.get(icon.image) : null;
      if (!image) continue;
      /* 图标位置是母版坐标 ⇒ 乘画布比例（宽度/高度已在计划里缩好）。 */
      const k = Number(icon.scale) > 0 ? Number(icon.scale) : 1;
      const x = icon.point.x * k;
      const y = icon.point.y * k;
      ctx.save();
      ctx.drawImage(image, x, y, Math.max(1, icon.width), Math.max(1, icon.height));
      ctx.restore();
    }
    const hours = phase === "sunset" ? plan.samples.sunsetHour : plan.samples.sunriseHour;
    const minutes = phase === "sunset" ? plan.samples.sunsetMinute : plan.samples.sunriseMinute;
    paintFirmwareDigits(ctx, { ...info, boxPx: plan.hour }, hours, { slots: 2 });
    paintFirmwareDigits(ctx, { ...info, boxPx: plan.minute }, minutes, { slots: 2 });
    paintFirmwareDigits(ctx, { ...info, boxPx: plan.angle }, plan.samples.angle, { slots: 2 });
    return { paint: plan.chart };
  }
  /* FX-1352/1353：气压 / 潮汐页 —— 柱/线样例 + 图标 + 样例读数；没有素材什么都不画。
     ⚠ 数值由手机同步，预览只是样例（面板写明）；「无数据」画 nodata 遮罩，不画假柱子。 */
  if (pageId === "barometer" || pageId === "tide") {
    const plan = baroTidePreviewPlan({ component: info.component, scale: info.scale, noData: info.chartNoData === true });
    if (!plan.show) return { paint: { ...info.boxPx, w: 0, h: 0 }, skipped: plan.reason || "缺素材" };
    const asset = (key) => (key && info.iconAssets instanceof Map ? info.iconAssets.get(key) : null);
    const chart = plan.chart;
    const bg = asset(plan.assets.background);
    if (bg) ctx.drawImage(bg, chart.x, chart.y, Math.max(1, chart.w), Math.max(1, chart.h));
    /* 遮罩是「柱状区域」的蒙版：先铺遮罩，再画柱子（与官方包同观感）。 */
    const mask = asset(plan.assets.mask);
    if (mask) ctx.drawImage(mask, chart.x, chart.y, Math.max(1, chart.w), Math.max(1, chart.h));
    if (plan.noData) {
      const nodata = asset(plan.noDataImage);
      if (nodata) ctx.drawImage(nodata, chart.x, chart.y, Math.max(1, chart.w), Math.max(1, chart.h));
    } else if (chart.w > 0 && chart.h > 0) {
      /* 固定样例柱（7 根）：最后的柱子用选中色，其余未选中色。 */
      const count = plan.bars.length;
      const slot = Math.max(2, (plan.barWidth + plan.barGap));
      const width = Math.max(1, Math.min(plan.barWidth, Math.max(1, chart.w / count)));
      for (let index = 0; index < count; index += 1) {
        const ratio = plan.bars[index];
        const height = Math.max(1, Math.round(chart.h * ratio));
        const x = chart.x + index * Math.min(slot, chart.w / count) + Math.max(0, (Math.min(slot, chart.w / count) - width) / 2);
        ctx.fillStyle = index === 2 ? plan.selectedColor : plan.unselectedColor;
        ctx.fillRect(x, chart.y + chart.h - height, width, height);
      }
    }
    if (!plan.hideValue) {
      const image = info.iconAssets instanceof Map ? info.iconAssets.get(plan.image) : null;
      if (image) {
        const k = plan.scale;
        ctx.save();
        ctx.drawImage(image, plan.icon.point.x * k, plan.icon.point.y * k, Math.max(1, plan.icon.width), Math.max(1, plan.icon.height));
        ctx.restore();
      }
      paintFirmwareDigits(ctx, { ...info, boxPx: plan.value }, plan.sample, { slots: [...String(plan.sample)].length });
    }
    return { paint: plan.chart };
  }
  const page = DESIGN_CHART_PAGES.find((item) => item.id === pageId);
  if (!page || page.status !== "done") return true;
  const prefs = info.binding?.chartReadouts && typeof info.binding.chartReadouts === "object" ? info.binding.chartReadouts : {};
  const sources = page.sources
    .map((id) => DESIGN_CHART_SOURCES.find((item) => item.id === id))
    .filter((source) => source && prefs[source.id] !== false);
  if (!sources.length) return true;
  const width = Math.max(1, info.boxPx.w / sources.length);
  for (const [index, source] of sources.entries()) {
    const text = String(source.sample ?? "");
    paintFirmwareDigits(ctx, {
      ...info,
      boxPx: { ...info.boxPx, x: info.boxPx.x + width * index, w: width },
      value: { text },
    }, text, { slots: text.length });
  }
  return { paint: { ...info.boxPx } };
}

/**
 * FX-1638：控件槽「日期」预览 = 星期 / 月 / 日 三块，几何与编译同一份
 * （`controlDateBoxes`）。周/月用日期画笔的标签逻辑（模板字模优先），日永远数字。
 */
function paintControlDate(ctx, info) {
  const b = info.binding || {};
  const lang = controlDateLanguageOf(b);
  const labelStyle = String(info.style?.labelStyle || "upper");
  const parts = info.value?.controlDate || controlDatePartsAt(info.at || new Date(), lang, labelStyle);
  const boxes = controlDateBoxes(info.boxPx);
  const paintPart = (box, bindingPatch, text, stateIndex) => RENDER_PAINTERS.date(ctx, {
    ...info,
    boxPx: box,
    binding: { ...b, ...bindingPatch, language: lang },
    value: { text, stateIndex },
    style: { ...(info.style || {}), labelStyle },
  });
  const week = paintPart(boxes.week, { part: "weekday", showWeekday: true }, parts.week, parts.weekIndex);
  const month = paintPart(boxes.month, { part: "month", showWeekday: false, monthFormat: "digits" }, parts.month, parts.monthIndex);
  const day = paintPart(boxes.day, { part: "day", showWeekday: false }, parts.day, null);
  const paints = [week, month, day].map((x) => x?.paint).filter(Boolean);
  const x = Math.min(...paints.map((p) => p.x));
  const y = Math.min(...paints.map((p) => p.y));
  const right = Math.max(...paints.map((p) => p.x + p.w));
  const bottom = Math.max(...paints.map((p) => p.y + p.h));
  return { paint: { x, y, w: right - x, h: bottom - y } };
}

/**
 * FX-2655：控件槽双值时间的数字格高（画布 px）—— 冒号按它而不是按 style.fontSize 画。
 * 与 paintFirmwareDigits 的取字体顺序一致：官方字模 → 源模板字模 → 画布字（整族墨迹格高）。
 */
function controlTimeDigitHeight(ctx, info, style, scale) {
  const official = officialEntryOf(info);
  if (official && official.kind === "digits") return officialCell(info, official).h;
  const template = templateRole(info, "digits");
  const usesTemplate = templateSourceOf(info) === "template" || Boolean(officialRefOf(info));
  if (usesTemplate && template) return templateCell(info, template).h;
  const face = faceFromStyle(style);
  if (!face.fontSize) return 0;
  const canvasFace = { ...face, fontSize: face.fontSize * scale };
  return cellSizeFromInk(digitInkBox(ctx, canvasFace, { expandItalic: true })).height;
}

/**
 * 控件槽的双值时间（运动时长 1:24 / 日出 6:30 / 日落 19:45）。
 * 与内核同一条几何：值盒切成时/分两段（中间留 gap），时数字右对齐、分数字左对齐，
 * 冒号画在两段中点 —— 因此冒号永远不会压在数字上。
 */
function paintControlTime(ctx, info) {
  const style = info.style || {};
  const text = String(info.value?.text || "");
  const [hourText = "", minuteText = ""] = text.split(":");
  const base = textInfoAfterMetricIcon(info).boxPx;
  const split = controlValueSplit(base);
  const scale = Number(info.scale) > 0 ? Number(info.scale) : 1;
  /* FX-1929：导入稿自带 `controlSlots[].partRects`（源包时/分两段矩形，绝对坐标）时，
     预览也必须用这两段，不能再按整体盒一分为二 —— 编译是原样透传的，两边才能对上。 */
  const fromSlot = controlSlotParts(info.binding, controlPreviewOf(info.binding), { scale, mode: info.mode });
  const hourBox = fromSlot.hour || split.hour;
  const minuteBox = fromSlot.minute || split.minute;
  const hourAlign = fromSlot.hour?.align || "right";
  const minuteAlign = fromSlot.minute?.align || "left";
  const colonX = fromSlot.hour && fromSlot.minute
    ? ((fromSlot.hour.x + fromSlot.hour.w) + fromSlot.minute.x) / 2
    : split.colonX;
  const digitsOf = (value) => String(value || "").replace(/[^\d]/g, "");
  const hourDigits = digitsOf(hourText) || "0";
  const minuteDigits = digitsOf(minuteText) || "00";
  const hour = paintFirmwareDigits(ctx, { ...info, boxPx: hourBox, style: { ...style, align: hourAlign } },
    hourDigits, { slots: Math.max(1, hourDigits.length) });
  const minute = paintFirmwareDigits(ctx, { ...info, boxPx: minuteBox, style: { ...style, align: minuteAlign } },
    minuteDigits, { slots: 2 });
  /* FX-2655：冒号用内核同款两个圆点（`renderControlColonIcon`），高度跟数字格高走：
     宽 = 半格字宽、半径 = min(宽×0.3, 高×0.08)、圆点在 0.32/0.72 —— 不再按可能错位的
     style.fontSize 画，也不会比数字大一圈（预览与编译 fallback 同一份几何）。 */
  const digitHeight = controlTimeDigitHeight(ctx, info, { ...DEFAULT_TEXT_STYLE, ...style }, scale);
  const fallbackHeight = Math.max(8, (Number(style.fontSize) || 40) * scale * 0.78);
  const colonCellHeight = digitHeight > 0 ? digitHeight : fallbackHeight;
  const color = colorOf(style, "color", info.warnings) || "#FFFFFF";
  const cx = colonX;
  const cy = ((hourBox.y + hourBox.h / 2) + (minuteBox.y + minuteBox.h / 2)) / 2;
  ctx.save();
  /* FX-2662：先认源包 `control_colon_icon` PNG（CorosLink `renderSelectableColonSprite`：
     有源图就按原图比例缩到数字格高、染成组件颜色贴上去；没图才自绘两个圆点）。
     以前一律自绘大圆点，FOCUS 390 的 7×39 源冒号在预览里被换成 2 倍粗、间距 0.18h 的白点。 */
  const colonImage = info.iconAssets instanceof Map ? info.iconAssets.get("control_colon_icon") : null;
  const colonW = Number(colonImage?.naturalWidth || colonImage?.width) || 0;
  const colonH = Number(colonImage?.naturalHeight || colonImage?.height) || 0;
  if (colonImage && colonW > 0 && colonH > 0) {
    const drawH = colonCellHeight;
    const drawW = Math.max(1, drawH * (colonW / colonH));
    const tinted = typeof info.createCanvas === "function" ? tintedImage(colonImage, color, 1, info.createCanvas) : null;
    ctx.drawImage(tinted || colonImage, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
    ctx.restore();
    return { paint: { x: base.x, y: base.y, w: base.w, h: base.h } };
  }
  const { radius, offset } = controlColonMetrics(colonCellHeight);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy - offset, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy + offset, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return { paint: { x: base.x, y: base.y, w: base.w, h: base.h } };
}

/**
 * type → 绘制函数。**唯一登记处**，与 `DESIGN_COMPONENT_TYPES` 一一对应（判据钉住）。
 */
export const RENDER_PAINTERS = {
  /* FX-1288：指针时钟（固件画；这里只做预览）。三根针共用轴心 = box 中心，
     **针尖朝 12 点**（固件绕 PNG 中心旋转，所以预览的几何必须与发布烘焙一致）。 */
  analog(ctx, info) {
    const { boxPx, style, binding, value, warnings } = info;
    const at = value?.at instanceof Date ? value.at : null;
    if (!at) warnings.push("ANALOG_TIME_MISSING: 指针时钟没有拿到时间，预览按 00:00 画");
    const now = at || new Date(Date.UTC(2000, 0, 1, 0, 0, 0));
    const k = Math.max(0.1, Number(info.scale) || 1);
    /* V2-12：默认 baton 导出时以**整屏宽**为脸宽（faceWidth = 目标分辨率）；
       预览必须用同一比例，否则针会短 4 倍。导入稿按原图像素画，不受这里影响。 */
    const masterW = Number(info.master?.width) || 800;
    const faceSpan = Math.max(1, masterW * k);
    const handScale = Math.max(0.4, Math.min(2, Number(binding.handScale) || 1));
    const cx = boxPx.x + boxPx.w / 2;
    const cy = boxPx.y + boxPx.h / 2;
    /* G34J：固件 `time_center_pos` 是整数，预览轴心也取同一整数。 */
    const px = Math.round(cx), py = Math.round(cy);
    const SHAPES = {
      hour: { length: 0.25, tail: 0.045, base: 0.042, tip: 0.03 },
      minute: { length: 0.39, tail: 0.045, base: 0.032, tip: 0.02 },
      second: { length: 0.43, tail: 0.11, base: 0.009, tip: 0.009 },
    };
    const drawHand = (shape, angleDeg, color) => {
      const length = shape.length * faceSpan * handScale;
      const tail = shape.tail * faceSpan * handScale;
      const base = Math.max(2 * k, shape.base * faceSpan * handScale);
      const tip = Math.max(2 * k, shape.tip * faceSpan * handScale);
      const inset = tip / 2;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(((angleDeg % 360) * Math.PI) / 180);
      ctx.beginPath();
      ctx.moveTo(-(base - tip) / 2, tail - inset);
      ctx.lineTo(0, -length + inset);
      ctx.lineTo((base - tip) / 2, tail - inset);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineJoin = "round";
      ctx.lineWidth = tip;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };
    /* FX-1520k：导入稿带的是**原包指针 PNG**（本机素材）。固件绕图片几何中心旋转，
       所以这里也绕轴心旋转、按原图像素（除以源屏再乘母版）画，绝不拿默认 baton 冒充。 */
    const handImageOf = (role) => {
      const ref = style?.hands && typeof style.hands === "object" ? style.hands[role] : null;
      const id = String(ref?.assetId || "").trim();
      if (!id) return null;
      const asset = info.assets instanceof Map ? info.assets.get(id) : null;
      if (!asset || !asset.image) return null;
      const nativeScreen = Number(ref.screen) || 0;
      const ratio = nativeScreen > 0 ? masterW / nativeScreen : 1;
      const w = Math.max(1, (Number(asset.width) || 1) * ratio) * k;
      const h = Math.max(1, (Number(asset.height) || 1) * ratio) * k;
      return { image: asset.image, w, h };
    };
    const drawHandImage = (art, angleDeg) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(((angleDeg % 360) * Math.PI) / 180);
      ctx.drawImage(art.image, Math.round(-art.w / 2), Math.round(-art.h / 2), art.w, art.h);
      ctx.restore();
    };
    const drawCenterImage = (art) => {
      ctx.drawImage(art.image, Math.round(px - art.w / 2), Math.round(py - art.h / 2), art.w, art.h);
    };
    /* 上游 `(S + ms/1000) * 6`：秒针要有毫秒精度（03:15:30.750 ⇒ 184.5°）。 */
    const ms = now.getUTCMilliseconds();
    const seconds = now.getUTCSeconds() + ms / 1000;
    const minutes = now.getUTCMinutes() + seconds / 60;
    const hours = (now.getUTCHours() % 12) + minutes / 60;
    const hourColor = hexColorOf(style.color) || "#FFFFFF";
    const minuteColor = hourColor;
    const secondColor = hexColorOf(style.secondColor) || "#51E0B5";
    const hourArt = handImageOf("hour");
    const minuteArt = handImageOf("minute");
    const center1Art = handImageOf("center1");
    const secondArt = handImageOf("second");
    const capArt = handImageOf("cap");
    const showHour = binding.showHour !== false;
    const showMinute = binding.showMinute !== false;
    const showCenter = style.showCenter !== false;
    if (showHour) { if (hourArt) drawHandImage(hourArt, hours * 30); else drawHand(SHAPES.hour, hours * 30, hourColor); }
    if (showMinute) { if (minuteArt) drawHandImage(minuteArt, minutes * 6); else drawHand(SHAPES.minute, minutes * 6, minuteColor); }
    /* 上游叠放顺序：hour → minute → center1 → second → center2（showCenter=false 时两层中心都不画）。 */
    if (showCenter) {
      if (center1Art) drawCenterImage(center1Art);
      if (binding.showSecond !== false) {
        if (secondArt) drawHandImage(secondArt, seconds * 6); else drawHand(SHAPES.second, seconds * 6, secondColor);
      }
      if (capArt) {
        drawCenterImage(capArt);
      } else if (!center1Art) {
        /* 默认圆盖与导出 renderCap 同一几何：外层 style.color、内圈 45% 用 secondColor。
           源稿已经有 center1 层时绝不补默认圆盖（上游顺序里它们是各自独立的层）。 */
        const targetScreen = Number(info.screen) || masterW;
        const radius = Math.max(3 * faceSpan / targetScreen, 0.028 * faceSpan * handScale);
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fillStyle = hourColor;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py, radius * 0.45, 0, Math.PI * 2);
        ctx.fillStyle = secondColor;
        ctx.fill();
      }
    } else if (binding.showSecond !== false) {
      if (secondArt) drawHandImage(secondArt, seconds * 6); else drawHand(SHAPES.second, seconds * 6, secondColor);
    }
    return { paint: { x: cx - faceSpan / 2, y: cy - faceSpan / 2, w: faceSpan, h: faceSpan } };
  },
  /* FX-1520m：固件状态图标（蓝牙 / 勿扰）。预览只画**当前状态那一帧**（`binding.state`），
     上表由固件按连接状态自己切 —— 所以这里不烘、不改图。 */
  stateIcon(ctx, info) {
    const b = info.binding || {};
    const frames = b.frames && typeof b.frames === "object" ? b.frames : {};
    const modeSlot = String(b.kind || "") === "no_disturb" ? "sleep" : "airplane";
    /* V2-11：状态预览顺序 on → off → 模式位（airplane/sleep）；state=2 画模式帧。 */
    const slot = Number(b.state) === 2 && frames[modeSlot]
      ? modeSlot
      : (Number(b.state) === 1 && frames.off ? "off" : (frames.on ? "on" : "off"));
    const frame = frames[slot] || null;
    const assetId = String(frame?.assetId || "").trim();
    const asset = assetId && info.assets instanceof Map ? info.assets.get(assetId) : null;
    if (!asset || !asset.image) {
      info.warnings.push(`STATE_ICON_FRAME_MISSING: ${info.component?.id || "stateIcon"} 没有可画的帧（kind=${b.kind || ""}）`);
      return { paint: { x: info.boxPx.x, y: info.boxPx.y, w: 0, h: 0 }, skipped: "没有图标帧" };
    }
    const box = info.boxPx;
    /* 保持原图比例，放在盒子的左上角（固件按 pos 贴图，不缩放）。 */
    const iw = Math.max(1, Number(asset.width) || 1);
    const ih = Math.max(1, Number(asset.height) || 1);
    const k = Math.min(box.w / iw, box.h / ih) || 1;
    const w = iw * k;
    const h = ih * k;
    ctx.drawImage(asset.image, box.x, box.y, w, h);
    return { paint: { x: box.x, y: box.y, w, h } };
  },

  time(ctx, info) {
    const b = info.binding || {};
    const raw = String(info.value.text || "");
    const digits = raw.replace(/[^\d]/g, "");
    const part = b.part === "hours" || b.part === "minutes" || b.part === "seconds" ? b.part : "hourMinute";
    const slots = part === "hourMinute" ? (b.showSeconds ? 6 : 4) : 2;
    /* FX-2704：12 小时制的 AM/PM 跟着 `showAmPmIcon` 所在层画（拆分后是最后一层），
       拆分布局才会显示成 `03:08 PM` 而不是挤在小时后的 `03PM08`。 */
    const suffix = (b.showAmPmIcon === true || (b.timeFormat === "12" && part === "hourMinute"))
      ? (/\b(AM|PM)\b/i.exec(raw)?.[1] || "")
      : "";
    const painted = paintFirmwareDigits(ctx, info, digits.slice(0, slots), {
      /* FX-1233：勾了「隐藏固件冒号」时预览也不画，避免和独立冒号层叠成两个。 */
      slots, colonAt: part === "hourMinute" && b.hideColon !== true ? 2 : -1, suffix, suffixAt: "block",
      /* FX-1191：时间字模扩边 + 槽位补偿，效果完整（别的数字只能裁切）。 */
      effectsExpand: true,
    });
    /* FX-2632：不再给源稿小时层叠画源包冒号 —— 官方导入稿的 `colon_icon` 在
       Link / 手表上不会自己冒出一个冒号，预览只画固件真正会画的
       （hourMinute + hideColon !== true 时由数字帧间固件冒号口径负责）。 */
    return painted;
  },

  number(ctx, info) {
    paintIcon(ctx, info);
    const b = info.binding || {};
    const metric = String(b.metric || "");
    /* FX-2672：独立图标层只画图标，不写数字键/不画数字。 */
    if (b.iconOnly === true) return { paint: { ...info.boxPx } };
    /* FX-1363：勾了「显示图标」时，文字盒子让出图标那一段（与烘焙/编译同一份几何）。 */
    const textInfo0 = textInfoAfterMetricIcon(info);
    /* FX-1354：UV / AQI 的真实等级帧（预览按 stateSamples 选帧；没有帧就不画）。 */
    if (metric === "weather_uv" || metric === "weather_aqi") {
      const kind = metric === "weather_uv" ? "uv" : "aqi";
      const index = Math.max(0, Math.round(Number(info.stateSamples?.[kind]) || 0));
      const image = info.iconAssets instanceof Map ? info.iconAssets.get(`stateframe:${kind}:${index}`) : null;
      if (image) {
        const iw = Math.max(1, Number(image.width || image.naturalWidth) || 1);
        const ih = Math.max(1, Number(image.height || image.naturalHeight) || 1);
        const size = Math.max(4, Math.min(info.boxPx.h * 0.72, info.boxPx.w * 0.28));
        const k = Math.min(size / iw, size / ih);
        ctx.save();
        ctx.drawImage(image, info.boxPx.x + 2, info.boxPx.y + (info.boxPx.h - ih * k) / 2, iw * k, ih * k);
        ctx.restore();
      }
    }
    /* FX-1247：状态图标没有数字，画完图标就结束。 */
    if (metric.startsWith("status_")) return true;
    /* FX-1251：图表页画多个读数样例；不画单个数字。 */
    if (metric === "chart_page") return paintChartPage(ctx, info);
    /* FX-1638：控件槽当前预览的是“日期”时，画星期/月/日三块（不是一串数字）。 */
    if (metric === "complication" && controlPreviewOf(b) === "date") return paintControlDate(ctx, info);
    /* FX-1927：控件槽预览的是运动时长 / 日出 / 日落时，按「时:分」画，冒号在两段之间。 */
    if (metric === "complication" && isControlTimeMetric(controlPreviewOf(b))) return paintControlTime(ctx, info);
    const solar = metric === "sunrise" || metric === "sunset";
    const digits = String(info.value.text || "").replace(/[^\d]/g, "");
    const suffix = b.showUnit === true ? String(b.unit || METRIC_UNITS[b.metric] || "") : "";
    /* FX-1246：日出/日落时间按 HH:MM 显示（固件是 hour/minute 两个 rect + 冒号）；
       开了图标时文字盒子右移，和固件一样不压住图标。 */
    let textInfo = textInfo0;
    if (solar) {
      const on = (metric === "sunrise" ? b.showSunriseIcon : b.showSunsetIcon) === true;
      const set = info.style?.iconSet;
      const key = set ? `iconset:${set.kind === "sunrise" ? set.set?.id : set.set?.id}` : "";
      if (on && key && info.iconAssets instanceof Map && info.iconAssets.get(key)) {
        const scale = clampIconScale(info.style?.iconScale);
        const size = Math.max(4, Math.min(info.boxPx.h * 0.72, info.boxPx.w * 0.28) * scale);
        const gap = 6 * (Number(info.scale) || 1);
        textInfo = { ...info, boxPx: { ...info.boxPx, x: info.boxPx.x + size + gap, w: Math.max(1, info.boxPx.w - size - gap) } };
      }
    }
    const painted = paintFirmwareDigits(ctx, textInfo, digits, solar ? { slots: digits.length, colonAt: 2 } : { slots: digits.length, suffix });
    /* FX-1969：固定读数的百分号（体能/压力/睡眠评分）画在数字右侧，和固件一致。 */
    const pctId = String(info.style?.percentIconAssetId || "").trim();
    const pctEntry = pctId && info.assets ? info.assets.get(pctId) : null;
    if (pctEntry?.image && !solar) {
      const scale = Number(info.scale) || 1;
      const size = info.style?.percentIconSize && typeof info.style.percentIconSize === "object" ? info.style.percentIconSize : null;
      const w = Math.max(1, Math.round((Number(size?.w) || Number(pctEntry.width) || 1) * scale));
      const h = Math.max(1, Math.round((Number(size?.h) || Number(pctEntry.height) || 1) * scale));
      const gap = Math.max(0, Math.round(2 * scale));
      const x = Math.round(painted.paint.x + painted.paint.w + gap);
      const y = Math.round(painted.paint.y + (painted.paint.h - h) / 2);
      ctx.drawImage(pctEntry.image, x, y, w, h);
    }
    return painted;
  },

  heartRate(ctx, info) {
    paintIcon(ctx, info);
    const b = info.binding || {};
    if (b.iconOnly === true) return { paint: { ...info.boxPx } };
    const digits = String(info.value.text || "").replace(/[^\d]/g, "");
    const suffix = b.showUnit === true ? String(b.unit || METRIC_UNITS.heartRate || "") : "";
    /* FX-1363：与 number 同一条让位规则。 */
    return paintFirmwareDigits(ctx, textInfoAfterMetricIcon(info), digits, { slots: digits.length, suffix });
  },

  date(ctx, info) {
    const b = info.binding || {};
    const text = String(info.value.text || "");
    const part = b.showWeekday ? "weekday" : b.part;
    const labels = part === "weekday"
      || (part === "month" && b.monthFormat === "labels");
    if (labels) {
      const lang = String(b.language || DEFAULT_DATE_LANGUAGE);
      const roleName = part === "weekday" ? "week" : "month";
      /* FX-1192：官方字体是用户挑的另一套字形，优先于源模板。 */
      /* FX-2784：标签 rect 同样按目标屏整数像素落点。 */
      const entry = officialEntryOf(info);
      const labelInfo = entry && entry.kind === roleName
        ? quantizedDateInfo(info, { labelRole: roleName, digits: 1 })
        : info;
      const official = paintOfficialLabel(ctx, labelInfo, text, roleName);
      if (official) return official;
      if (officialRefOf(info)) warnOfficialUnavailable(info);
      const painted = paintTemplateLabel(ctx, info, text, part === "weekday" ? `week_${lang}` : `month_${lang}`);
      if (painted) return painted;
      return paintDateLabels(ctx, info, text, part === "weekday" ? "week" : "month", b.language);
    }
    if (!part || part === "monthDay") {
      /* 发布端把 monthDay 拆成 month + day 两个半盒；预览也按半盒画，不能画成一整串 "03/14"。 */
      const [monthText, dayText] = text.split("/");
      /* FX-2784：两个半盒各自按设备像素 rect 落点（与编译 addDatePart("month"/"day") 同口径）。 */
      const dev = info.deviceBox && ["x", "y", "w", "h"].every((axis) => Number.isFinite(Number(info.deviceBox[axis]))) ? info.deviceBox : null;
      const ts = Number(info.targetScreen) || 0;
      const devBox800 = dev && ts > 0 ? boxDeviceToAuthoring800(dev, ts) : null;
      const devHalf = devBox800 ? Math.max(1, (Number(devBox800.w) || 0) / 2) : 0;
      const left = devBox800
        ? quantizedDateInfo(info, { digits: 2, authoringBox: { ...devBox800, w: devHalf } })
        : quantizedDateInfo(info, { digits: 2, box: (() => { const rawBox = rawCanvasBoxOf(info); return { ...rawBox, w: rawBox.w / 2 }; })() });
      const right = devBox800
        ? quantizedDateInfo(info, { digits: 2, authoringBox: { ...devBox800, x: (Number(devBox800.x) || 0) + devHalf, w: devHalf } })
        : quantizedDateInfo(info, { digits: 2, box: (() => { const rawBox = rawCanvasBoxOf(info); return { ...rawBox, x: rawBox.x + rawBox.w / 2, w: rawBox.w / 2 }; })() });
      const a = paintFirmwareDigits(ctx, left, String(monthText || "").replace(/[^\d]/g, ""), { slots: 2 });
      const c = paintFirmwareDigits(ctx, right, String(dayText || "").replace(/[^\d]/g, ""), { slots: 2 });
      return { paint: { x: a.paint.x, y: a.paint.y, w: c.paint.x + c.paint.w - a.paint.x, h: Math.max(a.paint.h, c.paint.h) } };
    }
    const digits = text.replace(/[^\d]/g, "");
    /* FX-2784：单月/单日同样按目标屏整数像素 rect 落点。 */
    return paintFirmwareDigits(ctx, quantizedDateInfo(info, { digits: 2 }), digits, { slots: digits.length });
  },

  text(ctx, info) {
    // 烘焙组件：表上不变（doc :202-203），预览也就当静态文本画。
    return paintTextComponent(ctx, info, info.binding.content);
  },

  battery(ctx, info) {
    const iconOnly = info.binding?.iconOnly === true;
    /* FX-1520v：源包只有百分比、没有电池图标时（`showIcon === false`）——
       画布也不许凭模板/默认帧画一个图标，否则又变成「Link 没有、我们有」。 */
    if (info.binding && info.binding.showIcon === false) {
      const digitsOnly = String(info.value?.text || "").replace(/[^\d]/g, "");
      return paintFirmwareDigits(ctx, info, digitsOnly, { slots: digitsOnly.length });
    }
    /* FX-1450：电量可以改用**静态图标**（图标库），不用导入 12 帧。
       静态图标由 `paintIcon` / `drawDesignIcons` 走与步数/心率同一条通道，
       数字仍按固件字模画，两者的大小/颜色/位置各自独立。 */
    if (String(info.binding?.iconMode || "") === "static") {
      paintIcon(ctx, info);
      const slot = metricIconSlot(info.boxPx, {
        iconScale: info.style?.iconScale,
        dx: (Number(info.style?.iconOffsetX) || 0) * info.scale,
        dy: (Number(info.style?.iconOffsetY) || 0) * info.scale,
      });
      /* FX-2672：独立图标层直接用层盒子（与 drawDesignIcons / paintIcon 同一盒）。 */
      const icon = iconOnly
        ? { x: info.boxPx.x, y: info.boxPx.y, w: info.boxPx.w, h: info.boxPx.h }
        : { x: slot.x, y: slot.y, w: slot.size, h: slot.size };
      if (iconOnly || info.binding.showPercent !== true || !info.value.text) return { paint: icon };
      const textInfo = textInfoAfterMetricIcon(info);
      const digits = String(info.value.text || "").replace(/[^\d]/g, "");
      const result = paintFirmwareDigits(ctx, textInfo, digits, { slots: digits.length });
      return { paint: { x: icon.x, y: Math.min(icon.y, result.paint.y), w: info.boxPx.x + info.boxPx.w - icon.x, h: Math.max(icon.h, result.paint.h) } };
    }
    /* FX-1170：12 帧电量图标（00 充电 / 01 空 / 02–11 = 10%–100%）。
       预览按采样值画同一套帧；发布时字库帧进包，config 写 battery_icon_dir。 */
    const style = { ...DEFAULT_TEXT_STYLE, ...(info.style || {}) };
    /* FX-1913：电量图标颜色 = 「图标颜色」优先，没设才跟随文字颜色。 */
    const color = colorOf({ ...style, color: style.iconColor || style.color }, "color", info.warnings) || "#FFFFFF";
    /* FX-1230：电量 12 帧图标的大小/位置（与 number/heartRate 的静态图标同一口径）。
       固件按帧尺寸贴图、`battery_icon_pos` 定位，所以放大帧 + 平移 pos 两边一致。 */
    const iconScale = clampIconScale(style.iconScale);
    const dx = (Number(style.iconOffsetX) || 0) * info.scale;
    const dy = (Number(style.iconOffsetY) || 0) * info.scale;
    const percent = Number.isFinite(Number(info.value.value)) ? Number(info.value.value) : Number(info.binding.percent) || 0;
    /* FX-1661：与 CorosLink 默认电池帧同尺寸 —— 宽 = 屏宽 7.5%，高 = 宽 × 50%。
       FX-1666：与导出 `renderBatteryFrames()` **同一套取整**（先取整宽，再高 = 宽×50%），
       预览不再用 29.25×14.625 这种小数去跟 29×15 的帧比。 */
    const screenPx = Number(info.screen) > 0 ? Number(info.screen) : (Number(info.master?.width) || 800);
    const iconW = Math.max(12, Math.round(screenPx * 0.075 * iconScale));
    const iconH = Math.max(6, Math.round(iconW * 0.5));
    const iconBox = {
      x: info.boxPx.x + dx,
      y: info.boxPx.y + (info.boxPx.h - iconH) / 2 + dy,
      w: iconW,
      h: iconH,
    };
    /* FX-1177：表上是**12 帧量化**（00 充电 / 01 0% / 02–11 = 10%…100%）。
       预览必须画同一帧，否则 82% 的预览是 82%、表上是 80% —— 差一格就是差一格。
       数字本身仍显示真实百分比（固件画的是实时值）。
       V2-11：charging=true 时固件贴 00 充电帧，预览同样取 0；边界 0/9/10/99/100 夹到 01–11。 */
    const raw = Math.max(0, Math.min(100, percent));
    const pctIndex = raw >= 100 ? 11 : 1 + Math.floor(raw / 10);
    const framePercent = pctIndex <= 1 ? 0 : (pctIndex - 1) * 10;
    const stateIndex = batteryFrameIndexOf(percent, info.binding?.charging === true);
    /* FX-1180：模板字模模式直接贴模板的 12 帧电池图标（与表上同一批 PNG）。
       FX-1192：官方字体只有数字/星期/月份，没有电量图标 ⇒ 电量条仍用模板的 12 帧
       （发布时编译器也会按 `<fontId>__battery` 找不到而回退模板，预览必须同口径）。 */
    const templateBattery = templateRole(info, "battery");
    const useOfficial = Boolean(officialEntryOf(info));
    /* FX-1666：内置电池 = 永远用 12 格自绘帧，忽略导入/模板/静态图。
       站长要的就是「内置图标 → 自动 12 帧」，不再被旧的 12 张相同图或模板帧盖掉。 */
    const forceBuiltin = String(info.binding?.iconMode || "") === "builtin";
    const imported = Array.isArray(info.batteryFrames) ? info.batteryFrames.filter(Boolean) : [];
    /* FX-1520w：导入稿的电池图标有**绝对位置**（style.iconAt ← battery_icon_pos），
       画布必须照它画（否则「图标+百分比」的表盘预览会跟表上错位）。 */
    const iconAt = style.iconAt && typeof style.iconAt === "object" && Number.isFinite(Number(style.iconAt.x))
      ? style.iconAt : null;
    let icon;
    if (!forceBuiltin && imported.length) {
      /* FX-1269 / FX-1346：本机导入的 12 帧（00 充电 / 01 0% / 02–11 …）；
         尺寸由 `batteryFrameSizeFor()` 统一决定（native / height / scale 三模式），
         与发布导出帧同一口径。masterHeight × canvas/800 = 画布像素。 */
      const idx = Math.max(0, Math.min(imported.length - 1, stateIndex));
      const frame = imported[idx];
      const sizing = batteryFrameSizeFor({
        frame, style,
        screen: info.screen || info.master?.width || 800,
        masterSize: info.master?.width || 800,
        /* FX-1604：画布上的 `style.fontSize` 已经是**母版口径**（466），
           不能按 800 再缩一次 —— 那会让导入的电池图标只有该有的大小的 58%。 */
        fontBasis: info.master?.width || 800,
      });
      /* FX-2185（站长 2026-12-11：「点开是什么样，编辑就是什么样」）：
         源包电量图标的**原始帧高**存在 `style.iconAt.size`（来自 `battery_icon_pos` 的帧高，
         FX-1520t 已经换算到母版）。它就是固件贴图的实际大小，优先于
         「按 fontSize 推」——否则 12 帧电量条会被缩成一个小方块（390 上 237px → 26px）。 */
      const sourceH = Number(frame?.naturalHeight || frame?.height || 0);
      const sourceW = Number(frame?.naturalWidth || frame?.width || 0);
      const atSize = Number(iconAt?.size) > 0 ? Number(iconAt.size) : 0;
      const ch = atSize
        ? Math.max(1, Math.round(atSize * info.scale))
        : Math.max(1, Math.round(sizing.masterHeight * info.scale));
      const cw = atSize
        ? Math.max(1, Math.round(ch * (sourceW > 0 && sourceH > 0 ? sourceW / sourceH : (sizing.masterWidth / Math.max(1, sizing.masterHeight)))))
        : Math.max(1, Math.round(sizing.masterWidth * info.scale));
      const x = iconAt ? Math.round(Number(iconAt.x) * info.scale) : Math.round(info.boxPx.x + dx);
      const y = iconAt ? Math.round(Number(iconAt.y) * info.scale) : Math.round(info.boxPx.y + (info.boxPx.h - ch) / 2 + dy);
      ctx.drawImage(frame, x, y, cw, ch);
      icon = { x, y, w: cw, h: ch };
    } else if (!forceBuiltin && templateBattery && (templateSourceOf(info) === "template" || useOfficial)) {
      const cell = templateCell(info, templateBattery);
      const idx = Math.max(0, Math.min(templateBattery.frames.length - 1, stateIndex));
      const cw = Math.max(1, Math.round(cell.w * iconScale));
      const ch = Math.max(1, Math.round(cell.h * iconScale));
      const x = Math.round(info.boxPx.x + dx);
      const y = Math.round(info.boxPx.y + (info.boxPx.h - ch) / 2 + dy);
      ctx.drawImage(templateBattery.frames[idx], x, y, cw, ch);
      icon = { x, y, w: cw, h: ch };
    } else if (Array.isArray(info.firmwareBatteryFrames instanceof Map ? info.firmwareBatteryFrames.get(String(info.component?.id || "")) : info.firmwareBatteryFrames) && (info.firmwareBatteryFrames instanceof Map ? info.firmwareBatteryFrames.get(String(info.component?.id || "")) : info.firmwareBatteryFrames).length) {
      /* G34G：内置 12 帧（与发布 `renderBatteryFrames` 同一份）——按帧画，不画矢量电池。 */
      const batteryFrames = info.firmwareBatteryFrames instanceof Map
        ? info.firmwareBatteryFrames.get(String(info.component?.id || ""))
        : info.firmwareBatteryFrames;
      const painted = renderFirmwareIcon(ctx, {
        frames: batteryFrames,
        index: stateIndex,
        box: iconBox,
      });
      if (!painted.ok) {
        info.warnings.push(`${painted.code}: ${info.component?.id || ""} ${painted.message}`);
        return { paint: { x: 0, y: 0, w: 0, h: 0 }, skipped: "缺电量帧（BLOCKED）" };
      }
      icon = { x: painted.x, y: painted.y, w: painted.w, h: painted.h };
    } else {
      /* drawBatteryLevel 画的是**局部盒子**（导出帧从 0,0 开始）；预览要平移到目标位置。 */
      ctx.save();
      ctx.translate(iconBox.x, iconBox.y);
      icon = drawBatteryLevel(ctx, { x: 0, y: 0, w: iconBox.w, h: iconBox.h }, framePercent, color, { charging: info.binding.charging === true });
      icon = { x: iconBox.x, y: iconBox.y, w: icon.w, h: icon.h };
      ctx.restore();
    }
    if (info.binding.showPercent === true && info.value.text && !iconOnly) {
      const textBox = iconAt
        ? { ...info.boxPx }
        : {
          ...info.boxPx,
          x: icon.x + icon.w + 4,
          w: Math.max(1, info.boxPx.x + info.boxPx.w - icon.x - icon.w - 4),
        };
      const result = paintFirmwareDigits(ctx, { ...info, boxPx: textBox }, String(info.value.text || "").replace(/[^\d]/g, ""), {
        slots: String(info.value.text || "").replace(/[^\d]/g, "").length,
      });
      /* FX-1967：源包的百分比符号（`battery_level_percent_icon`）画在数字右侧 ——
         固件就是这么贴的；预览少了它就会「编辑 72、表上 72%」。 */
      /* FX-1967：源包的百分比符号（`battery_level_percent_icon`）画在数字右侧 ——
         固件就是这么贴的；预览少了它就会「编辑 72、表上 72%」。 */
      const pctId = String(info.style?.percentIconAssetId || "").trim();
      const pctEntry = pctId && info.assets ? info.assets.get(pctId) : null;
      if (pctEntry?.image) {
        const scale = Number(info.scale) || 1;
        const size = info.style?.percentIconSize && typeof info.style.percentIconSize === "object" ? info.style.percentIconSize : null;
        const w = Math.max(1, Math.round((Number(size?.w) || Number(pctEntry.width) || 1) * scale));
        const h = Math.max(1, Math.round((Number(size?.h) || Number(pctEntry.height) || 1) * scale));
        const gap = Math.max(0, Math.round(2 * scale));
        const x = Math.round(result.paint.x + result.paint.w + gap);
        const y = Math.round(result.paint.y + (result.paint.h - h) / 2);
        ctx.drawImage(pctEntry.image, x, y, w, h);
      }
      return { paint: { x: icon.x, y: Math.min(icon.y, result.paint.y), w: info.boxPx.x + info.boxPx.w - icon.x, h: Math.max(icon.h, result.paint.h) } };
    }
    return { paint: icon };
  },

  image(ctx, info) {
    const { binding, boxPx, warnings } = info;
    const assetId = binding.imageId;
    if (!assetId) {
      warnings.push(`IMAGE_ID_MISSING: ${info.component.id} 的 binding.imageId 为空 ⇒ 这一条什么都不画（组件箱放进来后必须在检查器里选一张图）`);
      return { paint: { x: boxPx.x, y: boxPx.y, w: 0, h: 0 }, skipped: "没有 imageId" };
    }
    const fit = binding.fit || "contain";
    if (!DESIGN_IMAGE_FITS.includes(fit)) {
      warnings.push(`IMAGE_FIT_UNSUPPORTED: binding.fit="${fit}" 本轮只实现 ${DESIGN_IMAGE_FITS.join("/")}（依据 watchfaceStudio.ts:3519-3523 的整图居中语义，裁切类 fit 无上游确证）⇒ 按 contain 画`);
    }
    const asset = info.assets?.get(assetId);
    if (!asset) {
      warnings.push(`IMAGE_ASSET_UNAVAILABLE: ${info.component.id} 引用素材 "${assetId}" 取不到字节（包内缺件或外壳没给 load）⇒ 不画`);
      return { paint: { x: boxPx.x, y: boxPx.y, w: 0, h: 0 }, skipped: `素材 ${assetId} 取不到` };
    }
    /* FX-1264 / FX-1269：裁剪归一化；翻转、斜切、着色都只作用于这张图。 */
    const style = info.style || {};
    const cropNorm = normalizeCropRect(style.crop);
    const hasCrop = Boolean(style.crop);
    const crop = hasCrop ? {
      x: cropNorm.x * asset.width,
      y: cropNorm.y * asset.height,
      w: Math.max(1, cropNorm.w * asset.width),
      h: Math.max(1, cropNorm.h * asset.height),
    } : null;
    const rect = containRect(crop ? crop.w : asset.width, crop ? crop.h : asset.height, boxPx);
    const flipX = style.flipX === true;
    const flipY = style.flipY === true;
    const skewX = normalizeSkew(style.skewX);
    const skewY = normalizeSkew(style.skewY);
    const tint = normalizeTint(style.tintColor, style.tintStrength);
    let drawable = asset.image;
    if (tint.strength > 0) {
      const tinted = tintedImage(asset.image, tint.color, tint.strength, info.createCanvas);
      if (tinted) drawable = tinted;
      else warnings.push("TINT_UNAVAILABLE: 这个环境没有可用的离屏画布，着色只在面板里生效、画不出来（不改原图）");
    }
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    /* FX-1993（站长 2026-12-05）：「照片的样式要支持多一点」——
       圆角 / 圆形 / 描边都只作用于这张图，预览与发布同一条 painter。 */
    const roundPct = Math.max(0, Math.min(50, Number(style.imageRadius) || 0));
    const radiusPx = Math.min(rect.w, rect.h) * (roundPct / 50) * 0.5;
    const borderWidth = Math.max(0, scaled(style.imageStroke, 0, info.scale ?? 1));
    const borderColor = String(style.imageStrokeColor || "#FFFFFF");
    /* R2：带透明通道的图片先画到同坐标的透明离屏画布，再 1:1 贴回主画布。
       直接在主 ctx 把缩放后的半透明图贴到「不透明底（完整帧）」与「透明底（切片/上层）」时，
       浏览器的图像缩放/合成路径会在抗锯齿边缘给出不同 alpha（实测 4/255），
       拖动切片「底图 + 切片 + 上层」就和松手后的完整帧差几级像素；先落透明离屏可消除这种底依赖。 */
    const renderImage = (target) => {
      const imagePathOn = (c) => {
        c.beginPath();
        if (radiusPx > 0) roundedRectPath(c, rect.x, rect.y, rect.w, rect.h, radiusPx);
        else c.rect(rect.x, rect.y, rect.w, rect.h);
      };
      target.save();
      target.imageSmoothingQuality = "high";
      if (flipX || flipY || skewX || skewY) {
        target.translate(cx, cy);
        if (skewX || skewY) target.transform(1, Math.tan((skewY * Math.PI) / 180), Math.tan((skewX * Math.PI) / 180), 1, 0, 0);
        target.scale(flipX ? -1 : 1, flipY ? -1 : 1);
        target.translate(-cx, -cy);
      }
      if (radiusPx > 0) {
        imagePathOn(target);
        target.clip();
      }
      if (crop) target.drawImage(drawable, crop.x, crop.y, crop.w, crop.h, rect.x, rect.y, rect.w, rect.h);
      else target.drawImage(drawable, rect.x, rect.y, rect.w, rect.h);
      if (borderWidth > 0) {
        imagePathOn(target);
        target.strokeStyle = borderColor;
        target.lineWidth = borderWidth;
        target.stroke();
      }
      target.restore();
    };
    if (typeof info.createCanvas !== "function") {
      renderImage(ctx);
      return { paint: { ...rect } };
    }
    /* 变形后的四角范围 + 描边/抗锯齿留量，保证离屏不裁掉任何可见像素。 */
    const tx = Math.tan((skewX * Math.PI) / 180);
    const ty = Math.tan((skewY * Math.PI) / 180);
    const sx = flipX ? -1 : 1;
    const sy = flipY ? -1 : 1;
    let minX = rect.x, maxX = rect.x + rect.w, minY = rect.y, maxY = rect.y + rect.h;
    if (flipX || flipY || skewX || skewY) {
      minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
      for (const [px, py] of [[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h]]) {
        const lx = (px - cx) * sx;
        const ly = (py - cy) * sy;
        const wx = cx + lx + tx * ly;
        const wy = cy + ty * lx + ly;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
      }
    }
    const pad = Math.max(2, Math.ceil(borderWidth / 2 + 2));
    const offX = Math.floor(minX - pad);
    const offY = Math.floor(minY - pad);
    const offW = Math.max(1, Math.ceil(maxX - minX + pad * 2));
    const offH = Math.max(1, Math.ceil(maxY - minY + pad * 2));
    const off = info.createCanvas(offW, offH);
    const offCtx = off && typeof off.getContext === "function" ? off.getContext("2d", { willReadFrequently: true }) : null;
    if (!offCtx) {
      renderImage(ctx);
      return { paint: { ...rect } };
    }
    offCtx.translate(-offX, -offY);
    renderImage(offCtx);
    ctx.drawImage(off, offX, offY);
    return { paint: { ...rect } };
  },

  shape(ctx, info) {
    const { binding, boxPx, warnings } = info;
    const requested = String(binding.shape || "rect");
    const kind = DESIGN_SHAPE_KINDS.includes(requested) ? requested : "rect";
    if (requested !== kind) {
      warnings.push(`SHAPE_KIND_UNKNOWN: shape="${requested}" 不在 ${DESIGN_SHAPE_KINDS.join("/")}，退回 rect`);
    }
    const fill = colorOf(binding, "fillColor", warnings, "#FFFFFF");
    const stroke = colorOf(binding, "strokeColor", warnings);
    const scale = info.scale ?? 1;
    const strokeWidth = scaled(binding.strokeWidth, 0, scale);
    const alpha = Number.isFinite(binding.fillOpacity) ? Math.max(0, Math.min(1, binding.fillOpacity)) : 1;
    /* FX-1500：空心 = 只描边。描边色没填就用填充色；粗细没填给一个看得见的默认。 */
    const hollow = binding.hollow === true;

    ctx.save();
    if (kind === "line" || kind === "dashedLine") {
      // R02 的未确认项：线的方向与端点样式上游没有确证。这里按「盒内水平居中一条线」画，
      // 并且**明说**，不静默画一条看起来像随便选的线。
      warnings.push(`SHAPE_LINE_ASSUMED: ${info.component.id} 的 shape="${kind}" 按「盒内水平居中、粗细 strokeWidth、色取 strokeColor 否则 fillColor」画 —— 线的方向/端点上游无确证（docs/R02-STATUS.md 未确认清单）`);
      const y = boxPx.y + boxPx.h / 2;
      const lineWidth = strokeWidth || Math.max(1, boxPx.h * 0.06);
      ctx.strokeStyle = hexToRgba(stroke || fill || "#FFFFFF", alpha) || "#FFFFFF";
      ctx.lineWidth = lineWidth;
      if (kind === "dashedLine" && typeof ctx.setLineDash === "function") {
        ctx.setLineDash([Math.max(2, lineWidth * 2.2), Math.max(2, lineWidth * 1.6)]);
      }
      ctx.beginPath();
      ctx.moveTo(boxPx.x, y);
      ctx.lineTo(boxPx.x + boxPx.w, y);
      ctx.stroke();
      ctx.restore();
      // 矩形用**局部变量**算：ctx.lineWidth 在 restore() 之后会退回外层值，拿它算高度是错的。
      return { paint: { x: boxPx.x, y: y - lineWidth / 2, w: boxPx.w, h: lineWidth } };
    }

    ctx.beginPath();
    if ((kind === "ellipse" || kind === "circle") && typeof ctx.ellipse !== "function") {
      warnings.push(`SHAPE_ELLIPSE_UNSUPPORTED: 这台设备的 canvas 没有 ellipse() ⇒ 退回圆角矩形近似`);
    }
    if (kind === "rect") {
      const radius = scaled(binding.radius, 0, scale);
      if (radius > Math.min(boxPx.w, boxPx.h) / 2) {
        warnings.push(`SHAPE_RADIUS_CLAMPED: radius=${binding.radius}（母版）超过短边一半，按 ${(Math.min(boxPx.w, boxPx.h) / 2).toFixed(1)} 画布 px 取（半径大于短边一半在上游没有对应物）`);
      }
    }
    shapePath(ctx, kind, boxPx, scaled(binding.radius, 0, scale));

    if (fill && !hollow) {
      /* FX-1270：渐变填充（上游 `watchfaceBackgroundElements.applyFill` 同一口径：
         起止色 + 角度，渐变横跨整个盒子；只有 #RRGGBB 才认）。 */
      const grad = binding.gradient && typeof binding.gradient === "object" ? binding.gradient : null;
      const from = grad ? hexColorOf(grad.from) : "";
      const to = grad ? hexColorOf(grad.to) : "";
      if (from && to) {
        const angle = (Number(grad.angle) || 0) * Math.PI / 180;
        const cx = boxPx.x + boxPx.w / 2;
        const cy = boxPx.y + boxPx.h / 2;
        const half = Math.max(boxPx.w, boxPx.h) / 2;
        const linear = ctx.createLinearGradient(
          cx - Math.cos(angle) * half, cy - Math.sin(angle) * half,
          cx + Math.cos(angle) * half, cy + Math.sin(angle) * half,
        );
        linear.addColorStop(0, from);
        linear.addColorStop(1, to);
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.fillStyle = linear;
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = hexToRgba(fill, alpha) || fill;
        ctx.fill();
      }
    }
    /* 空心时没有任何填充 —— 描边必须画，否则这个元素等于不存在。 */
    const lineWidth = hollow ? (strokeWidth || Math.max(1.5, Math.min(boxPx.w, boxPx.h) * 0.06)) : strokeWidth;
    if ((stroke || hollow) && lineWidth > 0) {
      ctx.strokeStyle = stroke || fill || "#FFFFFF";
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
    ctx.restore();
    return { paint: { ...boxPx } };
  },

  progress(ctx, info) {
    const { binding, boxPx, value, style, warnings } = info;
    const scale = info.scale ?? 1;
    const percent = Math.max(0, Math.min(100, Number.isFinite(value.value) ? value.value : Number(binding.percent) || 0));
    const color = colorOf(style, "color", warnings, "#FF6A2B") || "#FF6A2B";
    const track = colorOf(style, "trackColor", warnings);
    const kind = binding.kind || "arc";

    ctx.save();
    if (kind === "bar") {
      /* FX-1176：四种方向都画，且与编译器写进 rect 第 5 段的 flags 一一对应
         （CorosLink rectProgressAlignment：left|vcenter / right|vcenter /
         hcenter|top / hcenter|bottom）。以前只画 bottomUp，改方向后预览就不代表表上。 */
      const direction = String(binding.fillDirection || "bottomUp");
      const known = ["bottomUp", "topDown", "leftToRight", "rightToLeft"];
      if (!known.includes(direction)) {
        warnings.push(`PROGRESS_DIRECTION_UNSUPPORTED: fillDirection="${direction}" 不在 ${known.join("/")}，按 bottomUp 画`);
      }
      const dir = known.includes(direction) ? direction : "bottomUp";
      const vertical = dir === "bottomUp" || dir === "topDown";
      const thickness = Math.max(scale, scaled(binding.thickness, vertical ? boxPx.h / scale : boxPx.h / scale, scale));
      const bar = vertical
        ? { x: boxPx.x, y: boxPx.y + boxPx.h - thickness, w: boxPx.w, h: thickness }
        : { x: boxPx.x, y: boxPx.y + (boxPx.h - thickness) / 2, w: boxPx.w, h: thickness };
      if (binding.drawRemaining !== false && track) {
        ctx.beginPath();
        roundedRectPath(ctx, bar.x, bar.y, bar.w, bar.h, thickness / 2);
        ctx.fillStyle = track;
        ctx.fill();
      }
      const ratio = percent / 100;
      let fillRect;
      if (dir === "bottomUp") fillRect = { x: bar.x, y: bar.y + bar.h * (1 - ratio), w: bar.w, h: bar.h * ratio };
      else if (dir === "topDown") fillRect = { x: bar.x, y: bar.y, w: bar.w, h: bar.h * ratio };
      else if (dir === "leftToRight") fillRect = { x: bar.x, y: bar.y, w: bar.w * ratio, h: bar.h };
      else fillRect = { x: bar.x + bar.w * (1 - ratio), y: bar.y, w: bar.w * ratio, h: bar.h };
      ctx.beginPath();
      roundedRectPath(ctx, fillRect.x, fillRect.y, fillRect.w, fillRect.h,
        Math.min(thickness / 2, Math.min(fillRect.w, fillRect.h) / 2));
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
      return { paint: { ...bar } };
    }
    if (kind !== "arc") {
      warnings.push(`PROGRESS_KIND_UNKNOWN: kind="${kind}" 不在 ${DESIGN_PROGRESS_KINDS.join("/")}，退回 arc`);
    }
    const start = deg2rad(Number.isFinite(binding.startDeg) ? binding.startDeg : -90);
    const end = deg2rad(Number.isFinite(binding.endDeg) ? binding.endDeg : 270);
    const thickness = Math.max(scale, scaled(binding.thickness, 10, scale));
    const cx = boxPx.x + boxPx.w / 2, cy = boxPx.y + boxPx.h / 2;
    const radius = Math.max(1, Math.min(boxPx.w, boxPx.h) / 2 - thickness / 2);
    if (binding.drawRemaining !== false && track) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start, end, end < start);
      ctx.strokeStyle = track;
      ctx.lineWidth = thickness;
      ctx.stroke();
    }
    const sweep = start + (end - start) * (percent / 100);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, start, sweep, end < start);
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.stroke();
    ctx.restore();
    return { paint: { x: cx - radius - thickness / 2, y: cy - radius - thickness / 2, w: (radius + thickness / 2) * 2, h: (radius + thickness / 2) * 2 } };
  },
};

/** 分派：没有绘制函数的类型返回 null —— 主入口会报 `NO_PAINTER_FOR_TYPE`，不静默跳过。 */
export function painterFor(type) {
  return RENDER_PAINTERS[type] || null;
}

/** 已登记绘制函数的类型（判据拿它与 `DESIGN_COMPONENT_TYPES` 对）。 */
export const RENDER_PAINTER_TYPES = Object.keys(RENDER_PAINTERS);

/**
 * 该类型是否真的画得出东西（R04 的图层面板要据此决定"这层要不要显示缩略"）。
 * `battery` 在 showPercent=false 时其实什么都不画 —— 这里如实回答 false。
 */
export function paintsAnything(component) {
  const type = component?.type;
  if (!RENDER_PAINTERS[type]) return false;
  const binding = { ...(DESIGN_TYPE_DEFAULTS[type]?.binding || {}), ...(component?.binding || {}) };
  if (type === "battery") return true;
  if (type === "image") return Boolean(binding.imageId);
  return true;
}
