/* ============================================================
   FX-1169 · 浏览器侧位图字库导出
   ------------------------------------------------------------
   为什么字体必须在浏览器渲染：
     · 服务端没有 Canvas，也没有用户机器上的字体族；固件只认位图字模。
     · 编辑器预览用 `ctx.fillText` 画字，要让**表上与预览同一套字形**，
       就必须把同一组字体参数（family / weight / size / color）在这里栅格化。

   产出（随发布请求送服务端，再进设计包 `assets/fonts/<fontId>/`）：
     · `<fontId>/00..09.png`      数字 0–9（time / number / battery / date 数字）
     · `<fontId>__week/00..06.png` 星期（周一起，和固件帧序一致）
     · `<fontId>__month/00..11.png` 月份（一月起）

   尺寸口径：全部按 **800 母版 px** 渲染，服务端按 `机型屏宽 / 800` 缩放。
   这样同一份设计换机型时不用重新画字库，也不会因为浏览器 DPR 改变字节。

   ⚠ 本模块只允许浏览器导入（会创建 canvas）。服务端不 import 它。
   ============================================================ */

import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";
import { WATCH_LANGUAGE_NAMES, WATCH_MONTH_LABELS, WATCH_WEEKDAY_LABELS, watchfaceDateLabels } from "./WatchfaceLanguages.mjs";
import { DEFAULT_DATE_LANGUAGE } from "./DateLanguageDefaults.mjs";
import { drawBatteryLevel } from "./DesignRenderIcons.mjs";
import { clampIconScale } from "./IconSlot.mjs";
import { cellSizeFromInk, digitInkBox, drawInkCentered, labelInkBox } from "./GlyphGeometry.mjs";
import { DEFAULT_FONT_FAMILY, normalizeItalicAngle, shearOffsets } from "./DesignRenderText.mjs";
import { effectPadding, hasEffects } from "./DesignRenderEffects.mjs";
/* FX-1273：字库渲染也要认三类层（投影成组件，幂等）。 */
import { withProjectedLayers } from "./DesignLayerModel.mjs";

export const DIGIT_GLYPHS = "0123456789";

/** FX-1173：没有显式字体时，预览与字模都用这一族。两边必须是同一个常量，
    否则「预览是对的、表上不是」会从默认值这里重新长出来。
    FX-2003：常量已挪到 `DesignRenderText`（预览与导出共用），这里只做 re-export
    保持既有导入路径；值改为随包开源字体 Archivo。 */
export { DEFAULT_FONT_FAMILY };

/** 固件星期帧序：周一 → 周日（CorosLink `corosWeekdayIndex` 同口径）。 */
export const WEEKDAY_LABELS = WATCH_WEEKDAY_LABELS;
export const MONTH_LABELS = WATCH_MONTH_LABELS;

/** 固件按语言各读一张星期/月份表；这里与 `DesignCorosCompile` 的 DATE_LANGS 同序。 */
export const WEEK_MONTH_LANGUAGES = ["english", ...Object.keys(WATCH_LANGUAGE_NAMES)];

/* 标签文字的唯一真源在 `WatchfaceLanguages.watchfaceDateLabels()`；
   这里只做「出字库帧」的薄包装，预览（DesignSample）读的是同一份。
   FX-1270：大小写形式（upper / title / full）取 `style.labelStyle`（上游 dateTypography）。 */
function localeLabels(kind, language, labelStyle = "upper") {
  return watchfaceDateLabels(kind, labelStyle, language || DEFAULT_DATE_LANGUAGE);
}

/** 组件稳定的字库 id。只取组件 id，换字体不换 id（发布时整目录重画）。 */
export function fontIdForComponent(component) {
  const raw = String(component?.id || "");
  if (!raw) return "";
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 58);
  return safe ? `f_${safe}` : "";
}

/** 该组件需要哪几套字模。 */
export function fontRolesFor(component) {
  const type = component?.type;
  if (type === "time") return ["digits"];
  if (type === "number" || type === "heartRate") return ["digits"];
  if (type === "battery") return ["digits", "battery"];
  if (type !== "date") return [];
  const binding = { ...(DESIGN_TYPE_DEFAULTS.date?.binding || {}), ...(component?.binding || {}) };
  const part = binding.showWeekday ? "weekday" : binding.part;
  const labels = binding.monthFormat === "labels";
  const roles = new Set();
  if (part === "weekday") {
    roles.add("week");
  } else if (part === "month") {
    roles.add(labels ? "month" : "digits");
  } else if (part === "day") {
    roles.add("digits");
  } else {
    roles.add("digits");
    if (labels) roles.add("month");
  }
  return [...roles];
}

/**
 * FX-1192：这个组件需要的**官方字体种类**（digits / week / month）。
 * 官方字体库是「一套字形只干一件事」：数字 10 帧、星期 7 帧、月份 12 帧。
 * 选错种类时预览会忽略、发布时会退回模板字体 —— 判据必须只有这一份。
 * 返回 `""` = 这个组件不用文字字模（图片/形状/进度…）。
 */
export function officialKindFor(component) {
  const type = component?.type;
  if (type === "time" || type === "number" || type === "heartRate" || type === "battery") return "digits";
  if (type !== "date") return "";
  const binding = { ...(DESIGN_TYPE_DEFAULTS.date?.binding || {}), ...(component?.binding || {}) };
  const part = binding.showWeekday ? "weekday" : binding.part;
  if (part === "weekday") return "week";
  if (part === "month") return binding.monthFormat === "labels" ? "month" : "digits";
  /* day / monthDay / 未知 ⇒ 数字。 */
  return "digits";
}

