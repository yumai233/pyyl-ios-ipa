/* ============================================================
   FX-1190 · 文字描边 / 阴影 / 发光（烘进 PNG）
   ------------------------------------------------------------
   固件只有 `_font` / `_font_color` 两个键 —— 描边/阴影/发光**必须烘进位图**。
   CorosLink 的 `watchfaceCompose.applyFirmwareEffects` 就是干这个（它对每个精灵
   做描边/阴影/发光并扩边 padding）。

   本模块只做「在一段文字上按顺序画：阴影/发光 → 描边 → 填充」，
   预览与导出 PNG 帧共用同一份 —— 不然又是两套画面。

   字段（与 `FontPresets` 的 typography 同名，不另造一套）：
     strokeWidth / strokeColor
     shadowBlur / shadowColor / shadowAlpha（0–100）
     glow / glowColor / glowAlpha（0–100）
   尺寸单位 = **母版 px**，调用方乘 `scale`。
   ============================================================ */

import {
  GLYPH_ENGINE_SOURCE,
  watchfaceEffectPadding,
  watchfaceStrokePadding,
} from "./GlyphEngine.mjs";

export { GLYPH_ENGINE_SOURCE };

export const EFFECT_DEFAULTS = Object.freeze({
  strokeWidth: 0,
  strokeColor: "#000000",
  shadowBlur: 0,
  shadowColor: "#000000",
  shadowAlpha: 0,
  glow: 0,
  glowColor: "#FFFFFF",
  glowAlpha: 0,
});

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
const hex6 = (value) => (/^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : "");

export function normalizeEffects(style = {}) {
  return {
    strokeWidth: clamp(style?.strokeWidth, 0, 40),
    strokeColor: hex6(style?.strokeColor) || EFFECT_DEFAULTS.strokeColor,
    strokePaint: style?.strokePaint === "linear" ? "linear" : "solid",
    strokeFrom: hex6(style?.strokeFrom) || hex6(style?.strokeColor) || EFFECT_DEFAULTS.strokeColor,
    strokeTo: hex6(style?.strokeTo) || "#000000",
    strokeAngle: clamp(style?.strokeAngle, -360, 360),
    strokePosition: style?.strokePosition === "center" ? "center" : "outside",
    shadowBlur: clamp(style?.shadowBlur, 0, 60),
    shadowColor: hex6(style?.shadowColor) || EFFECT_DEFAULTS.shadowColor,
    shadowAlpha: clamp(style?.shadowAlpha, 0, 100),
    shadowOffsetX: clamp(style?.shadowOffsetX, -60, 60),
    shadowOffsetY: clamp(style?.shadowOffsetY, -60, 60),
    glow: clamp(style?.glow, 0, 60),
    glowColor: hex6(style?.glowColor) || EFFECT_DEFAULTS.glowColor,
    glowAlpha: clamp(style?.glowAlpha, 0, 100),
  };
}

/* FX-1270：阴影栈（外阴影；内阴影见 FX-1280）。
   FX-1280：新增 `normalizeShadowStack()` —— **全部**阴影层（outer + inner），只给界面与
   内阴影渲染用；`normalizeEffectStack()` 保持"只外阴影"，因为它被 fillTextWithEffects 直接消费，
   让它吐出 inner 会被当成外阴影画一遍（预览就错了）。两张表同源、只是投影不同。 */
export function normalizeShadowStack(style = {}) {
  const list = Array.isArray(style?.effects) ? style.effects : [];
  return list
    .filter((item) => item && item.enabled !== false)
    .map((item, index) => {
      const inner = item.type === "inner";
      return {
        id: String(item.id || `fx${index}`),
        type: inner ? "inner" : "outer",
        color: hex6(item.color) || "#000000",
        blur: clamp(item.blur, 0, 64),
        offsetX: clamp(item.offsetX, -64, 64),
        offsetY: clamp(item.offsetY, -64, 64),
        opacity: clamp(item.opacity, 0, 100),
        /* spread 只有内阴影用得到（外阴影的 spread 上游也是离屏膨胀，本轮不做）。 */
        ...(inner ? { spread: clamp(item.spread, -32, 64) } : {}),
      };
    });
}

export function normalizeEffectStack(style = {}) {
  const list = Array.isArray(style?.effects) ? style.effects : [];
  if (list.length) {
    return list.filter((item) => item && item.enabled !== false && item.type !== "inner").map((item, index) => ({
      id: String(item.id || `fx${index}`),
      type: "outer",
      color: hex6(item.color) || "#000000",
      blur: clamp(item.blur, 0, 60),
      offsetX: clamp(item.offsetX, -60, 60),
      offsetY: clamp(item.offsetY, -60, 60),
      opacity: clamp(item.opacity, 0, 100),
    }));
  }
  const e = normalizeEffects(style);
  const out = [];
  if (e.shadowBlur > 0 && e.shadowAlpha > 0) {
    out.push({ id: "legacy-shadow", type: "outer", color: e.shadowColor, blur: e.shadowBlur, offsetX: e.shadowOffsetX, offsetY: e.shadowOffsetY, opacity: e.shadowAlpha });
  }
  if (e.glow > 0 && e.glowAlpha > 0) {
    out.push({ id: "legacy-glow", type: "outer", color: e.glowColor, blur: e.glow, offsetX: 0, offsetY: 0, opacity: e.glowAlpha });
  }
  return out;
}

