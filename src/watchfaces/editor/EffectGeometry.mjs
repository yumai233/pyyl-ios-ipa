/* ============================================================
   FX-194 精灵效果几何（纯函数，可单测）
   ------------------------------------------------------------
   为什么单独剥出来：描边/阴影/发光的"能不能塞下、要收缩多少"是最容易出事的一段
   纯数学 —— 算错就是**裁掉笔画**（掉元素），而它埋在 canvas 绘制代码里根本没法回归。
   剥成纯函数后，下面这几条不变量都能被测试钉死：

   ① **画布尺寸恒定**：`W === w0`、`H === h0`。固件按每个精灵的尺寸布局，
      加宽 = 改字距 + 整串数字错位（CorosLink 实源 watchfaceEffectPadding.ts 原话：
      "Growing a bitmap to hold a shadow therefore changes digit advance and can
       corrupt multi-glyph layout. Decorations for these layers must stay inside
       the original sprite canvas."）。
   ② **默认参数是恒等变换**：pad=0 / gap=0 / scale=1 时落点 (0,0)、尺寸与原图完全相同 ——
      保证"打开就导出"不会悄悄改图。
   ③ **效果半径永远不超过实际外扩量**：渲染方一律用 `pad` 作为半径上限，
      并用 `effectScale` 等比收缩，所以**不会画到画布外被裁掉**。
   ④ 效果太大时**收缩效果，不裁字形**（缩到下限仍不够就继续缩效果）。
   ============================================================ */

/** 各参数的合法区间（UI 与渲染共用同一份，避免两处各写一遍）。 */
export const EFFECT_LIMITS = {
  italicAngle: [-45, 45],
  scale: [0.2, 1.6],
  opacity: [0, 1],
  letterSpacing: [0, 0.35],
  strokeWidth: [0, 8],
  shadowX: [-16, 16],
  shadowY: [-16, 16],
  shadowBlur: [0, 16],
  shadowAlpha: [0, 1],
  glow: [0, 16],
  glowAlpha: [0, 1],
};

export const clampEffect = (key, value) => {
  const [lo, hi] = EFFECT_LIMITS[key] || [-Infinity, Infinity];
  const n = Number(value);
  return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : 0));
};

/** 近似圆形描边的采样方向数（半径越大越要密，否则边缘出现缺口）。 */
export function strokeSteps(radius) {
  const r = Math.max(0, Number(radius) || 0);
  return Math.max(8, Math.min(48, Math.ceil(r * 8)));
}

/**
 * 把各项效果折算成"需要从画布四边各留出多少像素"。
 * 阴影要算偏移+模糊（两个方向分别取绝对值），发光没有偏移。
 * @returns {number} 需要的最大外扩量（未取整）
 */
export function desiredEffectPad({ strokeWidth = 0, shadowX = 0, shadowY = 0, shadowBlur = 0, shadowAlpha = 0, glow = 0, glowAlpha = 0 } = {}) {
  const stroke = clampEffect("strokeWidth", strokeWidth);
  const blur = clampEffect("shadowBlur", shadowBlur);
  const dx = clampEffect("shadowX", shadowX);
  const dy = clampEffect("shadowY", shadowY);
  const shOn = clampEffect("shadowAlpha", shadowAlpha) > 0 && (blur > 0 || dx !== 0 || dy !== 0);
  const glowOn = clampEffect("glow", glow) > 0 && clampEffect("glowAlpha", glowAlpha) > 0;
  return Math.max(stroke, shOn ? Math.max(Math.abs(dx), Math.abs(dy)) + blur : 0, glowOn ? clampEffect("glow", glow) : 0);
}

/**
 * 算出一个精灵的完整绘制方案。
 * @param {{w0:number,h0:number,skx?:number,rawScale?:number,spacing?:number,desiredPad?:number,minScale?:number}} input
 *   w0/h0    原精灵像素尺寸
 *   skx      水平斜切量（tan 值；正数=顶部右倾的相反数约定由调用方决定）
 *   rawScale 用户给的缩放（1 = 原始）
 *   spacing  字距（按高度比例，0~0.35）
 *   desiredPad 期望的效果外扩量（来自 desiredEffectPad）
 *   minScale 字形缩放下限（低于它宁可继续收缩效果）
 * @returns {{W:number,H:number,gap:number,pad:number,effectScale:number,effectClamped:boolean,
 *            scale:number,gx:number,gy:number,gw:number,gh:number,availW:number,availH:number}}
 */
export function computeSpritePlan({ w0, h0, skx = 0, rawScale = 1, spacing = 0, desiredPad = 0, minScale = 0.35 } = {}) {
  /* ① 画布尺寸恒定 —— 不做任何取整放大 */
  const W = Math.max(1, Math.round(Number(w0) || 1));
  const H = Math.max(1, Math.round(Number(h0) || 1));
  const k = Number.isFinite(Number(skx)) ? Number(skx) : 0;
  const raw = Math.max(0.05, Number.isFinite(Number(rawScale)) ? Number(rawScale) : 1);
  const floorScale = Math.max(0.1, Math.min(1, Number(minScale) || 0.35));

  /* ② 字距：只能在画布内留空隙，所以上限是"画布宽度减 1" */
  const wantGap = Math.round(clampEffect("letterSpacing", spacing) * H);
  const gap = Math.max(0, Math.min(wantGap, W - 1));

  const wantPad = Math.max(0, Math.ceil(Number(desiredPad) || 0));
  const maxPad = Math.max(0, Math.floor(Math.min(W - gap, H) / 4));
  const pad = Math.min(wantPad, maxPad);

  /* 斜切会把字形横向拉宽（h·tan），一并算进"塞不塞得下"。 */
  const fit = (p) => Math.min(
    raw,
    (W - 2 * p - gap) / W,
    (H - 2 * p) / H,
    (W - 2 * p) / Math.max(1, W + H * Math.abs(k)),
  );

  let scale = fit(pad);
  if (scale < floorScale) {
    /* ③ 效果太大 → 收缩效果到刚好让字形保持在下限；绝不裁字形。 */
    const target = Math.min(floorScale, raw);
    const limit = Math.max(0, Math.floor(Math.min(W - gap - target * W, H - target * H) / 2));
    if (limit < pad) scale = fit(limit);
    else scale = fit(pad);
  }
  scale = Math.max(0.1, Math.min(1.6, scale));

  /* 实际可用的外扩量：受 pad 与字形缩放共同约束 */
  const availW = W - 2 * pad - gap;
  const availH = H - 2 * pad;
  const gw = W * scale;
  const gh = H * scale;
  /* ④ 渲染方一律用 pad 作半径上限 + effectScale 等比收缩 ⇒ 效果不会出画布被裁 */
  const effectScale = wantPad > 0 ? Math.max(0, Math.min(1, pad / wantPad)) : 1;
  return {
    W, H, gap, pad, effectScale, effectClamped: effectScale < 1 - 1e-9,
    scale, availW, availH, gw, gh,
    gx: pad + (availW - gw) / 2,
    gy: pad + (availH - gh) / 2,
  };
}
