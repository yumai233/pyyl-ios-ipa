/* ============================================================
   FX-1169 · 指标图标（内置几何图标）
   ------------------------------------------------------------
   为什么不是从模板复制图标：
     · 浏览器在发布时拿不到源模板 ZIP；服务端没有字体/画布。
     · 图标是**静态**的，和文字/图片一样烘进 background.png 就能在表上出现。
     · 用矢量路径画，任何 DPI/机型都清晰，不依赖 emoji 字体。

   预览（DesignRenderPainters）与发布烘焙（face-editor.js）调用**同一个**
   `drawMetricIcon`，所以两边位置、颜色、大小一致。
   ============================================================ */

import { DESIGN_TYPE_DEFAULTS } from "./DesignComponentDefaults.mjs";
import { FACE_ICON_PATHS, FACE_ICON_VIEWBOX, getIconPaint } from "./FaceIconCatalog.mjs";
import { controlPreviewOf } from "./ControlDate.mjs";
import { faceFromStyle, fontString, linearGradientFill } from "./DesignRenderText.mjs";
import { cellSizeFromInk, digitInkBox, fillTextSheared } from "./GlyphGeometry.mjs";
/* FX-1363：图标槽几何（与预览/编译同一份；本模块不再各算一套）。 */
import { metricIconSlot, clampIconScale } from "./IconSlot.mjs";
import { controlSlotIconDecision } from "./ControlSlotIcons.mjs";

const DEFAULT_COLOR = "#FFFFFF";

/**
 * FX-1240：这四项没有自绘图标；勾了「显示图标」却没有选「更多图标」时，
 * 用图标库里的默认图形，而不是什么都不画（也不能画错）。
 */
const DEFAULT_METRIC_GLYPHS = {
  /* FX-1665（站长 2026-11-27）：「新建组件不要我们自己画，图标先取开源图标库，没有再取内置，最后才官方。」
     ⇒ 每个指标给出**候选顺序**：开源（bs-/ph-）→ 内置（Material 子集）。
     只有 `style.iconStyle` 明确选了「描边 / 分段」时才保留自绘（老稿的主动选择）；
     默认（无 iconGlyph、simple）一律先画这里的字形，不再自己画。 */
  steps: ["ph-sneaker-move", "step"],
  calories: ["bs-fire", "flame"],
  heartRate: ["bs-heart-pulse-fill", "heart"],
  battery: ["bs-battery-full", "ph-battery-full"],
  elevation: ["bs-geo-alt-fill", "mountain"],
  temperature: ["bs-thermometer-half", "thermometer"],
  floors: ["stairs"],
  exercise: ["bs-stopwatch-fill", "timer"],
  /* FX-2682（站长：所有控件都要有对应图标，比如气压；换图标也要按元素推荐）：
     之前没有默认图标的控件槽指标（距离 / 睡眠 / 气压只用不存在的 speed 兜底）补上真实存在的
     开源/内置字形；气压改用仪表/速度表，和「气压」语义一致。 */
  distance: ["ph-target", "bs-bullseye", "flag"],
  sleep: ["bs-moon-stars-fill", "sleep"],
  sleep_score: ["bs-moon-stars-fill", "sleep"],
  sleepScore: ["bs-moon-stars-fill", "sleep"],
  date_year: ["bs-calendar-fill", "calendar"],
  /* FX-1705：控件槽的日出 / 日落 / 日期也要有默认图标（开源优先，再退内置）。 */
  sunrise: ["bs-sun-fill", "sun"],
  sunset: ["bs-cloud-sun-fill", "sun"],
  date: ["bs-calendar-fill", "calendar"],
  stress: ["bs-activity", "mind"],
  stamina: ["bs-lightning-charge-fill", "bolt"],
  week_tl: ["bs-graph-up", "trend"],
  /* FX-1242：训练汇总的默认图标；只有 run/bike/swim/elev 四类。 */
  today_run: ["ph-person-simple-run", "run"], week_run: ["ph-person-simple-run", "run"],
  today_bike: ["bs-bicycle", "bike"], week_bike: ["bs-bicycle", "bike"],
  today_swim: ["water"], week_swim: ["water"],
  today_elev: ["bs-geo-alt-fill", "mountain"], week_elev: ["bs-geo-alt-fill", "mountain"],
  barometer: ["ph-gauge", "bs-speedometer2", "speed"],
  baro: ["ph-gauge", "bs-speedometer2", "speed"],
  pressure: ["ph-gauge", "bs-speedometer2", "speed"],
  /* FX-2026f（站长 2026-12-08）：「久坐 / 周跑量没有图标」——
     这两类不能只依赖官方模板帧；给它们内置默认字形（开源优先，再退内置）。 */
  sedentary: ["bs-person-walking", "activity"],
  status_sedentary: ["bs-person-walking", "activity"],
  /* 天气数字：开源里有的先取，没有的退回内置。 */
  weather_temp: ["bs-thermometer-half", "thermometer"],
  weather_temp_min: ["bs-thermometer-half", "thermometer"],
  weather_temp_max: ["bs-thermometer-half", "thermometer"],
  weather_wind: ["bs-wind"],
  weather_rainfall: ["bs-droplet-fill", "water"],
  weather_humidity: ["bs-droplet-fill", "water"],
  weather_uv: ["bs-sun-fill", "sun"],
  weather_aqi: ["bs-wind", "mind"],
  /* FX-2026g（站长 2026-12-08）：「很多的键压根儿没有图标」——
     状态类也要有默认字形（模板/云端没有状态帧时，列表与控件槽至少能显示这一项是什么）。 */
  status_bluetooth: ["bs-bluetooth"],
  status_dnd: ["bs-moon-fill", "bs-moon-stars-fill", "sleep"],
  status_sleep_hrv: ["bs-heart-pulse-fill", "heart"],
  status_weather_direction: ["bs-compass-fill", "speed"],
};

