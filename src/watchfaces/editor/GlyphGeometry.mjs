/* ============================================================
   FX-1177 · 字模格子几何（CorosLink 0.1.68 逐行移植）
   ------------------------------------------------------------
   站长（2026-11-11）：「表盘安装之后跟实际上面仍然有差距……完完全全按照 link 的规范，
   link 他们编辑是什么样子的逻辑，我们就必须得用他们完全一样的逻辑。」

   为什么必须换掉旧算法：
     · 旧导出：格宽 = **整族推进宽**（advance）+ 4，格高 = 字号 × 1.25，
       字形从格内 x=2 起画、按基线对齐。
     · CorosLink（`fixedMetricDigitCanvas` / `renderDigitSprite` / `dateSizeForFontSize`）：
       格宽 = ceil(**墨迹宽** / 0.96) + 2，格高 = ceil(**墨迹高** / 0.96) + 2，
       字形按**自己的墨迹盒**在格内水平+垂直居中。
     推进宽 ≠ 墨迹宽（左右留白、斜体溢出、表格数字宽度都不同），
     所以同样的字号，两套算法出来的格子宽高与字的位置都不一样 ——
     表上是按 PNG 一格一格贴的，预览是按旧算法画的，差距就是这么来的。

   本模块是**唯一一份**格子算法，导出与预览都读它：
     · `DesignFontExport.renderFrameSet()`   → 出 PNG 帧
     · `DesignRenderPainters.paintFirmwareDigits()` / 日期标签 → 画预览
     · `DesignRenderIcons.drawDesignExtras()` → 烘背景的冒号
   ============================================================ */

import { fontString, italicSkew, shearOffsets } from "./DesignRenderText.mjs";
import { fillTextWithEffects } from "./DesignRenderEffects.mjs";

/** 墨迹宽：canvas 的 `width` 是**推进宽**，不是画出来的边界（CorosLink textInkMetrics）。 */
export function textInkMetrics(metrics) {
  const left = Number.isFinite(metrics?.actualBoundingBoxLeft) ? metrics.actualBoundingBoxLeft : 0;
  const right = Number.isFinite(metrics?.actualBoundingBoxRight) ? metrics.actualBoundingBoxRight : (Number(metrics?.width) || 0);
  const width = left + right;
  return {
    left,
    right,
    width: Number.isFinite(width) && width > 0 ? width : (Number(metrics?.width) || 0),
    ascent: Number.isFinite(metrics?.actualBoundingBoxAscent) ? metrics.actualBoundingBoxAscent : 0,
    descent: Number.isFinite(metrics?.actualBoundingBoxDescent) ? metrics.actualBoundingBoxDescent : 0,
  };
}