/* FX-1270：描边栈（支持渐变/位置/粗细；inside 需要字形路径，钳到 center 并在界面标注）。 */
export function normalizeStrokeStack(style = {}) {
  const list = Array.isArray(style?.strokes) ? style.strokes : [];
  if (list.length) {
    return list.filter((item) => item && item.enabled !== false).map((item, index) => {
      const paint = item.paint && typeof item.paint === "object" ? item.paint : {};
      const kind = paint.kind === "linear" ? "linear" : "solid";
      return {
        id: String(item.id || `stroke-${index}`),
        paint: kind === "linear"
          ? { kind, from: hex6(paint.from) || "#FFFFFF", to: hex6(paint.to) || "#000000", angle: clamp(paint.angle, -360, 360) }
          : { kind, color: hex6(paint.color) || "#000000" },
        opacity: clamp(item.opacity ?? 1, 0, 1),
        position: item.position === "center" ? "center" : "outside",
        weight: clamp(item.weight, 1, 64) || 1,
      };
    });
  }
  const e = normalizeEffects(style);
  if (e.strokeWidth <= 0) return [];
  return [{
    id: "legacy-stroke",
    paint: e.strokePaint === "linear"
      ? { kind: "linear", from: e.strokeFrom, to: e.strokeTo, angle: e.strokeAngle }
      : { kind: "solid", color: e.strokeColor },
    opacity: 1,
    position: e.strokePosition,
    weight: e.strokeWidth,
  }];
}

export function hasEffects(style) {
  const e = normalizeEffects(style);
  if (e.strokeWidth > 0 || (e.shadowBlur > 0 && e.shadowAlpha > 0) || (e.glow > 0 && e.glowAlpha > 0)) return true;
  /* FX-1270：栈字段（描边层 / 效果层）也算"有效果"。
     FX-1280：内阴影同样算 —— 它现在真的会画。 */
  return normalizeStrokeStack(style).length > 0 || normalizeShadowStack(style).length > 0;
}

/* ============================================================
   INK-031247 R2：产品设计字段 → 上游 watchfaceEditorStrokes/Effects 入参
   产品用 offsetX/offsetY，上游用 distance/angle；产品 opacity 0–100，上游 0–1。
   数组存在时原样保留 disabled/inner/inside，不再把内阴影/内侧描边丢掉。
   ============================================================ */
export function toReferenceStrokeStack(style = {}) {
  const list = Array.isArray(style?.strokes) ? style.strokes : [];
  if (list.length) {
    return list.map((item, index) => {
      const paint = item?.paint && typeof item.paint === "object" ? item.paint : {};
      return {
        id: String(item?.id || `stroke-${index}`),
        enabled: item?.enabled !== false,
        paint: paint.kind === "linear" || paint.kind === "linear-gradient"
          ? {
            kind: "linear-gradient",
            from: hex6(paint.from) || "#51e0b5",
            to: hex6(paint.to) || "#000000",
            angle: Number.isFinite(Number(paint.angle)) ? Number(paint.angle) : 90,
          }
          : { kind: "solid", color: hex6(paint.color) || "#51e0b5" },
        opacity: Math.max(0, Math.min(1, Number(item?.opacity ?? 1))),
        position: item?.position === "inside" || item?.position === "center" ? item.position : "outside",
        weight: Math.max(1, Math.min(64, Number(item?.weight) || 1)),
      };
    });
  }
  return normalizeStrokeStack(style).map((item) => ({
    ...item,
    paint: item.paint.kind === "linear"
      ? { kind: "linear-gradient", from: item.paint.from, to: item.paint.to, angle: item.paint.angle }
      : { kind: "solid", color: item.paint.color },
  }));
}