/** 这个指标默认用哪一枚图标（开源优先、其次内置；都没有返回空串）。 */
export function defaultMetricGlyph(kind) {
  const list = DEFAULT_METRIC_GLYPHS[String(kind || "")];
  for (const id of Array.isArray(list) ? list : (list ? [list] : [])) {
    if (id && FACE_ICON_PATHS[id]) return id;
  }
  return "";
}

/**
 * FX-1233 / FX-1392：图标绘制（fill / stroke / 多路径，按 viewBox 缩放）。
 * 预览与烘焙共用；strokeWidth 用 viewBox 单位，因此会随目标像素尺寸正确缩放。
 */
function drawGlyphIcon(ctx, id, x, y, size) {
  const paint = getIconPaint(id);
  const d = FACE_ICON_PATHS[id];
  if ((!paint && !d) || typeof Path2D !== "function") return false;
  const box = String((paint && paint.viewBox) || FACE_ICON_VIEWBOX[id] || "0 -960 960 960").trim().split(/\s+/).map(Number);
  const minX = Number.isFinite(box[0]) ? box[0] : 0;
  const minY = Number.isFinite(box[1]) ? box[1] : 0;
  const vbW = Number.isFinite(box[2]) && box[2] > 0 ? box[2] : 960;
  const vbH = Number.isFinite(box[3]) && box[3] > 0 ? box[3] : 960;
  ctx.translate(x + size / 2, y + size / 2);
  const k = size / Math.max(vbW, vbH);
  ctx.scale(k, k);
  ctx.translate(-(minX + vbW / 2), -(minY + vbH / 2));
  const paths = paint && paint.paths && paint.paths.length
    ? paint.paths
    : [{ d, mode: "fill", fillRule: "nonzero" }];
  for (const item of paths) {
    if (!item || !item.d) continue;
    const path = new Path2D(item.d);
    ctx.save();
    if (Number.isFinite(Number(item.alpha))) ctx.globalAlpha *= Math.max(0, Math.min(1, Number(item.alpha)));
    ctx.fillStyle = ctx.strokeStyle;
    const rule = item.fillRule === "evenodd" ? "evenodd" : "nonzero";
    if (item.mode !== "stroke") ctx.fill(path, rule);
    if (item.mode === "stroke" || item.mode === "fill+stroke") {
      ctx.lineWidth = Math.max(0.1, Number(item.strokeWidth) || 1.5);
      ctx.lineCap = item.linecap === "butt" || item.linecap === "square" ? item.linecap : "round";
      ctx.lineJoin = item.linejoin === "bevel" || item.linejoin === "miter" ? item.linejoin : "round";
      ctx.stroke(path);
    }
    ctx.restore();
  }
  return true;
}

function roundedPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  if (radius <= 0) { ctx.rect(x, y, w, h); return; }
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function heartPath(ctx, x, y, size) {
  const w = size, h = size;
  ctx.moveTo(x + w / 2, y + h * 0.92);
  ctx.bezierCurveTo(x - w * 0.08, y + h * 0.55, x + w * 0.04, y + h * 0.12, x + w / 2, y + h * 0.3);
  ctx.bezierCurveTo(x + w * 0.96, y + h * 0.12, x + w * 1.08, y + h * 0.55, x + w / 2, y + h * 0.92);
  ctx.closePath();
}

function flamePath(ctx, x, y, size) {
  const w = size, h = size;
  ctx.moveTo(x + w / 2, y + h);
  ctx.bezierCurveTo(x - w * 0.12, y + h * 0.72, x + w * 0.2, y + h * 0.45, x + w * 0.38, y + h * 0.2);
  ctx.bezierCurveTo(x + w * 0.44, y + h * 0.48, x + w * 0.66, y + h * 0.46, x + w * 0.62, y + h * 0.64);
  ctx.bezierCurveTo(x + w * 0.92, y + h * 0.5, x + w * 1.08, y + h * 0.74, x + w / 2, y + h);
  ctx.closePath();
}

/**
 * FX-1245：本机资产库里的图标/精灵。只画到图标槽（不整块铺屏），
 * 与 drawMetricIcon 共用 iconScale/offset/alpha 口径。
 * FX-1496：`tint = { color, strength }` —— 官方素材库的图标是**现成像素**，
 * 想让它跟着「图标颜色」走只能重新着色：先画进离屏画布，再用 `source-in`
 * 把颜色铺上去（只染已有像素，透明边缘不变）。强度 0 = 保持原图。
 * ⚠ 预览与「烘进背景」共用这一个函数（FX-1169），所以染出来的就是发布用的那一张。
 */
export function drawAssetIcon(ctx, image, box, { iconScale = 1, dx = 0, dy = 0, alpha = 1, fit = false, tint = null } = {}) {
  if (!ctx || !image || !box) return false;
  const s = clampIconScale(iconScale);
  const size = fit ? Math.max(1, Math.min(Number(box.w) || 1, Number(box.h) || 1)) : Math.max(4, Math.min(box.h * 0.72, box.w * 0.28) * s);
  const iw = Math.max(1, Number(image.width || image.naturalWidth) || 1);
  const ih = Math.max(1, Number(image.height || image.naturalHeight) || 1);
  const k = Math.min(size / iw, size / ih);
  const w = iw * k;
  const h = ih * k;
  const x = fit ? box.x + (size - w) / 2 : box.x + 2 + (Number(dx) || 0) + (size - w) / 2;
  const y = fit ? box.y + (size - h) / 2 : box.y + (box.h - size) / 2 + (Number(dy) || 0) + (size - h) / 2;
  const source = tintImageForDraw(image, tint, iw, ih);
  ctx.save();
  ctx.globalAlpha *= Math.max(0, Math.min(1, Number(alpha) || 1));
  ctx.drawImage(source || image, x, y, w, h);
  ctx.restore();
  return true;
}

