/* ============================================================
   FX-1280 · 内阴影（inner shadow）—— 纯算法 + 注入式画布
   ------------------------------------------------------------
   依据：CorosLink-0.1.68/src/watchfaces/watchfaceEditorEffects.ts
     `coloredShadowMask(..., inverse=true)` + `renderWatchfaceCanvasEffects`
     （内阴影 = 整块白 − 源 alpha → 模糊 → 偏移 → 源色 source-in → 再用 base 的
      alpha destination-in 裁回字形/图案内部）。逐条照抄，只去掉 P3/HTMLCanvas 的类型标注。

   为什么单独一个文件、还要注入 `createCanvas`：
     · 内核/渲染器是**零 DOM** 的（R03 铁律）；画布只能由调用方给（浏览器用
       OffscreenCanvas / document.createElement，测试用最小桩）。
     · 没有画布工厂 = 这条能力**退化成无操作**，绝不抛错、绝不把整张图弄坏
       （协议 7：可选能力不许拖垮主流程）。
   ============================================================ */

import { normalizeShadowStack } from "./DesignRenderEffects.mjs";

const clamp = (value, min, max) => (Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : min);
const hex6 = (value) => (/^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value).toLowerCase() : "");

/** 一条内阴影的归一化形状（与我们 style.effects 的字段同名，单位：母版 px / 0–1）。 */

/**
 * 从 `style` 里取出「要画的内阴影」。
 * 只认 `style.effects` 里 `type === "inner"` 且没被禁用、不透明 > 0 的项；
 * 旧字段（shadowBlur 等）是外阴影，不在这里。
 * FX-1280：归一化只用 `normalizeShadowStack()` 这一份（界面/渲染同一个口径），
 * 这里不再自己解析一遍字段。
 */
export function innerShadowStack(style = {}) {
  return normalizeShadowStack(style)
    .filter((item) => item.type === "inner" && item.opacity > 0
      && (item.blur > 0 || item.offsetX !== 0 || item.offsetY !== 0 || (item.spread || 0) !== 0))
    .map((item) => ({
      id: item.id,
      color: item.color,
      opacity: clamp(item.opacity / 100, 0, 1),
      blur: item.blur,
      offsetX: item.offsetX,
      offsetY: item.offsetY,
      spread: item.spread || 0,
    }));
}

/** 内阴影要不要外扩画布：模糊 + 偏移 + spread 的最大伸出量（母版 px）。 */
export function innerShadowPadding(effects = []) {
  let pad = 0;
  for (const effect of effects) {
    const reach = effect.blur * 2 + Math.max(0, effect.spread)
      + Math.abs(effect.offsetX) + Math.abs(effect.offsetY);
    pad = Math.max(pad, reach);
  }
  return Math.ceil(pad);
}

/**
 * 内阴影的 spread 符号（上游 `watchfaceShadowMaskSpread(effect, scale, inverse)`：
 * 内阴影是"向内扩"，所以反相遮罩的 spread 要取负）。
 */
export function innerMaskSpread(effect, scale = 1) {
  return -Number(effect?.spread || 0) * (Number.isFinite(scale) && scale > 0 ? scale : 1);
}

/** 缩放出「源 alpha 的膨胀/腐蚀遮罩」——逐字照抄上游 drawSpreadMask。 */
function drawSpreadMask(context, source, width, height, spread) {
  if (spread < 0) {
    const radius = Math.abs(spread);
    const samples = Math.max(8, Math.min(32, Math.ceil(radius * 1.5)));
    context.drawImage(source, 0, 0, width, height);
    context.globalCompositeOperation = "destination-in";
    for (let index = 0; index < samples; index += 1) {
      const angle = (index / samples) * Math.PI * 2;
      context.drawImage(source, Math.cos(angle) * radius, Math.sin(angle) * radius, width, height);
    }
    context.globalCompositeOperation = "source-over";
    return;
  }
  context.drawImage(source, 0, 0, width, height);
  if (spread <= 0) return;
  const samples = Math.max(12, Math.min(40, Math.ceil(spread * 1.5)));
  for (const radius of [spread / 3, (spread * 2) / 3, spread]) {
    for (let index = 0; index < samples; index += 1) {
      const angle = (index / samples) * Math.PI * 2;
      context.drawImage(source, Math.cos(angle) * radius, Math.sin(angle) * radius, width, height);
    }
  }
}