/* FX-2012（站长 2026-12-06：「官方模板的组件字体是什么？我们也采用那个」）：
   新加的数据项不再固定用 Archivo —— 导入的官方模板里已经有**源包自己的位图字模**
   （`style.officialFont`，kind 是 digits / week / month）。这里从同表已有组件里挑一套：
     ① 同类型同指标（步数→步数、心率→心率、电量→电量）；
     ② 同类型其它指标；
     ③ 其它数据项（number / heartRate / battery，优先字号大的那套）；
     ④ 只有时间字模时，按官方常见比例缩到数据字号（步数/心率 ≈ 0.4×时间，电量 ≈ 0.25×）。
   返回的 patch 只覆盖字体相关字段；位置仍由 addComponent 自己排，避免压住原组件。 */
const INHERIT_DATA_TYPES = new Set(["number", "heartRate", "battery"]);
function cloneFontValue(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}
export function inheritedOfficialFontPatch(components, component, { explicitFontSize = 0 } = {}) {
  const type = String(component?.type || "");
  const need = officialKindFor(component);
  if (!need) return null;
  const list = (Array.isArray(components) ? components : []).filter((c) => c
    && c.visible !== false
    && String(c.id || "") !== String(component?.id || "")
    && c.style?.officialFont?.id
    && String(c.style.officialFont.kind || "") === need);
  if (!list.length) return null;
  const metricOf = (c) => String(c.binding?.metric || c.binding?.part || c.binding?.kind || "");
  const wanted = metricOf(component);
  const isData = INHERIT_DATA_TYPES.has(type);
  const score = (c) => {
    let s = 0;
    if (c.type === type) s += 100;
    if (wanted && metricOf(c) === wanted) s += 80;
    if (INHERIT_DATA_TYPES.has(c.type)) s += 25;
    if (c.type === "time") s -= 40;
    if (c.type === "date") s -= 10;
    /* 官方配置里同一套字模常被多个指标共用（步数/爬升/运动共用一套）；
       名字里带指标的最贴近用户刚点的那个。 */
    const name = String(c.style?.officialFont?.name || "");
    const hints = type === "battery" ? ["电量"]
      : wanted === "steps" ? ["步数", "步"]
        : wanted === "calories" ? ["卡路里", "热量"]
          : type === "heartRate" ? ["心率", "卡路里"]
            : [];
    if (hints.some((hint) => name.includes(hint))) s += 30;
    const size = Number(c.style?.fontSize) || 0;
    if (isData) {
      if (size >= 16 && size <= 90) s += 8;
      s += Math.min(12, Math.round(size / 8));
      if (size > 110) s -= 25;
    }
    return s;
  };
  const best = [...list].sort((a, b) => score(b) - score(a))[0];
  if (!best) return null;
  const src = best.style || {};
  const sourceSize = Math.round(Number(src.fontSize) || 0);
  let size = sourceSize;
  const sourceIsTime = best.type === "time";
  const sourceIsData = INHERIT_DATA_TYPES.has(best.type);
  if (isData && sourceIsTime) {
    /* 官方样例：时间字模 156 → 步数/心率 62–66，电量 39（800 母版）。 */
    size = Math.round(sourceSize * (type === "battery" ? 0.25 : 0.4));
  } else if (type === "battery" && sourceIsData && best.type !== "battery") {
    size = Math.round(sourceSize * 0.62);
  } else if ((type === "number" || type === "heartRate") && best.type === "battery") {
    size = Math.round(sourceSize * 1.5);
  } else if (type === "date" && sourceIsTime) {
    size = Math.round(sourceSize * 0.3);
  } else if (type === "time" && !sourceIsTime) {
    /* 只有数据字模的模板里加时间：按同一比例放大回时间字号。 */
    size = Math.round(sourceSize / (best.type === "battery" ? 0.25 : 0.4));
  } else if (type === "date" && sourceIsData) {
    size = Math.round(sourceSize * 0.75);
  }
  size = Math.max(0, Math.min(240, size));
  const patch = {
    officialFont: { ...src.officialFont },
    fontSource: "custom",
    fontId: null,
    ...(explicitFontSize > 0 || !size ? {} : { fontSize: size }),
  };
  /* 时间 / 日期自己有槽位字模与按语言字模：跟着同一套带走，别只复制主字模。 */
  if (type === "time") {
    if (src.slotFonts) patch.slotFonts = cloneFontValue(src.slotFonts);
    if (src.aodFont) patch.aodFont = cloneFontValue(src.aodFont);
  }
  if (type === "date" && src.langFonts) patch.langFonts = cloneFontValue(src.langFonts);
  return patch;
}

function hexColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? String(value) : "#FFFFFF";
}

/**
 * FX-2003：小字号字模收成硬边。
 *
 * 固件把帧 PNG 当遮罩贴；20–30px 的一位数只有十几像素高，抗锯齿边占了近一半像素，
 * 亮屏看着发虚、AOD（二值 alpha）直接变成一圈噪点。
 * 这里把半透明边按覆盖率二值化（粗体 128 / 细体 96，细体保留多一点笔画），
 * 既不改格子几何、也不动大字号与带描边/发光的字（那些本来就要柔边）。
 *
 * @returns {boolean} 是否真的改过像素
 */
export function hardenSmallGlyphAlpha(canvas, { cutoff = 128 } = {}) {
  if (!canvas || typeof canvas.getContext !== "function") return false;
  const ctx = canvas.getContext("2d");
  if (!ctx || typeof ctx.getImageData !== "function") return false;
  const w = Math.max(0, Math.round(Number(canvas.width) || 0));
  const h = Math.max(0, Math.round(Number(canvas.height) || 0));
  if (!w || !h) return false;
  const t = Math.max(1, Math.min(255, Math.round(Number(cutoff) || 128)));
  let image;
  try { image = ctx.getImageData(0, 0, w, h); } catch { return false; }
  const data = image?.data;
  if (!data || data.length < w * h * 4) return false;
  let changed = false;
  for (let i = 0; i < w * h; i += 1) {
    const at = i * 4;
    const a = data[at + 3];
    if (a === 0 || a === 255) continue;
    if (a >= t) {
      data[at + 3] = 255;
    } else {
      data[at] = 0; data[at + 1] = 0; data[at + 2] = 0; data[at + 3] = 0;
    }
    changed = true;
  }
  if (changed) { try { ctx.putImageData(image, 0, 0); } catch { return false; } }
  return changed;
}