/** `#rrggbb` 且强度 > 0 才算要染色。 */
function wantTint(tint) {
  if (!tint || typeof tint !== "object") return null;
  const color = String(tint.color || "").trim();
  if (!/^#[0-9a-f]{6}$/i.test(color)) return null;
  const strength = Math.max(0, Math.min(1, Number(tint.strength)));
  if (!(strength > 0)) return null;
  return { color, strength };
}

/* 染色结果按「图 + 颜色 + 强度 + 尺寸」缓存：图标每帧都重画，不缓存会每帧新建画布。 */
const tintCache = new Map();

/**
 * 把一张现成像素图染成某个颜色（保留透明度）。**只在浏览器里**做：
 * Node（单测）没有 document ⇒ 直接返回 null，调用方退回原图（不报错）。
 */
export function tintImageForDraw(image, tint, width, height) {
  const want = wantTint(tint);
  if (!want) return null;
  if (typeof document === "undefined" || !document.createElement) return null;
  const iw = Math.max(1, Math.round(Number(width) || 1));
  const ih = Math.max(1, Math.round(Number(height) || 1));
  const key = `${want.color}|${want.strength.toFixed(3)}|${iw}x${ih}|${String(image && (image.src || image.outerHTML) || "").slice(-64)}`;
  if (tintCache.has(key)) return tintCache.get(key);
  let out = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = iw;
    canvas.height = ih;
    const cx = canvas.getContext("2d");
    if (cx) {
      cx.clearRect(0, 0, iw, ih);
      cx.drawImage(image, 0, 0, iw, ih);
      cx.globalCompositeOperation = "source-in";   /* 只染已有 alpha 的像素 */
      cx.globalAlpha = want.strength;
      cx.fillStyle = want.color;
      cx.fillRect(0, 0, iw, ih);
      cx.globalAlpha = 1;
      cx.globalCompositeOperation = "source-over";
      out = canvas;
    }
  } catch { out = null; }
  if (tintCache.size > 64) tintCache.clear();
  tintCache.set(key, out);
  return out;
}

/**
 * 在画布上画一个指标图标。
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} kind steps/calories/heartRate/battery/elevation/temperature/floors/exercise/date_year
 * @param {{x:number,y:number,w:number,h:number}} box 画布像素
 * @param {string} [color]
 * @param {number} [scale]
 * @param {{variant?: "simple"|"outline"|"segmented"}} [options]
 *   FX-1211：三种静态图标样式。只影响 battery / heartRate / steps；其它指标仍画默认形态。
 *   ⚠ 电量**动态 12 帧**图标不走这里（`drawBatteryLevel` + 固件 `battery_icon_dir`），
 *     这里只给「数字组件 metric=battery 且显示图标」的静态图标用。
 */