/** 把 face 落到 ctx（字号/字重/斜体/字距，与 CorosLink setWatchfaceCanvasFont 同口径）。 */
export function applyFace(ctx, face, { letterSpacing = 0 } = {}) {
  ctx.font = fontString(face);
  /* Chromium 支持 canvas letterSpacing；不支持的运行环境忽略即可（上游同样守卫）。 */
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${Number(letterSpacing) || 0}px`;
}

/**
 * 0–9 整族的墨迹盒：宽取十个数里最大，高取最大上沿 + 最大下沿。
 * CorosLink `measureDigitInkBox()`。
 * FX-1671：`expandItalic` 默认 true —— 非时间数字按**斜切后的宽**出格子（否则 PNG 切笔画）；
 * 时间数字由编译按 `fonts[].pad` 反向补偿，取 false（槽宽仍是原墨迹宽，字距不被撑开）。
 */
export function digitInkBox(ctx, face, { expandItalic = true } = {}) {
  applyFace(ctx, face);
  let width = 0, ascent = 0, descent = 0;
  for (const digit of "0123456789") {
    const ink = textInkMetrics(ctx.measureText(digit));
    width = Math.max(width, ink.width);
    ascent = Math.max(ascent, ink.ascent);
    descent = Math.max(descent, ink.descent);
  }
  if (expandItalic) {
    /* 与导出帧同一口径：左右各留 max(left,right) 的对称内边距。 */
    const shear = shearOffsets(face?.italicAngle, ascent, descent);
    width += 2 * Math.max(0, shear.left, shear.right);
  }
  return { width, height: ascent + descent, ascent, descent };
}

/** 一组标签（星期/月份）的墨迹盒：宽高都取整组最大。 */
export function labelInkBox(ctx, face, labels, { expandItalic = true } = {}) {
  applyFace(ctx, face);
  let width = 0, ascent = 0, descent = 0;
  for (const label of labels) {
    const ink = textInkMetrics(ctx.measureText(label));
    width = Math.max(width, ink.width);
    ascent = Math.max(ascent, ink.ascent);
    descent = Math.max(descent, ink.descent);
  }
  if (expandItalic) {
    const shear = shearOffsets(face?.italicAngle, ascent, descent);
    width += 2 * Math.max(0, shear.left, shear.right);
  }
  return { width, height: ascent + descent, ascent, descent };
}

/**
 * 墨迹盒 → PNG 格子。**这就是 CorosLink 的格子公式**：
 *   `ceil(墨迹 / 0.96) + 2`（每边留 1px 给抗锯齿溢出）。
 */
export function cellSizeFromInk(ink) {
  const width = Math.max(1, Math.ceil((Number(ink?.width) || 0) / 0.96) + 2);
  const height = Math.max(1, Math.ceil((Number(ink?.height) || 0) / 0.96) + 2);
  return { width, height };
}

/** 一段文字在自己的墨迹盒里居中到格子的落点（CorosLink renderDigitSprite 的 fillText 坐标）。
    FX-1671：`italicAngle` 非 0 时按**斜切后的墨迹宽**居中，字才不会贴着一边。 */
export function inkCenteredOrigin(ctx, text, cell, familyInk, italicAngle = 0) {
  const ink = textInkMetrics(ctx.measureText(text));
  const ascent = Number(familyInk?.ascent) || ink.ascent;
  const descent = Number(familyInk?.descent) || ink.descent;
  const shear = shearOffsets(italicAngle, ascent, descent);
  const shearedWidth = ink.width + shear.left + shear.right;
  return {
    x: (cell.width - shearedWidth) / 2 + ink.left + shear.left,
    y: (cell.height - ascent - descent) / 2 + ascent,
    ink,
    shear,
  };
}

/**
 * 在一段文字上画效果，并按 `face.italicAngle` 做仿斜切。
 * 预览的固件字模、日期标签、背景冒号/单位都走这里 —— 只有一份斜切算法。
 */
export function fillTextSheared(ctx, text, x, y, face, options = {}) {
  const skew = italicSkew(face?.italicAngle);
  if (!skew) {
    fillTextWithEffects(ctx, text, x, y, options);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0, skew, 1, 0, 0);
  const box = options?.paintBox;
  fillTextWithEffects(ctx, text, 0, 0, box
    ? { ...options, paintBox: { ...box, x: (Number(box.x) || 0) - x, y: (Number(box.y) || 0) - y } }
    : options);
  ctx.restore();
}

/**
 * 在格子里按墨迹居中画一段文字（导出 PNG 与预览共用）。
 * @returns {{x:number,y:number,ink:object}} 实际落点，便于调用方算 paintRect
 */
export function drawInkCentered(ctx, text, cell, face, color, { letterSpacing = 0, familyInk = null, effects = null, effectScale = 1 } = {}) {
  ctx.save();
  applyFace(ctx, face, { letterSpacing });
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = color;
  const origin = inkCenteredOrigin(ctx, text, cell, familyInk, face?.italicAngle);
  fillTextSheared(ctx, text, origin.x, origin.y, face, { color, style: effects, scale: effectScale });
  ctx.restore();
  return origin;
}