/**
 * 把一组文字渲染成 PNG 帧（**CorosLink 的格子规则**）。
 * 格宽/格高 = ceil(整组墨迹 / 0.96) + 2；每个字按自己的墨迹盒在格内居中。
 * 旧算法用「推进宽 + 4 / 字号×1.25 / 左对齐基线」—— 与固件贴图不是一套几何，
 * 这就是「编辑器里一个样、表上另一个样」的根因（见 GlyphGeometry.mjs 头注）。
 */
function renderFrameSet(texts, { family, weight = 700, fontStyle = "normal", italicAngle = 0, fontSize, color, letterSpacing = 0, effects = null, effectScale = 1, pad = 0, verticalShearPad = false, fitToCell = false }) {
  const size = Math.max(8, Math.round(Number(fontSize) || 40));
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("这个浏览器拿不到 2D 画布，无法导出字体。");
  const face = { fontFamily: family, fontWeight: weight, fontStyle, italicAngle, fontSize: size };
  const numeric = texts.every((text) => /^\d$/.test(String(text)));
  /* FX-1671：格子宽按**未斜切**的墨迹算；斜切只加对称内边距（shearPad），
     由调用方把 `pad` 报给编译，时间槽的 `_pos` 减回去 ⇒ 字距不被撑开。 */
  const familyInk = numeric ? digitInkBox(measure, face, { expandItalic: false }) : labelInkBox(measure, face, texts, { expandItalic: false });
  const base = cellSizeFromInk(familyInk);
  const shear = shearOffsets(italicAngle, familyInk.ascent, familyInk.descent);
  const shearPad = Math.ceil(Math.max(0, shear.left, shear.right));
  /* FX-1999：步数 / 心率 / 电量 / 日期 / 控件槽的数字**不能扩边**（固件按帧宽排字，
     一扩字距就散），但以前「不扩边」= 直接把效果裁掉：描边/发光一厚，整个格子被
     填满，表上看到的是黑块/蓝块甚至什么都没有（站长真机：日期/心率/控件槽不显示）。
     现在对这类数字**按格子缩放字形**：帧宽一格都不变（字距不变），把字形缩小到
     「墨迹 + 效果」正好塞进原格子 —— 效果完整、填充不被盖掉。时间仍走扩边 + `_pos`
     补偿，日期星期/月份标签仍走扩边 + rect 补偿。 */
  const requestedPad = Math.max(0, Math.round(Number(pad) || 0));
  let effectPad = requestedPad;
  let drawFace = face;
  let drawInk = familyInk;
  let drawEffectScale = effectScale;
  if (fitToCell && requestedPad > 0) {
    /* 缩到「原格子 / (原格子 + 2×效果扩边)」；高度也一起夹，避免上下被裁。 */
    const shrink = Math.min(1,
      base.width / (base.width + requestedPad * 2),
      base.height / (base.height + requestedPad * 2));
    if (shrink < 0.995) {
      const smallSize = Math.max(8, Math.round(size * shrink));
      drawFace = { ...face, fontSize: smallSize };
      drawInk = numeric
        ? digitInkBox(measure, drawFace, { expandItalic: false })
        : labelInkBox(measure, drawFace, texts, { expandItalic: false });
      /* 效果按同一个比例缩，才能在原格子里放得下。 */
      drawEffectScale = effectScale * shrink;
      effectPad = 0;
    }
  }
  const padX = effectPad + shearPad;
  /* 时间槽的 `pad` 是一个数（编译同时从宽/高里减）；其余数字没有这层补偿，
     高度只留效果内边距，避免把图标槽撑大。 */
  const padY = verticalShearPad ? padX : effectPad;
  const cell = { width: base.width + padX * 2, height: base.height + padY * 2 };
  const spacing = numeric ? 0 : size * Math.max(-0.35, Math.min(0.25, Number(letterSpacing) || 0));
  const frames = [];
  texts.forEach((text, index) => {
    const canvas = document.createElement("canvas");
    canvas.width = cell.width;
    canvas.height = cell.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("这个浏览器拿不到 2D 画布，无法导出字体。");
    ctx.clearRect(0, 0, cell.width, cell.height);
    drawInkCentered(ctx, text, cell, drawFace, hexColor(color), {
      letterSpacing: spacing,
      familyInk: drawInk,
      effects,
      effectScale: drawEffectScale,
    });
    /* FX-2003：步数 / 心率 / 控件槽这类小数字收硬边（带描边/发光的保留柔边）。 */
    if (numeric && !(effects && hasEffects(effects)) && drawFace.fontSize <= 32) {
      hardenSmallGlyphAlpha(canvas, { cutoff: Number(drawFace.fontWeight) >= 600 ? 128 : 96 });
    }
    frames.push({
      name: `${String(index).padStart(2, "0")}.png`,
      dataUrl: canvas.toDataURL("image/png"),
    });
  });
  return { frames, shearPad };
}

/**
 * 12 帧电量图标：00 充电 / 01 空 / 02–11 = 10%–100%。
 * 尺寸按 800 母版 px；优先填满组件盒高度（与预览 `drawBatteryLevel` 同一口径），
 * 服务端按机型缩放，与数字字库同一套规则。
 */