export function drawMetricIcon(ctx, kind, box, color = DEFAULT_COLOR, scale = 1, options = {}) {
  if (!ctx || !box) return false;
  /* FX-1226：图标大小 / 位置（与 Link 的「图标大小 / 移动图标」同一能力）。
     FX-1363：几何收进 IconSlot.mjs（预览 / 烘焙 / 编译同一份）。 */
  const iconScale = clampIconScale(options.iconScale);
  const slot = metricIconSlot(box, { iconScale, dx: options.dx, dy: options.dy });
  /* FX-2672：独立图标层直接用层盒子（方形/2:1 盒里居中取最大正方形），不再套左侧图标槽。 */
  const drawSlot = options.fillBox === true
    ? (() => {
      const bw = Math.max(1, Number(box.w) || 0);
      const bh = Math.max(1, Number(box.h) || 0);
      const side = Math.max(4, Math.min(bw, bh));
      return {
        size: side,
        x: Number(box.x) + (bw - side) / 2 + (Number(options.dx) || 0),
        y: Number(box.y) + (bh - side) / 2 + (Number(options.dy) || 0),
      };
    })()
    : slot;
  const size = drawSlot.size;
  const x = drawSlot.x;
  const y = drawSlot.y;
  const s = Number(scale) > 0 ? Number(scale) : 1;
  const stroke = Math.max(1, size * 0.11);
  const wanted = String(options.variant || "simple");
  const variant = ["simple", "outline", "segmented"].includes(wanted) ? wanted : "simple";
  const TWO_PI = Math.PI * 2;
  ctx.save();
  ctx.globalAlpha *= Math.max(0, Math.min(1, Number(options.alpha) || 1));
  /* FX-1938：矢量图标也能吃渐变（`style.iconGradient`）。渐变坐标用**图标自己的槽**，
     与预览、发布烘焙同一份；素材库/官方帧图标是现成像素，仍走 tint 或原图。 */
  const gradientPaint = options.gradient && typeof options.gradient === "object"
    ? linearGradientFill(ctx, { x, y, w: size, h: size }, options.gradient)
    : null;
  ctx.fillStyle = gradientPaint || color || DEFAULT_COLOR;
  ctx.strokeStyle = gradientPaint || color || DEFAULT_COLOR;
  ctx.lineWidth = stroke;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  /* FX-1233：选了「更多图标」就画图标库里的 path；FX-1240：压力/体能/睡眠/负荷没选自绘时
     用图标库默认图形；无效/不可用则继续走自绘三样式。 */
  const requestedGlyph = String(options.glyph || "");
  /* FX-1665：默认（simple）先取开源 / 内置图标；明确选了描边 / 分段才走自绘。 */
  const glyphId = requestedGlyph && FACE_ICON_PATHS[requestedGlyph]
    ? requestedGlyph
    : (variant === "simple" ? defaultMetricGlyph(kind) : "");
  if (glyphId && drawGlyphIcon(ctx, glyphId, x, y, size)) {
    ctx.restore();
    return true;
  }
  ctx.beginPath();
  switch (kind) {
    case "steps": {
      /* 两只脚印：椭圆 + 短蹠骨 */
      if (variant === "segmented") {
        /* 分段：三根递增的步数条（一眼区分于脚印） */
        const barW = size * 0.18;
        const gap = size * 0.1;
        const heights = [0.34, 0.56, 0.8];
        heights.forEach((ratio, index) => {
          const barH = size * ratio;
          ctx.beginPath();
          roundedPath(ctx, x + index * (barW + gap), y + size * 0.9 - barH, barW, barH, barW * 0.24);
          ctx.fill();
        });
        break;
      }
      ctx.ellipse(x + size * 0.3, y + size * 0.62, size * 0.16, size * 0.24, -0.25, 0, TWO_PI);
      ctx.ellipse(x + size * 0.68, y + size * 0.32, size * 0.14, size * 0.2, -0.25, 0, TWO_PI);
      if (variant === "outline") ctx.stroke();
      else ctx.fill();
      break;
    }
    case "calories": {
      flamePath(ctx, x, y, size);
      ctx.fill();
      break;
    }
    case "heartRate": {
      heartPath(ctx, x, y, size);
      if (variant === "outline") {
        ctx.stroke();
      } else if (variant === "segmented") {
        /* 分段：裁进心形，画三条横带（露出的形状仍是心） */
        ctx.save();
        ctx.clip();
        const bandH = size * 0.13;
        const gap = size * 0.08;
        for (let index = 0; index < 3; index += 1) {
          ctx.beginPath();
          ctx.rect(x - size * 0.12, y + size * 0.24 + index * (bandH + gap), size * 1.24, bandH);
          ctx.fill();
        }
        ctx.restore();
      } else {
        ctx.fill();
      }
      break;
    }
    case "battery": {
      const bodyX = x + size * 0.06;
      const bodyY = y + size * 0.22;
      const bodyW = size * 0.74;
      const bodyH = size * 0.56;
      const tipX = x + size * 0.82;
      const tipY = y + size * 0.38;
      const tipW = size * 0.12;
      const tipH = size * 0.24;
      if (variant === "segmented") {
        ctx.beginPath();
        roundedPath(ctx, bodyX, bodyY, bodyW, bodyH, size * 0.1);
        ctx.stroke();
        ctx.beginPath();
        roundedPath(ctx, tipX, tipY, tipW, tipH, size * 0.04);
        ctx.fill();
        const pad = Math.max(1, stroke * 0.8);
        const innerX = bodyX + stroke + pad;
        const innerY = bodyY + stroke + pad;
        const innerW = Math.max(2, bodyW - (stroke + pad) * 2);
        const innerH = Math.max(2, bodyH - (stroke + pad) * 2);
        const gap = Math.max(1, innerW * 0.1);
        const barW = Math.max(1, (innerW - gap * 2) / 3);
        for (let index = 0; index < 3; index += 1) {
          ctx.beginPath();
          roundedPath(ctx, innerX + index * (barW + gap), innerY, barW, innerH, size * 0.03);
          ctx.fill();
        }
        break;
      }
      ctx.beginPath();
      roundedPath(ctx, bodyX, bodyY, bodyW, bodyH, size * 0.1);
      ctx.stroke();
      ctx.beginPath();
      roundedPath(ctx, tipX, tipY, tipW, tipH, size * 0.04);
      ctx.fill();
      ctx.beginPath();
      roundedPath(ctx, x + size * 0.16, y + size * 0.32, size * 0.24, size * 0.36, size * 0.04);
      if (variant === "outline") ctx.stroke();
      else ctx.fill();
      break;
    }
    case "elevation": {
      ctx.moveTo(x + size * 0.02, y + size * 0.86);
      ctx.lineTo(x + size * 0.34, y + size * 0.2);
      ctx.lineTo(x + size * 0.56, y + size * 0.58);
      ctx.lineTo(x + size * 0.7, y + size * 0.4);
      ctx.lineTo(x + size * 0.98, y + size * 0.86);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "temperature": {
      roundedPath(ctx, x + size * 0.36, y + size * 0.06, size * 0.28, size * 0.58, size * 0.14);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x + size * 0.5, y + size * 0.78, size * 0.2, 0, TWO_PI);
      ctx.fill();
      break;
    }
    case "floors": {
      ctx.moveTo(x + size * 0.04, y + size * 0.82);
      ctx.lineTo(x + size * 0.34, y + size * 0.82);
      ctx.lineTo(x + size * 0.34, y + size * 0.56);
      ctx.lineTo(x + size * 0.62, y + size * 0.56);
      ctx.lineTo(x + size * 0.62, y + size * 0.3);
      ctx.lineTo(x + size * 0.94, y + size * 0.3);
      ctx.lineTo(x + size * 0.94, y + size * 0.82);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "exercise": {
      ctx.arc(x + size * 0.5, y + size * 0.56, size * 0.36, 0, TWO_PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + size * 0.5, y + size * 0.56);
      ctx.lineTo(x + size * 0.5, y + size * 0.34);
      ctx.moveTo(x + size * 0.5, y + size * 0.56);
      ctx.lineTo(x + size * 0.66, y + size * 0.66);
      ctx.stroke();
      break;
    }
    case "date_year":
    case "calendar": {
      roundedPath(ctx, x + size * 0.08, y + size * 0.18, size * 0.84, size * 0.72, size * 0.08);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + size * 0.08, y + size * 0.4);
      ctx.lineTo(x + size * 0.92, y + size * 0.4);
      ctx.stroke();
      break;
    }
    default: {
      /* 未知指标不硬画一个假图标：留空比画错更安全。 */
      ctx.restore();
      return false;
    }
  }
  ctx.restore();
  return true;
}

