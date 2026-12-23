/**
 * 引力表盘编辑器 · 画布可见几何与缩放变换合同（FX-2752）
 *
 * 纯函数、无 React / 无 Reanimated，EditorCanvas 的 worklet 与回归测试共用同一套公式：
 *  - 选框永远围绕真实可见边界（alphaBounds / paintRects），四边只留 SELECTION_PADDING_DP；
 *  - 四角缩放以对角可见边界为固定锚点，文字/图标等比例、图片形状按轴；
 *  - 元素内容与选框使用同一个中心/缩放矩阵，禁止两套几何。
 */

export const SELECTION_PADDING_DP = 2.5;

export function clampNumber(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** 固定布局盒（图片/形状）按轴缩放比例：拖右下 sx=sy=1，往右/下放大。 */
export function resizeFactorsForBox({
  startW,
  startH,
  tx,
  ty,
  sx,
  sy,
  minW = 0.05,
  maxW = 1,
  minH = 0.05,
  maxH = 1,
}) {
  const w = Math.max(1e-6, Number(startW) || 0);
  const h = Math.max(1e-6, Number(startH) || 0);
  const rawKx = (w + (Number(tx) || 0) * sx) / w;
  const rawKy = (h + (Number(ty) || 0) * sy) / h;
  return {
    kx: clampNumber(rawKx, minW / w, maxW / w),
    ky: clampNumber(rawKy, minH / h, maxH / h),
  };
}

/**
 * 文字/数字/图标等比例缩放：把手指位移投影到「固定锚点 → 被拖角」的对角向量上。
 * 不能按横/纵位移谁大就临时切公式（会突变）；投影保证任意方向连续。
 */
export function resizeFactorForUniform({
  visW,
  visH,
  tx,
  ty,
  sx,
  sy,
  minScale = 0.05,
  maxScale = 10,
}) {
  const w = Math.max(1e-6, Number(visW) || 0);
  const h = Math.max(1e-6, Number(visH) || 0);
  const vx = sx * w;
  const vy = sy * h;
  const denom = vx * vx + vy * vy;
  const raw = 1 + ((Number(tx) || 0) * vx + (Number(ty) || 0) * vy) / Math.max(1e-6, denom);
  return clampNumber(raw, minScale, maxScale);
}

/** 缩放时为了让「对角锚点」保持不动，设计中心需要平移的屏幕像素（与内容矩阵同一公式）。 */
export function resizeCenterShift({
  startCenterX,
  startCenterY,
  anchorX,
  anchorY,
  kx,
  ky,
}) {
  return {
    dx: (1 - Number(kx)) * (Number(anchorX) - Number(startCenterX)),
    dy: (1 - Number(ky)) * (Number(anchorY) - Number(startCenterY)),
  };
}

/** 锚点：被拖角 (sx,sy) 的对角可见角。 */
export function resizeAnchorOfBounds({x, y, w, h, sx, sy}) {
  return {
    anchorX: sx > 0 ? x : x + w,
    anchorY: sy > 0 ? y : y + h,
  };
}

/**
 * 与 EditorCanvas worklet 完全一致的选择框几何。
 * snapshot: 设计中心 origin + 可见边界 vis（均为屏幕 dp，画布左上为 0）；
 * live: 当前设计中心 x/y + 相对 origin 的位移 liveShift + kx/ky + relScale/relRot；
 * pad: 固定屏幕 dp 留白（内容 2.5dp，固定盒 0）。
 */
export function selectionFrameGeometry({
  originX,
  originY,
  visX,
  visY,
  visW,
  visH,
  x,
  y,
  liveShiftX = 0,
  liveShiftY = 0,
  kx = 1,
  ky = 1,
  relScale = 1,
  relRotDeg = 0,
  pad = SELECTION_PADDING_DP,
}) {
  const scaleX = kx * relScale;
  const scaleY = ky * relScale;
  const vcx = visX + visW / 2;
  const vcy = visY + visH / 2;
  const dx = (vcx - originX) * scaleX;
  const dy = (vcy - originY) * scaleY;
  const rad = (relRotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = x + liveShiftX + dx * cos - dy * sin;
  const cy = y + liveShiftY + dx * sin + dy * cos;
  const w = Math.max(1, visW * Math.abs(scaleX) + pad * 2);
  const h = Math.max(1, visH * Math.abs(scaleY) + pad * 2);
  const corner = (lx, ly) => ({
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
  });
  return {
    cx,
    cy,
    w,
    h,
    deg: relRotDeg,
    top: corner(0, -h / 2),
    bottom: corner(0, h / 2),
    left: corner(-w / 2, 0),
    right: corner(w / 2, 0),
    corners: {
      tl: corner(-w / 2, -h / 2),
      tr: corner(w / 2, -h / 2),
      bl: corner(-w / 2, h / 2),
      br: corner(w / 2, h / 2),
    },
  };
}

/** 把引擎完整帧/切片的像素边界转成归一化 [0,1] 画布坐标（拒绝越界/零尺寸）。 */
export function normalizePixelBounds(bounds, screen) {
  if (!bounds || !(Number(screen) > 0)) return null;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const w = Number(bounds.w);
  const h = Number(bounds.h);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return {x: x / screen, y: y / screen, w: w / screen, h: h / screen};
}