export function renderBatteryFrames({ fontSize, color, box, opacity = 1, iconScale = 1, screen = 0 }) {
  /* FX-1661：与 CorosLink 默认电池帧同尺寸 —— 宽 = 屏宽 7.5%，高 = 宽 × 50%。
     不再按组件盒高 / 1.8:1 算（那会比 Link 大近一倍）。`iconScale` 仍可放大。 */
  const targetScreen = Number(screen) > 0 ? Number(screen) : (Number(box?.w) > 0 ? Number(box.w) / 0.075 : 800);
  const scale = clampIconScale(iconScale);
  const w = Math.max(12, Math.round(targetScreen * 0.075 * scale));
  const h = Math.max(6, Math.round(w * 0.5));
  const alpha = Number.isFinite(Number(opacity)) ? Math.max(0, Math.min(1, Number(opacity))) : 1;
  const frames = [];
  for (let index = 0; index < 12; index += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("这个浏览器拿不到 2D 画布，无法导出电量图标。");
    const charging = index === 0;
    const percent = index <= 1 ? 0 : ((index - 1) / 10) * 100;
    ctx.globalAlpha = alpha;
    drawBatteryLevel(ctx, { x: 0, y: 0, w, h }, percent, hexColor(color), { charging });
    frames.push({
      name: `${String(index).padStart(2, "0")}.png`,
      dataUrl: canvas.toDataURL("image/png"),
    });
  }
  return frames;
}

/**
 * 设计里出现的所有 `fontId` 引用（任意深度：组件 / background / modeOverrides）。
 * 与校验器 `designAssetRefs()` 同一判据 —— 校验器会查的，这里必须先画出来。
 */