/** 组件要不要图标、要哪个。 */
export function iconKindFor(component, binding, style) {
  if (!component) return "";
  const b = binding || component.binding || {};
  const st = style || component.style || {};
  /* FX-1705：控件槽在编辑器里是 `type:"number"` + `binding.metric:"complication"`，
     所以先按 **metric** 判，不能只认 component.type（否则掉进下面的 number 分支，
     kind 变成字符串 "complication" → 查不到任何字形 → 图标永远画不出来）。 */
  const isSlot = String(b.metric || component.binding?.metric || "") === "complication"
    || component.type === "complication";
  if (component.type === "heartRate") return "heartRate";
  if (component.type === "battery" && !isSlot) return "battery";
  /* FX-1652（站长 2026-11-26：「控件槽的图标没办法选择/修改」）：
     控件槽是 `type:"complication"`/`metric:"complication"`，旧实现这里一律返回 "" ⇒
     ① 列表左侧图标点不动（被判「这一项没有可换的图标」）；
     ② 就算写进 `iconGlyph`，预览/烘焙也不会画（wantsMetricIcon 被 iconKindFor 否掉）。
     现在：**有图标**（自选，或默认那一枚）才返回一个 kind（让绘制路径接管，glyph 优先）；
     没图标时保持 ""，仍由源包 `control_*_icon` / 固件画，不生成任何"我们配的"图标。 */
  if (isSlot) {
    /* FX-1705：按**当前预览指标**的 kind 画 —— 步数就画脚印、心率就画心，
       而不是拿 "complication" 去查字形（那样查不到）。 */
    if (!complicationIconChosen(component, b, st)) return "";
    return controlPreviewOf(b) || "complication";
  }
  if (component.type === "number") return String(b.metric || "steps");
  return "";
}

/**
 * FX-1613：控件槽自己选的图标（内置 / 开源 / 资产库）——
 * 只有**选了**才在画布上画、发布时烘进背景；没选时仍然完全交给源包的
 * `control_*_icon`（透传）或固件，不生成任何"我们配的"图标（FX-1532 的口径不变）。
 * 预览、烘焙、编译、透传过滤都问这一个函数。
 */
export function complicationIconChosen(component, binding, style) {
  const metric = String(binding?.metric ?? component?.binding?.metric ?? "");
  if (metric !== "complication") return false;
  const b = binding || component?.binding || {};
  const st = style || component?.style || {};
  const metricId = controlPreviewOf(b);
  /* V2 10：与编译/发布同一份决策（ControlSlotIcons.mjs）。
     明确关闭 > 显式替换 > 源包原件（透传层画，不自绘）> 手绘默认 > 无。 */
  const decision = controlSlotIconDecision(
    { ...(component || {}), binding: b, style: st },
    metricId,
    { defaultGlyphOf: defaultControlIconGlyph, page: b.page || "light" },
  );
  return decision.decision === "replacement-glyph"
    || decision.decision === "replacement-image"
    || decision.decision === "default";
}

/**
 * FX-1705：控件槽某个指标的**默认图标**（开源图标库优先 → 内置 → 空）。
 * 与 `drawMetricIcon` 的默认字形同一个来源（`defaultMetricGlyph`），不再另写一张表。
 */
export function defaultControlIconGlyph(metricId) {
  const id = String(metricId || "");
  if (!id || id === "complication") return "";
  return defaultMetricGlyph(id);
}

/**
 * FX-1705：控件槽把**当前预览指标**自己的图标设置叠到样式上（普通组件原样返回）。
 * 预览（DesignRenderPainters）、烘焙（drawDesignIcons）必须读同一份，否则「预览有、表上没有」。
 */
export function slotIconStyleOf(component, binding, style) {
  const b = binding || component?.binding || {};
  const st = style || component?.style || {};
  if (String(b.metric || component?.binding?.metric || "") !== "complication") return st;
  const metric = controlPreviewOf(b);
  const per = st.controlIcons && typeof st.controlIcons === "object" ? st.controlIcons[metric] : null;
  return per && typeof per === "object" ? { ...st, ...per } : st;
}

/**
 * FX-1363：这个组件会不会在**盒子左侧**画一个静态指标图标（发布时要烘进背景的那种）。
 * 与 `paintIcon` / `drawDesignIcons` 的分支严格一一对应：
 *   · 状态图标（status_*）走自己的一套，不占文字位置；
 *   · 天气 / 日出日落是固件按独立位置键画的，不在盒子左侧；
 *   · 控件槽：**只有选了图标**才让位（FX-1613；没选时源包图标由固件画，不占文字盒）；
 *   · 图表页没有静态图标；
 *   · 认不出的指标（没有自绘形状、也没有默认字形）**不画**，就不该让位。
 * 预览、烘焙、编译都问这一个函数 —— 否则"预览不叠、表上叠"。
 */