/**
 * 在一块已经画好该图层像素的画布上叠加内阴影（就地改）。
 * @param {{width:number,height:number,getContext:Function}} canvas 图层画布
 * @param {Array} effects `innerShadowStack()` 的结果
 * @param {{scale?:number, createCanvas:Function}} options 画布工厂（必须给，否则直接返回）
 * @returns {boolean} 是否真的画了
 */
export function applyInnerShadows(canvas, effects, options = {}) {
  const list = Array.isArray(effects) ? effects : [];
  if (!list.length || !canvas || typeof options.createCanvas !== "function") return false;
  const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
  const width = Math.max(1, Math.ceil(canvas.width));
  const height = Math.max(1, Math.ceil(canvas.height));
  const make = (w, h) => {
    const created = options.createCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
    const ctx = created && typeof created.getContext === "function" ? created.getContext("2d") : null;
    return ctx ? { canvas: created, ctx } : null;
  };
  const base = make(width, height);
  if (!base) return false;
  base.ctx.drawImage(canvas, 0, 0);

  let painted = false;
  for (const effect of list) {
    const spread = make(width, height);
    const blurred = make(width, height);
    const clipped = make(width, height);
    if (!spread || !blurred || !clipped) continue;
    drawSpreadMask(spread.ctx, base.canvas, width, height, innerMaskSpread(effect, scale));
    /* 反相遮罩 = 整块白 − 膨胀后的源 alpha。 */
    blurred.ctx.fillStyle = "#ffffff";
    blurred.ctx.fillRect(0, 0, width, height);
    blurred.ctx.globalCompositeOperation = "destination-out";
    blurred.ctx.drawImage(spread.canvas, 0, 0);
    blurred.ctx.globalCompositeOperation = "source-over";
    /* 模糊 + 偏移；不支持 ctx.filter 的环境退化成不模糊（仍比丢掉整条能力好）。 */
    const offsetX = Math.round(effect.offsetX * scale);
    const offsetY = Math.round(effect.offsetY * scale);
    const mask = make(width, height);
    if (!mask) continue;
    try { mask.ctx.filter = effect.blur > 0 ? `blur(${effect.blur * scale}px)` : "none"; } catch { /* 老浏览器 */ }
    mask.ctx.drawImage(blurred.canvas, offsetX, offsetY);
    try { mask.ctx.filter = "none"; } catch { /* ignore */ }
    /* 遮罩 → 源色（保留 alpha）。 */
    mask.ctx.globalCompositeOperation = "source-in";
    mask.ctx.globalAlpha = effect.opacity;
    mask.ctx.fillStyle = effect.color;
    mask.ctx.fillRect(0, 0, width, height);
    mask.ctx.globalAlpha = 1;
    /* 只留图层自己的形状内部，再叠回图层。 */
    clipped.ctx.drawImage(mask.canvas, 0, 0);
    clipped.ctx.globalCompositeOperation = "destination-in";
    clipped.ctx.drawImage(base.canvas, 0, 0);
    clipped.ctx.globalCompositeOperation = "source-over";
    base.ctx.drawImage(clipped.canvas, 0, 0);
    painted = true;
  }
  if (!painted) return false;
  const out = canvas.getContext("2d");
  if (!out) return false;
  out.save();
  out.globalCompositeOperation = "copy";
  out.drawImage(base.canvas, 0, 0);
  out.restore();
  return true;
}