export function collectFontIds(design) {
  const out = new Set();
  const walk = (node, depth) => {
    if (depth > 16 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    for (const [key, value] of Object.entries(node)) {
      if (key === "fontId" && typeof value === "string" && value) out.add(value);
      else walk(value, depth + 1);
    }
  };
  walk(design, 0);
  return out;
}

/**
 * 为一份设计稿渲染全部字库。
 * @param {object} design design.json 的设计态（母版坐标）
 * @param {{screen?:number, officialFonts?:Map<string,{w:number,h:number,dataUrls:string[],kind:string}>}} [options] `screen` = 目标机型分辨率。CorosLink 是**按目标分辨率
 *        原生栅格化**（`fontSize × nativeScale`，fixedMetricDigitCanvas:6709）；我们也照做，
 *        不再在 800 上画完再缩放（缩放会让字发虚、1px 走样）。
 *        `officialFonts` = FX-1192 官方字体帧（component.id → 已归一化的 PNG 帧）。
 * @returns {{fonts:Array<{id:string, frames:Array<{name:string,dataUrl:string}>}>, warnings:string[], missing:string[]}}
 */
export function renderDesignFontAssets(design, { screen = 800, officialFonts = null, iconSets = null, batteryFrames = null } = {}) {
  /* FX-1273：三类层里的文字/数字同样要出字模。 */
  design = withProjectedLayers(design);
  const fonts = [];
  const warnings = [];
  const seen = new Set();
  const k = Number(screen) > 0 && Number(screen) !== 800 ? Number(screen) / 800 : 1;
  const baseComponents = Array.isArray(design?.components) ? design.components : [];
  const baseIds = new Set(baseComponents.map((c) => String(c?.id || "")));
  /* FX-2704：亮屏字库用亮屏组件自己的样式渲染；AOD 覆盖里换过样式/字体/颜色的同 id 组件
     已经由 withFontIds 分配了独立 `f_aod_*` 字体 id，这里用「合并后的息屏组件」再出它自己那套帧。
     只有 `style.fontId` 是新增的 f_aod_*（不在亮屏基础 id 集合里）才处理，避免重复。 */
  const baseFontIds = new Set();
  for (const comp of baseComponents) {
    const fid = String(comp?.style?.fontId || "").trim();
    if (fid) baseFontIds.add(fid);
  }
  const fontItems = baseComponents.map((component) => ({component, officialKey: String(component?.id || ""), fontIdOverride: ""}));
  const aodOverrideComponents = Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [];
  if (aodOverrideComponents.length) {
    const baseById = new Map();
    for (const comp of baseComponents) if (comp && comp.id) baseById.set(String(comp.id), comp);
    for (const override of aodOverrideComponents) {
      if (!override || typeof override !== "object" || !override.style || typeof override.style !== "object") continue;
      const fid = String(override.style.fontId || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(fid) || baseFontIds.has(fid)) continue;
      const id = String(override.id || "");
      const effective = deleteNullKeys({
        ...(baseById.get(id) || {}),
        ...override,
        type: override.type || baseById.get(id)?.type,
        style: {...(baseById.get(id)?.style || {}), ...override.style},
        binding: {...(baseById.get(id)?.binding || {}), ...(override.binding || {})},
      });
      if (typeof effective.type !== "string" || !effective.box) continue;
      fontItems.push({component: effective, officialKey: `${id}:aod`, fontIdOverride: fid});
    }
  }
  for (const item of fontItems) {
    const component = item.component;
    const officialKey = item.officialKey;
    const fontIdOverride = item.fontIdOverride;
    /* FX-1175：**不再按 visible 跳过**。`withFontIds` 不给隐藏组件免票，
       校验器也只认 design.json 里的引用 —— 跳过就会让一个隐藏图层把整单发布弄挂。 */
    if (!component) continue;
    /* FX-2672：拆分后的独立图标层只画图标（不写数字字库）；电量保留 __battery 12 帧。 */
    if (component.binding?.iconOnly === true && component.type !== "battery") continue;
    const baseId = String(component?.style?.fontId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(baseId)) continue;
    /* FX-1175：只要有 fontId 就必须出字模。**不许再按组件类型判**：
       `withFontIds` 是按「动态文字」发 id 的，两边判据一旦分叉（以前 time/number
       没默认族就被 continue），就会留下 fonts 里没有、design 里有的空洞。
       默认族与预览同一个常量，预览/表上才是同一套字形。 */
    const family = String(component?.style?.fontFamily || "").trim() || DEFAULT_FONT_FAMILY;
    const defaults = DESIGN_TYPE_DEFAULTS[component.type] || { style: {} };
    const style = { ...(defaults.style || {}), ...(component.style || {}) };
    const binding = { ...(defaults.binding || {}), ...(component.binding || {}) };
    const fontSize = (Number(style.fontSize) || 40) * k;
    const language = String(component?.binding?.language || DEFAULT_DATE_LANGUAGE);
    /* FX-1192：官方字体是**现成 PNG**，不再走浏览器栅格化。
       帧由 `ensureOfficialFonts()` 先按目标分辨率归一化好，这里只负责把它们
       铺成固件要的目录名（数字 = 基础 id；星期/月份 = `<id>__week|__month`）。
       同时保留一份基础 id 目录：`style.fontId` 本身是资源引用，校验器要它存在。 */
    const official = component?.style?.officialFont;
    const officialId = String(official?.id || "").trim();
    if (officialId) {
      const needKind = officialKindFor(component);
      const entry = officialFonts instanceof Map ? officialFonts.get(officialKey) : null;
      const frames = entry && Array.isArray(entry.dataUrls)
        ? entry.dataUrls.map((dataUrl, index) => ({ name: `${String(index).padStart(2, "0")}.png`, dataUrl }))
        : [];
      if (!frames.length || String(official.kind || "") !== needKind) {
        warnings.push(`${component.id}: 官方字体「${official.name || officialId}」没取到（或用途不匹配），这次先用模板字体；刷新编辑器页面重选可恢复。`);
        continue;
      }
      const baseId = fontIdOverride || fontIdForComponent(component) || "";
      if (!baseId) continue;
      const roleId = needKind === "week" ? `${baseId}__week`
        : needKind === "month" ? `${baseId}__month`
          : baseId;
      fonts.push({ id: baseId, frames, pad: 0 });
      if (roleId !== baseId) fonts.push({ id: roleId, frames, pad: 0 });
      seen.add(baseId);
      seen.add(roleId);
      /* FX-1967：时间十位 / 个位是两套源字模时，按目标分辨率各出一套目录
         （`<id>__high` / `<id>__low`）；编译在「不同分辨率」时引用它们。
         同一套字库（常见）就只是两份相同帧，不会改变字形。 */
      const slotTable = style.slotFonts && typeof style.slotFonts === "object" ? style.slotFonts : null;
      if (slotTable && needKind === "digits") {
        for (const level of ["high", "low"]) {
          const slotInfoId = String(slotTable[level]?.id || "").trim();
          const slotEntry = slotInfoId && officialFonts instanceof Map
            ? officialFonts.get(`${officialKey}:${level}`) : null;
          if (!Array.isArray(slotEntry?.dataUrls) || !slotEntry.dataUrls.length) continue;
          const slotFontId = `${baseId}__${level}`;
          if (seen.has(slotFontId)) continue;
          fonts.push({
            id: slotFontId,
            frames: slotEntry.dataUrls.map((dataUrl, index) => ({ name: `${String(index).padStart(2, "0")}.png`, dataUrl })),
            pad: 0,
          });
          seen.add(slotFontId);
        }
      }
      /* FX-1520w：息屏字模（源包自己那套）按 aodFontId 出目录，不带 __aod 后缀 ⇒ 不压暗。 */
      {
        const aodId = String(style.aodFontId || "").trim();
        const aodEntry = aodId && officialFonts instanceof Map ? officialFonts.get(`${officialKey}:aod`) : null;
        if (/^[A-Za-z0-9_-]{1,64}$/.test(aodId) && Array.isArray(aodEntry?.dataUrls) && aodEntry.dataUrls.length) {
          const aodFrames = aodEntry.dataUrls.map((dataUrl, index) => ({ name: `${String(index).padStart(2, "0")}.png`, dataUrl }));
          if (!seen.has(aodId)) { fonts.push({ id: aodId, frames: aodFrames, pad: 0 }); seen.add(aodId); }
        }
      }
      /* FX-1520t：导入稿的星期/月份**每种语言各有自己的字模**（源包实测 english/chinese 不同目录）。
         这里按语言各出一套目录 `<语言字库id>__week_<语言>`，编译按语言引用同一个名字。 */
      const langTable = style.langFonts && typeof style.langFonts === "object" ? style.langFonts : null;
      const langFonts = langTable && langTable[needKind] && typeof langTable[needKind] === "object" ? langTable[needKind] : null;
      if (langFonts) {
        for (const lang of Object.keys(langFonts)) {
          const langFramesEntry = officialFonts instanceof Map ? officialFonts.get(`${officialKey}:${needKind}:${lang}`) : null;
          const langId = String(langFonts[lang]?.id || "").trim();
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(langId) || !Array.isArray(langFramesEntry?.dataUrls) || !langFramesEntry.dataUrls.length) continue;
          const langFrames = langFramesEntry.dataUrls.map((dataUrl, index) => ({ name: `${String(index).padStart(2, "0")}.png`, dataUrl }));
          const id = `${langId}__${needKind}_${lang}`;
          if (seen.has(id)) continue;
          fonts.push({ id, frames: langFrames, pad: 0 });
          seen.add(id);
        }
      }
      continue;
    }
    /* 基础数字字库总是生成：`style.fontId` 本身是一个资源引用（校验器要
       `assets/fonts/<fontId>/` 真存在），即使这个组件只用星期/月份字模。 */
    const roles = new Set(["digits", ...fontRolesFor(component)]);
    const renderOne = (id, kind, labelLanguage) => {
      if (seen.has(id)) return;
      seen.add(id);
      try {
        const renderSize = kind === "ampm" ? Math.max(8, fontSize * 0.5) : fontSize;
        const effectScale = renderSize / (Number(style.fontSize) || 40);
        /* FX-1191 / FX-2000：扩边策略 ——
           · 时间数字：每个槽位有独立 `_pos` ⇒ 可以扩边并在编译期把坐标减回去；
           · 星期/月份标签：一张图贴在一个 rect 里 ⇒ 扩边 + rect 锚点补偿；
           · 其它数字（步数/心率/电量/日期/控件槽）：固件按帧宽排槽 ⇒ **不扩边**，
             改为把字形按效果扩边量缩进原格子（`fitToCell`），效果完整、字距不变；
           · AM/PM：固件图标对，不画效果。 */
        const effectPad = hasEffects(style) ? Math.ceil(effectPadding(style) * effectScale) : 0;
        /* FX-1999：数字也要把扩边量传进去 —— 时间用它扩边 + `_pos` 补偿；
           其余数字用它**把字形缩进原格子**（fitToCell），否则效果会被裁成实心块。 */
        const pad = kind === "ampm" ? 0 : effectPad;
        let frames;
        let shearPad = 0;
        if (kind === "battery") {
          /* FX-2675：自定义电量 12 帧（单图自动生成 / 12 张序列帧）已由调用方按目标屏归一化好，
             这里直接铺成 12 帧，与网页端「导入 12 帧 / 固定图标」同一条编译通道。 */
          const customBattery = batteryFrames instanceof Map ? batteryFrames.get(String(component.id)) : null;
          if (Array.isArray(customBattery) && customBattery.length) {
            frames = customBattery.map((dataUrl, index) => ({
              name: `${String(index).padStart(2, "0")}.png`,
              dataUrl: String(dataUrl),
            }));
          } else {
            frames = renderBatteryFrames({
              fontSize,
              color: style.color,
              box: k === 1 ? component.box : {
                x: (Number(component.box?.x) || 0) * k, y: (Number(component.box?.y) || 0) * k,
                w: (Number(component.box?.w) || 0) * k, h: (Number(component.box?.h) || 0) * k,
              },
              opacity: Number.isFinite(Number(component.opacity)) ? Number(component.opacity) : 1,
              iconScale: Number(style.iconScale) || 1,
              screen,
            });
          }
        } else {
          const fontAngle = normalizeItalicAngle(style.italicAngle);
          const rendered = renderFrameSet(
            /* FX-1176：AM/PM 是固件原生图标对（00=AM / 01=PM），
               用**半个字号**画，和背景里原来那行小字的视觉大小一致。 */
            kind === "ampm" ? ["AM", "PM"]
              : kind === "digits" ? [...DIGIT_GLYPHS] : localeLabels(kind, labelLanguage, String(style.labelStyle || "upper")),
            {
              family,
              weight: style.fontWeight,
              fontStyle: fontAngle !== 0 ? "normal" : style.fontStyle,
              italicAngle: fontAngle,
              fontSize: renderSize,
              color: style.color,
              letterSpacing: style.letterSpacing,
              effects: kind === "ampm" ? null : style,
              effectScale,
              pad,
              verticalShearPad: kind === "digits" && component.type === "time",
              /* FX-1999：非时间数字不扩边，改为把字形缩进原格子（效果不再被裁成实心块）。 */
              fitToCell: kind === "digits" && component.type !== "time",
            });
          frames = rendered.frames;
          shearPad = rendered.shearPad;
        }
        /* FX-1671：时间 / 星期月份把斜切内边距一并报给编译（`_pos`/rect 反向补偿），
           其它数字按帧宽排字，不报 pad（帧宽就是它的推进宽）。 */
        const padOut = kind === "battery" || kind === "ampm"
          ? 0
          : kind === "digits"
            ? (component.type === "time" ? pad + shearPad : 0)
            : pad + shearPad;
        fonts.push({ id, frames, pad: padOut });
      } catch (error) {
        warnings.push(`${component.id}: 字库 ${id} 渲染失败：${error?.message || error}`);
      }
    };
    for (const role of roles) {
      if (role === "week" || role === "month") {
        /* FX-1170：固件按语言各读一张表，必须逐语言出字库；
           再留一份无语言后缀的兜底（老设计/未知语言）。 */
        for (const labelLanguage of WEEK_MONTH_LANGUAGES) {
          renderOne(`${baseId}__${role}_${labelLanguage}`, role, labelLanguage);
        }
        renderOne(`${baseId}__${role}`, role, language);
      } else if (role === "battery") {
        renderOne(`${baseId}__battery`, "battery", language);
      } else {
        renderOne(baseId, "digits", language);
      }
    }
    /* FX-1176：AM/PM 的固件图标对（00=AM / 01=PM），只给开了 showAmPmIcon 的时间组件。 */
    if (component.type === "time" && binding.showAmPmIcon === true) {
      renderOne(`${baseId}__ampm`, "ampm", language);
    }
  }
  /* FX-1246：天气 / 日出日落图标集走同一条字库通道（PNG 目录 + 目标分辨率原生栅格）。
     只带设计里真正引用的集合，不把整个资产库塞进发布请求。 */
  if (iconSets instanceof Map) {
    const referenced = new Set();
    for (const component of Array.isArray(design?.components) ? design.components : []) {
      const set = component?.style?.iconSet;
      if (!set) continue;
      const statusKind = String(set.kind || "").startsWith("status_");
      const on = statusKind ? true
        : set.kind === "weather" ? component?.binding?.showWeatherIcon === true
          : set.kind === "sunrise" ? component?.binding?.showSunriseIcon === true
            : set.kind === "sunset" ? component?.binding?.showSunsetIcon === true : false;
      if (!on) continue;
      for (const item of [set.day, set.night, set.set, ...Object.values(set.states || {})]) {
        const id = String(item?.id || "").trim();
        if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) referenced.add(id);
      }
    }
    for (const id of [...referenced].sort()) {
      const entry = iconSets.get(id);
      if (!entry || !Array.isArray(entry.frames) || !entry.frames.length) continue;
      fonts.push({ id, frames: entry.frames, pad: 0 });
    }
  }
  /* FX-1175：自检 —— design 里引用了、这次却没画出来的字库必须当场点名。
     以前这种空洞只在服务端变成 `FONT_ASSET_MISSING`（一句让人无从下手的报错），
     现在客户端就知道是哪几个 id、要不要刷新重来。 */
  const produced = new Set(fonts.map((font) => font.id));
  const missing = [...collectFontIds(design)].filter((id) => !produced.has(id));
  if (missing.length) {
    warnings.push(`字库没渲染出来：${missing.join("、")} —— 这次发布只能用模板字体，刷新页面重发可恢复。`);
  }
  return { fonts, warnings, missing };
}