export function metricIconReservesText({ component, binding, style, metric } = {}) {
  if (!component || !binding) return false;
  /* FX-2672：独立图标层只画图标、没有文字，不需要让位。 */
  if (binding.iconOnly === true) return false;
  const kind = String(metric ?? binding.metric ?? "");
  const chosenSlotIcon = kind === "complication" && complicationIconChosen(component, binding, style);
  if (binding.showIcon !== true && !chosenSlotIcon) return false;
  const iconSet = style?.iconSet && typeof style.iconSet === "object" ? style.iconSet : null;
  if (iconSet && String(iconSet.kind || "").startsWith("status_")) return false;
  if (binding.showWeatherIcon === true || binding.showSunriseIcon === true || binding.showSunsetIcon === true) return false;
  if (kind === "chart_page") return false;
  /* FX-2237n：控件槽的源包图标自带绝对位置（`iconAt`）⇒ 数字不再为「左侧图标槽」让位；
     否则数字会被推右、和原图/别的指标叠在一起。 */
  if (kind === "complication") {
    const slotStyle = slotIconStyleOf(component, binding, style);
    if (slotStyle?.iconAt && typeof slotStyle.iconAt === "object") return false;
  }
  const iconKind = iconKindFor(component, binding, style);
  if (!iconKind) return false;
  return Boolean(metricIconWillPaint(iconKind, style));
}

/* 自绘形状覆盖的指标（与 drawMetricIcon 的 switch 一致）。 */
const METRIC_ICON_KINDS = new Set(["steps", "calories", "heartRate", "battery", "elevation", "temperature", "floors", "exercise", "date_year", "calendar"]);

/** 这个指标最终会不会画出一个图标（字形优先、其次自绘、最后是否有本机图标素材）。 */
export function metricIconWillPaint(kind, style) {
  const requested = String(style?.iconGlyph || "");
  if (requested && FACE_ICON_PATHS[requested]) return true;
  const variant = String(style?.iconStyle || "simple");
  if (variant === "simple" && defaultMetricGlyph(kind)) return true;
  if (style?.iconAssetId) return true;
  return METRIC_ICON_KINDS.has(String(kind || ""));
}

/**
 * 12 帧电量图标（00 充电 / 01 空 / 02–11 = 10%–100%），与固件 `battery_icon_dir` 同序。
 * 浏览器导出字库帧与预览共用这一份绘制。
 * @returns {{x:number,y:number,w:number,h:number}}
 */
export function drawBatteryLevel(ctx, box, percent, color = "#FFFFFF", { charging = false } = {}) {
  /* FX-1661：与 CorosLink 的默认电池帧完全同形（watchfaceDefaultIndicators.ts
     renderDefaultBatteryStates）：2:1 圆角电池、14% 描边、8% 正极、18% 圆角；
     01 空电红描边、≤20% 红色填充、00 充电画闪电。
     尺寸由调用方给（默认电池 = 屏宽 7.5%，高 = 宽 50%），这里不再二次改比例。 */
  const width = Math.max(8, Number(box.w) || 0);
  const height = Math.max(6, Number(box.h) || 0);
  const stroke = Math.max(2, height * 0.14);
  const tip = Math.max(2, width * 0.08);
  const bodyW = Math.max(4, width - tip);
  const radius = Math.max(1, height * 0.18);
  const level = Math.max(0, Math.min(100, Number(percent) || 0)) / 100;
  const empty = !charging && level <= 0;
  const outline = empty ? "#ff0000" : color;
  const fillColor = !charging && level <= 0.2 ? "#ff0000" : color;
  ctx.save();
  ctx.strokeStyle = outline;
  ctx.fillStyle = fillColor;
  ctx.lineWidth = stroke;
  /* 外壳：描边沿路径居中，收在画布内 */
  ctx.beginPath();
  roundedPath(ctx, stroke / 2, stroke / 2, bodyW - stroke, height - stroke, radius);
  ctx.stroke();
  /* 正极 */
  const tipHeight = Math.max(2, height * 0.42);
  ctx.fillRect(bodyW, (height - tipHeight) / 2, tip, tipHeight);
  const inset = stroke * 2;
  const innerWidth = bodyW - inset * 2;
  const innerHeight = height - inset * 2;
  if (charging) {
    const cx = bodyW / 2;
    const top = inset * 0.6;
    const bottom = height - inset * 0.6;
    const half = Math.max(2, innerWidth * 0.16);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx + half * 0.4, top);
    ctx.lineTo(cx - half, height / 2 + 1);
    ctx.lineTo(cx, height / 2 + 1);
    ctx.lineTo(cx - half * 0.4, bottom);
    ctx.lineTo(cx + half, height / 2 - 1);
    ctx.lineTo(cx, height / 2 - 1);
    ctx.closePath();
    ctx.fill();
  } else if (level > 0 && innerWidth > 0 && innerHeight > 0) {
    ctx.fillRect(inset, inset, Math.max(1, innerWidth * level), innerHeight);
  }
  ctx.restore();
  return { x: box.x, y: box.y, w: width, h: height };
}

/** FX-1983：把一张图片按“铺满并允许裁切”（cover）画进一个矩形。 */
export function drawImageCover(ctx, image, box, { alpha = 1 } = {}) {
  if (!ctx || !image || !box) return false;
  const bw = Math.max(1, Number(box.w) || 1);
  const bh = Math.max(1, Number(box.h) || 1);
  const iw = Math.max(1, Number(image.width || image.naturalWidth) || 1);
  const ih = Math.max(1, Number(image.height || image.naturalHeight) || 1);
  const scale = Math.max(bw / iw, bh / ih);
  const sw = bw / scale;
  const sh = bh / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.save();
  ctx.globalAlpha *= Math.max(0, Math.min(1, Number(alpha) || 1));
  ctx.drawImage(image, sx, sy, sw, sh, Number(box.x) || 0, Number(box.y) || 0, bw, bh);
  ctx.restore();
  return true;
}

/**
 * 把设计里所有动态组件的图标画到一张画布上（发布时烘进背景）。
 * `design` 用**画布同一套坐标**：800 画布就传 800 authoring 设计。
 */