export function toReferenceEffectStack(style = {}) {
  const list = Array.isArray(style?.effects) ? style.effects : [];
  if (list.length) {
    return list.map((item, index) => {
      const offsetX = Number(item?.offsetX) || 0;
      const offsetY = Number(item?.offsetY) || 0;
      const distance = Number.isFinite(Number(item?.distance))
        ? Number(item.distance)
        : Math.hypot(offsetX, offsetY);
      const angle = Number.isFinite(Number(item?.angle))
        ? Number(item.angle)
        : (offsetX || offsetY ? (Math.atan2(offsetY, offsetX) * 180) / Math.PI : 45);
      return {
        id: String(item?.id || `fx${index}`),
        kind: item?.type === "inner" || item?.kind === "inner-shadow" ? "inner-shadow" : "outer-shadow",
        enabled: item?.enabled !== false,
        color: hex6(item?.color) || "#000000",
        opacity: Math.max(0, Math.min(1, Number(item?.opacity ?? 35) / 100)),
        blur: Math.max(0, Math.min(64, Number(item?.blur) || 0)),
        spread: Math.max(-32, Math.min(64, Number(item?.spread) || 0)),
        distance: Math.max(0, Math.min(128, distance)),
        angle,
      };
    });
  }
  return normalizeEffectStack(style).map((item) => ({
    ...item,
    kind: "outer-shadow",
    color: item.color,
    opacity: Math.max(0, Math.min(1, Number(item.opacity) / 100)),
    distance: Math.hypot(Number(item.offsetX) || 0, Number(item.offsetY) || 0),
    angle: item.offsetX || item.offsetY
      ? (Math.atan2(Number(item.offsetY) || 0, Number(item.offsetX) || 0) * 180) / Math.PI
      : 45,
    spread: 0,
  }));
}

/** 效果会画到文字墨迹之外多少（母版 px；上游四边 padding 的最大值）。 */
export function effectPadding(style) {
  const strokes = watchfaceStrokePadding(toReferenceStrokeStack(style), 1);
  const effects = watchfaceEffectPadding(toReferenceEffectStack(style), 1);
  return Math.max(strokes.left, strokes.top, strokes.right, strokes.bottom, effects.left, effects.top, effects.right, effects.bottom);
}

/* 渐变描边的坐标系：整段文字的外框（没有就按当前这段字形量）。 */
function paintGradient(ctx, paint, text, x, y, paintBox) {
  const box = paintBox && Number.isFinite(paintBox.w) && paintBox.w > 0
    ? paintBox
    : { x, y: y - 1, w: Math.max(1, Number(ctx.measureText?.(text)?.width) || 1), h: 2 };
  const cx = Number(box.x) || 0;
  const cy = Number(box.y) || 0;
  const w = Math.max(1, Number(box.w) || 1);
  const h = Math.max(1, Number(box.h) || 1);
  const angle = (Number(paint.angle) || 0) * Math.PI / 180;
  /* 让渐变横跨整段墨迹：中心向两边各伸一半。 */
  const half = Math.hypot(w, h) / 2;
  const dx = Math.cos(angle) * half;
  const dy = Math.sin(angle) * half;
  const mx = cx + w / 2;
  const my = cy + h / 2;
  const gradient = ctx.createLinearGradient(mx - dx, my - dy, mx + dx, my + dy);
  gradient.addColorStop(0, paint.from);
  gradient.addColorStop(1, paint.to);
  return gradient;
}

function rgba(hex, alpha) {
  const h = hex6(hex) || "#000000";
  const a = clamp(alpha, 0, 100) / 100;
  return `rgba(${parseInt(h.slice(1, 3), 16)},${parseInt(h.slice(3, 5), 16)},${parseInt(h.slice(5, 7), 16)},${a})`;
}

/**
 * 在一段文字上画效果。调用方负责 save/restore 之外的状态（font/fillStyle 由这里设）。
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} x
 * @param {number} y  alphabetic 基线
 * @param {{color:string, style:object, scale?:number}} options
 */
export function fillTextWithEffects(ctx, text, x, y, { color = "#FFFFFF", style = {}, scale = 1, paintBox = null } = {}) {
  const k = Number(scale) > 0 ? Number(scale) : 1;
  ctx.save();
  ctx.fillStyle = color;
  if (hasEffects(style)) {
    /* ① 效果层（外阴影 / 发光）：先画在后面，每层各自一套颜色。
       多层的顺序就是数组顺序 —— 后画的盖住先画的（与上游 effects 语义一致）。 */
    for (const item of normalizeEffectStack(style)) {
      if (item.opacity <= 0) continue;
      ctx.save();
      ctx.shadowColor = rgba(item.color, item.opacity);
      ctx.shadowBlur = item.blur * k;
      ctx.shadowOffsetX = item.offsetX * k;
      ctx.shadowOffsetY = item.offsetY * k;
      ctx.fillText(text, x, y);
      ctx.restore();
    }
    /* ② 描边层：支持实色 / 渐变，outside 用双倍线宽再让填充盖掉内侧。
       inside 需要字形轮廓，Canvas 2D 拿不到 ⇒ 归一化时钳到 center（界面已标注）。 */
    for (const item of normalizeStrokeStack(style)) {
      ctx.save();
      const outer = item.position === "outside";
      ctx.lineWidth = Math.max(0.5, item.weight * k * (outer ? 2 : 1));
      ctx.globalAlpha *= item.opacity;
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.strokeStyle = item.paint.kind === "linear"
        ? paintGradient(ctx, item.paint, text, x, y, paintBox)
        : item.paint.color;
      ctx.strokeText(text, x, y);
      ctx.restore();
    }
  }
  ctx.fillText(text, x, y);
  ctx.restore();
}