/** 只有这些组件会把字体写到固件（text 是烘焙，发布前已被背景吸收）。 */
const FONT_COMPONENT_TYPES = new Set(["time", "number", "heartRate", "date", "battery", "text"]);

/* FX-2704：AOD 覆盖层的同 id 组件，字体样式/字体族/颜色与亮屏不同，或息屏专属组件，
   需要一套独立的「AOD 源字库」（`f_aod_*`）；编译期再生成 `__aod` 压暗副本，
   否则息屏会直接贴亮屏的字模（改颜色/字号/字体全不生效），专属元素更是直接丢字。 */
export function aodFontIdForComponent(component) {
  const raw = String(component?.id || "");
  if (!raw) return "";
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 52);
  return safe ? `f_aod_${safe}` : "";
}

function deleteNullKeys(value) {
  const out = {};
  for (const [key, item] of Object.entries(value || {})) {
    if (item === null) continue;
    out[key] = item;
  }
  return out;
}

function mergeOverrideComponent(base, override) {
  const b = base && typeof base === "object" ? base : {};
  const o = override && typeof override === "object" ? override : {};
  const style = deleteNullKeys({...(b.style || {}), ...(o.style || {})});
  const binding = deleteNullKeys({...(b.binding || {}), ...(o.binding || {})});
  return {...b, ...o, type: o.type || b.type, style, binding};
}