export function drawDesignIcons(ctx, design, { scale = 1, firmwareOpacity = false, iconAssets = null, assets = null } = {}) {
  if (!ctx) return 0;
  let painted = 0;
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    if (!component || component.visible === false) continue;
    /* 电量默认是 12 帧动态图标，走固件 `battery_icon_dir`；只有「静态图标」模式才烘进背景。 */
    if (component.type === "battery" && String(component.binding?.iconMode || "") !== "static") continue;
    const defaults = DESIGN_TYPE_DEFAULTS[component.type] || { binding: {}, style: {} };
    const binding = { ...(defaults.binding || {}), ...(component.binding || {}) };
    /* FX-2671（FX-1613/FX-1833 同口径）：控件槽图标由固件 `control_*_icon` 画（预览 paintIcon 画），
       **绝不烘进 background.png**。以前手绘控件槽走「默认字形」判据被烘进背景 ⇒ 表上永远钉着一枚
       步数图标（切到心率/卡路里也不变，还会叠在别的元素/数字上）。 */
    if (String(binding.metric || "") === "complication" || component.type === "complication") continue;
    /* FX-1705：控件槽的图标按**当前预览指标**取（与预览同一份 `slotIconStyleOf`）。 */
    const style = slotIconStyleOf(component, binding, { ...(defaults.style || {}), ...(component.style || {}) });
    const iconSet = style.iconSet && typeof style.iconSet === "object" ? style.iconSet : null;
    /* FX-1247：状态图标由固件按状态键画，不烘进背景。 */
    if (String(iconSet?.kind || "").startsWith("status_")) continue;
    const iconSetKey = iconSet
      ? `iconset:${String(iconSet.kind === "weather" ? iconSet.day?.id || iconSet.night?.id : iconSet.set?.id) || ""}`
      : "";
    const wantsWeatherIcon = binding.showWeatherIcon === true && iconSetKey;
    const wantsSolarIcon = (binding.showSunriseIcon === true || binding.showSunsetIcon === true) && iconSetKey;
    const wantsMetricIcon = (binding.showIcon === true || complicationIconChosen(component, binding, style)) && Boolean(iconKindFor(component, binding, style));
    if (!wantsWeatherIcon && !wantsSolarIcon && !wantsMetricIcon) continue;
    const kind = iconKindFor(component, binding, style);
    const box = component.box;
    if (!box) continue;
    /* FX-1240：正常模式固件组件没有 opacity 键；只有显式 AOD 烘焙才按 alpha。 */
    const alpha = firmwareOpacity && Number.isFinite(Number(component.opacity))
      ? Math.max(0, Math.min(1, Number(component.opacity)))
      : 1;
    if (alpha <= 0) continue;
    /* FX-1246：天气 / 日出日落图标由固件按 config 画，**不能烘进 background.png**
       （否则表上会出现两层图标）。预览由 paintIcon 画同一份帧。 */
    if (wantsWeatherIcon || wantsSolarIcon) continue;
    if (!kind) continue;
    const assetImage = iconAssets instanceof Map ? iconAssets.get(String(style.iconAssetId || "")) : null;
    const iconOnly = binding.iconOnly === true;
    /* FX-1382：指标图标统一走左侧图标槽（与预览/编译同一份几何）。
       FX-2672：独立图标层直接用组件盒子。 */
    const iconSlotBox = () => {
      if (iconOnly) {
        return {
          x: Number(box.x) * scale, y: Number(box.y) * scale,
          w: Number(box.w) * scale, h: Number(box.h) * scale,
        };
      }
      const slot = metricIconSlot({
        x: Number(box.x) * scale, y: Number(box.y) * scale,
        w: Number(box.w) * scale, h: Number(box.h) * scale,
      }, {
        iconScale: style.iconScale,
        dx: (Number(style.iconOffsetX) || 0) * scale,
        dy: (Number(style.iconOffsetY) || 0) * scale,
      });
      return { x: slot.x, y: slot.y, w: slot.size, h: slot.size };
    };
    /* FX-1983（站长 2026-12-04）：控件槽换成“自己的图片”——
       任意尺寸图片按图标格铺满（cover，允许裁切），预览与发布同一份像素。 */
    const slotImageId = String(component.style?.slotImage?.imageId || "");
    const slotImage = slotImageId && assets instanceof Map ? assets.get(slotImageId) : null;
    const slotImageDrawable = slotImage?.image || slotImage;
    if (slotImageDrawable && drawImageCover(ctx, slotImageDrawable, iconSlotBox(), { alpha })) {
      painted += 1;
      continue;
    }
    if (style.iconAssetId && assetImage) {
      /* FX-1496：官方素材库的图标是现成像素 —— 只有勾了「按图标颜色重新着色」才染，
         默认保持原图（老稿一个像素都不变）。染色在 drawAssetIcon 里做，
         预览与「烘进背景」共用这个函数，所以发布的就是看到的。 */
      const tintColor = String(style.iconColor || "");
      const tint = style.iconRecolor === true && /^#[0-9a-f]{6}$/i.test(tintColor)
        ? { color: tintColor, strength: 1 } : null;
      const ok = drawAssetIcon(ctx, assetImage, iconSlotBox(), { alpha, fit: true, tint });
      if (ok) painted += 1;
      continue;
    }
    /* FX-1380：源模板的步数 / 心率官方图标优先。 */
    const templateImage = iconAssets instanceof Map ? iconAssets.get(`template:${kind}`) : null;
    const iconStyleKind = String(style.iconStyle || "simple");
    if (templateImage && !style.iconGlyph && iconStyleKind === "simple") {
      const ok = drawAssetIcon(ctx, templateImage, iconSlotBox(), { alpha, fit: true });
      if (ok) painted += 1;
      continue;
    }
    const ok = drawMetricIcon(ctx, kind, {
      x: Number(box.x) * scale, y: Number(box.y) * scale,
      w: Number(box.w) * scale, h: Number(box.h) * scale,
    }, style.iconColor || style.color || DEFAULT_COLOR, scale, {
      variant: style.iconStyle,
      glyph: style.iconGlyph,
      iconScale: style.iconScale,
      dx: (Number(style.iconOffsetX) || 0) * scale,
      dy: (Number(style.iconOffsetY) || 0) * scale,
      alpha,
      gradient: style.iconGradient,
      fillBox: iconOnly,
    });
    if (ok) painted += 1;
  }
  return painted;
}