function stableJsonValue(value) {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJsonValue).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJsonValue(value[key])}`).join(",")}}`;
}

const AOD_FONT_STYLE_FIELDS = [
  "fontFamily", "fontWeight", "fontStyle", "fontSize", "color", "letterSpacing",
  "strokeWidth", "strokeColor", "shadowBlur", "shadowAlpha", "shadowColor", "shadowOffsetX", "shadowOffsetY",
  "glow", "glowAlpha", "glowColor", "italicAngle", "skewX", "skewY", "gradient", "textGradient",
  "labelStyle", "officialFont",
];
const AOD_FONT_BINDING_FIELDS = [
  "part", "showSeconds", "showAmPmIcon", "timeFormat", "language", "showWeekday", "monthFormat", "dateFormat", "metric",
];

function sameFontVariant(base, current) {
  if (!base || !current) return false;
  if (String(base.type || "") !== String(current.type || "")) return false;
  for (const key of AOD_FONT_STYLE_FIELDS) {
    if (stableJsonValue(base.style?.[key]) !== stableJsonValue(current.style?.[key])) return false;
  }
  for (const key of AOD_FONT_BINDING_FIELDS) {
    if (stableJsonValue(base.binding?.[key]) !== stableJsonValue(current.binding?.[key])) return false;
  }
  return true;
}

/**
 * 发布前给组件补稳定的 `fontId`：
 *   · 有 fontFamily 且是文字族 ⇒ `f_<组件 id>`；
 *   · 没有字体（母版默认）或不是文字族 ⇒ 明确置 null，防止旧值残留导致
 *     服务端去找不存在的字库（progress/image/shape 没有字体键）。
 * 返回新 design（不改入参）。
 */
/**
 * 给动态文字组件分配字库 id。
 * @param {object} design
 * @param {{fallbackToCustom?:boolean}} [options]
 *   `fallbackToCustom`：没有源模板（`manifest.srcTemplateId` 为空）时，
 *   `fontSource:"template"` 其实**没有模板字模可取**，固件会退回内置字库
 *   （实测内置 03 的日期字形巨大，预览 40px、表上像 200px —— FX-1363b）。
 *   这种设计必须按设计字号现栅格成随包字库，预览与表上才是同一套。
 */
export function withFontIds(design, options = {}) {
  /* FX-1273：三类层先投影（幂等），字库 id 才能分配到精灵/背景文字/原生数据上。 */
  design = withProjectedLayers(design);
  const assignComponentFont = (component, fontIdOverride = '') => {
    if (!component || typeof component !== "object") return component;
    /* FX-2672：独立图标层只画图标（不写数字/不生成数字字库）；电量保留 __battery 12 帧。 */
    if (component.binding?.iconOnly === true && component.type !== "battery") {
      const style = { ...(component.style || {}), fontId: null };
      delete style.officialFont;
      return { ...component, style };
    }
    const defaults = DESIGN_TYPE_DEFAULTS[component.type] || { style: {} };
    const merged = { ...(defaults.style || {}), ...(component.style || {}) };
    const style = { ...(component.style || {}) };
    const dynamicText = ["time", "number", "heartRate", "date", "battery"].includes(component.type);
    const family = String(merged.fontFamily || "").trim();
    const official = merged.officialFont && typeof merged.officialFont === "object" ? merged.officialFont : null;
    const officialId = String(official?.id || "").trim();
    /* FX-1192：官方字体只干一件事（数字/星期/月份）。种类不匹配时**当场丢掉引用**，
       否则发布后要么取不到帧、要么拿星期帧当数字排 —— 比没有字体更坏。 */
    const wantsOfficial = dynamicText && Boolean(officialId) && officialKindFor(component) === String(official.kind || "");
    /* FX-1180：默认走**源模板字模**（CorosLink 的默认）。只有显式选了字体（fontFamily）、
       官方字体、或 fontSource="custom" 才生成随包字库；否则 fontId=null，编译链按 FX-1171
       回退到模板自己的 studio/recovered 字体目录 —— 表上就是官方那套字形。
       FX-2665：App 侧的「官方字模种类不匹配 / 模板默认新元素退回内置小字模」由
       `compilePipeline.normalizeAppTemplateDefaultFonts` 在编译入口收敛成 custom，不动这里
       的网页/模板默认口径。 */
    const wantsCustom = FONT_COMPONENT_TYPES.has(component.type) && dynamicText
      && (wantsOfficial || merged.fontSource === "custom" || Boolean(family)
        || (options.fallbackToCustom === true && !officialId));
    if (wantsOfficial) {
      style.officialFont = { ...official, id: officialId };
      style.fontSource = "custom";
      style.fontId = fontIdOverride || fontIdForComponent(component) || null;
    } else if (wantsCustom) {
      delete style.officialFont;
      style.fontSource = "custom";
      style.fontId = fontIdOverride || fontIdForComponent(component) || null;
    } else {
      delete style.officialFont;
      if (dynamicText) style.fontSource = "template";
      style.fontId = null;
    }
    return { ...component, style };
  };
  const components = (Array.isArray(design?.components) ? design.components : []).map((component) => assignComponentFont(component));
  const modeOverrides = design?.modeOverrides;
  const aodOverrides = modeOverrides && modeOverrides.aod && Array.isArray(modeOverrides.aod.components)
    ? modeOverrides.aod.components
    : null;
  if (!aodOverrides) return { ...design, components };
  const baseRawById = new Map();
  for (const component of (Array.isArray(design?.components) ? design.components : [])) {
    if (component && typeof component.id === 'string') baseRawById.set(component.id, component);
  }
  const baseDoneById = new Map();
  for (const component of components) {
    if (component && typeof component.id === 'string') baseDoneById.set(component.id, component);
  }
  const nextAod = aodOverrides.map((rawOverride) => {
    if (!rawOverride || typeof rawOverride !== 'object') return rawOverride;
    const id = String(rawOverride.id || '');
    const baseRaw = baseRawById.get(id) || null;
    const baseDone = baseDoneById.get(id) || null;
    /* 只有 id 的隐藏墓碑 / 孤儿覆盖保持原样。 */
    if (!baseRaw && typeof rawOverride.type !== 'string') return rawOverride;
    if (!baseRaw && rawOverride.visible === false && !rawOverride.style) return rawOverride;
    const effective = mergeOverrideComponent(baseRaw, rawOverride);
    if (!effective || typeof effective.type !== 'string') return rawOverride;
    if (effective.visible === false) return rawOverride;
    if (effective.binding?.iconOnly === true && effective.type !== 'battery') {
      const style = { ...(rawOverride.style || {}) };
      if (baseDone?.style?.fontId || baseDone?.style?.officialFont) {
        style.fontId = null;
        style.officialFont = null;
      }
      return { ...rawOverride, style };
    }
    const rawDone = assignComponentFont(effective);
    const baseAssignment = baseRaw ? assignComponentFont(baseRaw) : null;
    const wantsFont = rawDone.style?.fontSource === 'custom'
      && (Boolean(rawDone.style?.fontId) || Boolean(rawDone.style?.officialFont?.id));
    const needsVariant = !baseRaw || !baseDone || !sameFontVariant(baseAssignment, rawDone);
    const style = { ...(rawOverride.style || {}) };
    if (!wantsFont) {
      /* 息屏这层不再用随包字库：清掉继承自亮屏的 fontId / officialFont，避免表上仍贴亮屏字体。 */
      if (baseDone?.style?.fontId) style.fontId = null;
      if (baseDone?.style?.officialFont || (rawOverride.style && Object.prototype.hasOwnProperty.call(rawOverride.style, 'officialFont'))) {
        style.officialFont = null;
      }
      if (rawDone.style?.fontSource === 'template' && baseDone?.style?.fontSource !== 'template') {
        style.fontSource = 'template';
      }
      return {...rawOverride, style};
    }
    if (!needsVariant) {
      /* 息屏与亮屏字体样式完全一致：沿用亮屏 fontId（编译期会生成 __aod 压暗副本）。 */
      if (baseDone?.style?.fontId && Object.prototype.hasOwnProperty.call(style, 'fontId')) {
        style.fontId = baseDone.style.fontId;
      }
      return {...rawOverride, style};
    }
    const variantId = aodFontIdForComponent(effective);
    if (rawDone.style.officialFont) {
      style.officialFont = {...rawDone.style.officialFont};
      style.fontSource = 'custom';
      style.fontId = variantId || null;
    } else {
      if (baseDone?.style?.officialFont || Object.prototype.hasOwnProperty.call(style, 'officialFont')) {
        style.officialFont = null;
      }
      style.fontSource = 'custom';
      style.fontId = variantId || null;
    }
    return {...rawOverride, style};
  });
  return {
    ...design,
    components,
    modeOverrides: {
      ...modeOverrides,
      aod: {...modeOverrides.aod, components: nextAod},
    },
  };
}

/** 这个语言是不是固件真的有一张表（给发布提示用）。 */
export function isKnownWatchLanguage(language) {
  return language === "english" || Object.prototype.hasOwnProperty.call(WATCH_LANGUAGE_NAMES, language);
}