/** 指标单位文本（预览里拼在数字后面，表上需要单独烘一张）。 */
export const METRIC_UNITS = {
  calories: "kcal", heartRate: "bpm", elevation: "m", temperature: "°", floors: "fl", stamina: "%",
  barometer: "hPa",
  today_run: "km", today_bike: "km", today_swim: "km", today_elev: "m",
  week_run: "km", week_bike: "km", week_swim: "km", week_elev: "m",
  weather_temp: "°", weather_temp_min: "°", weather_temp_max: "°",
  weather_rainfall: "%", weather_humidity: "%",
};

function drawSuffix(ctx, text, { x, box, fontSize, style, color }) {
  if (!text) return false;
  const face = faceFromStyle({ ...style, fontSize: Math.max(6, fontSize * 0.5) });
  ctx.save();
  ctx.font = fontString(face);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = color;
  fillTextSheared(ctx, text, x, box.y + box.h / 2, face, { color });
  ctx.restore();
  return true;
}

/**
 * FX-1170：把「预览里有、config 里没有」的静态附加物烘进背景：
 *   · 时间冒号（小时与分钟之间）
 *   · AM/PM
 *   · 数字单位（kcal / bpm / m …）
 * 这些都是定死不变的，放背景里不需要固件支持；AOD 背景会一起压暗。
 */
export function drawDesignExtras(ctx, design, { scale = 1, templateFonts = null, officialFonts = null, firmwareOpacity = false } = {}) {
  if (!ctx) return 0;
  let painted = 0;
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    if (!component || component.visible === false) continue;
    const defaults = DESIGN_TYPE_DEFAULTS[component.type] || { binding: {}, style: {} };
    const binding = { ...(defaults.binding || {}), ...(component.binding || {}) };
    const style = { ...(defaults.style || {}), ...(component.style || {}) };
    const box = component.box;
    if (!box) continue;
    const boxPx = {
      x: Number(box.x) * scale, y: Number(box.y) * scale,
      w: Number(box.w) * scale, h: Number(box.h) * scale,
    };
    const fontSize = Math.max(8, (Number(style.fontSize) || 40) * scale);
    const color = style.color || DEFAULT_COLOR;
    /* FX-1240：正常模式固件组件没有透明度键；只有显式 AOD 烘焙才按 alpha。 */
    const alpha = firmwareOpacity && Number.isFinite(Number(component.opacity))
      ? Math.max(0, Math.min(1, Number(component.opacity)))
      : 1;
    if (alpha <= 0) continue;
    if (component.type === "time") {
      const part = binding.part === "hours" || binding.part === "minutes" || binding.part === "seconds"
        ? binding.part : "hourMinute";
      if (part === "hourMinute") {
        const masterSize = Math.max(8, Number(style.fontSize) || 40);
        const face = faceFromStyle({ ...style, fontSize: masterSize * scale });
        const slots = binding.showSeconds ? 6 : 4;
        /* FX-1180：模板字模模式用模板的格子（与预览/表上同一批 PNG 的尺寸）。
           FX-1192：官方字体用**官方字形的格子**；用模板格子会把冒号画偏。 */
        const official = officialFonts instanceof Map ? officialFonts.get(String(component.id)) : null;
        const officialDigits = official && official.kind === "digits" ? official : null;
        const tpl = templateFonts?.roles?.digits;
        const tplBase = tpl && Number(templateFonts.screen) > 0 ? 800 / Number(templateFonts.screen) : 1;
        const cell = officialDigits
          ? { width: officialDigits.w * scale, height: officialDigits.h * scale }
          : tpl
            ? { width: tpl.w * tplBase * scale, height: tpl.h * tplBase * scale }
            : cellSizeFromInk(digitInkBox(ctx, face, { expandItalic: false }));
        const totalW = cell.width * slots;
        const align = style.align === "left" ? "left" : style.align === "right" ? "right" : "center";
        const blockX = align === "left" ? Math.round(boxPx.x)
          : align === "right" ? Math.round(boxPx.x + boxPx.w - totalW)
            : Math.round(boxPx.x + (boxPx.w - totalW) / 2);
        const startX = blockX + cell.width * 2;
        const startY = Math.round(boxPx.y + (boxPx.h - cell.height) / 2);
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.font = fontString(face);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = color;
        fillTextSheared(ctx, ":", startX, startY + cell.height / 2, face, { color });
        ctx.restore();
        painted += 1;
      }
      if (binding.showAmPmIcon) {
        /* FX-1176：AM/PM 改成**固件原生** am_icon/pm_icon（见 DesignCorosCompile.addTime）。
           以前在这里把字面 "AM" 烘进背景 ⇒ PM 时段表上也是 AM。这里只留注释，
           不再画任何东西，避免"背景里一份 + 固件一份"。 */
      }
    } else if ((component.type === "number" || component.type === "heartRate") && binding.showUnit === true) {
      const unit = String(binding.unit || METRIC_UNITS[binding.metric] || METRIC_UNITS[component.type] || "");
      if (unit) {
        ctx.save();
        ctx.globalAlpha *= alpha;
        if (drawSuffix(ctx, unit, { x: boxPx.x + boxPx.w + 4, box: boxPx, fontSize, style, color })) painted += 1;
        ctx.restore();
      }
    }
  }
  return painted;
}

