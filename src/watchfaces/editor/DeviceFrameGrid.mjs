/* ============================================================
   设备像素网格（预览 ⇄ 编译唯一口径）
   ------------------------------------------------------------
   固件只能把字模帧贴在**整数设备像素**上；它拿到的 date / 读数 rect 也是
   在目标屏像素坐标里四舍五入 + 夹边后的整数矩形。
   浏览器/App 预览却按高分辨率画布连续居中 ⇒ 两个本来「底部平齐」的层
   （例如日期月、日，字号/盒子高度不同）各自独立取整后会差 1 个设备像素，
   用户看到「预览平齐、装到表上日掉下去一格」。
   这里把编译端（fitStudioFontRectBox + rectValue）的取整规则抽成纯函数：
   · 预览用同一套 rect 落点（换算回画布坐标）——所见即表上所得；
   · 编译端语义保持不变，回归测试直接对拍两边。
   ============================================================ */

/** 把画布/母版里的盒子换算成目标屏 px（box 可为 800 母版坐标）。 */
export function boxToDevicePx(box, masterWidth = 800, screen = 800) {
  const mw = Number(masterWidth) > 0 ? Number(masterWidth) : 800;
  const s = Number(screen) > 0 ? Number(screen) : mw;
  const k = s / mw;
  const x = Number(box?.x) || 0;
  const y = Number(box?.y) || 0;
  const w = Math.max(0, Number(box?.w) || 0);
  const h = Math.max(0, Number(box?.h) || 0);
  return { x: x * k, y: y * k, w: w * k, h: h * k };
}

/**
 * 与编译端 fitStudioFontRectBox + rectValue 完全一致的整数 rect（目标屏 px）。
 * boxPx 是目标屏 px 坐标（可带小数）；frameW/frameH 是目标屏下的字模帧尺寸。
 */
export function deviceFrameRectPx(boxPx, frameW, frameH, screen, align = "center", alignV = "center", digits = 1) {
  const s = Number(screen) > 0 ? Number(screen) : 800;
  const fw = Number(frameW) || 0;
  const fh = Number(frameH) || 0;
  if (!(fw > 0) || !(fh > 0)) return null;
  const n = Math.max(1, Math.round(Number(digits) || 1));
  const w = fw * n;
  const h = fh;
  const x = Number(boxPx?.x) || 0;
  const y = Number(boxPx?.y) || 0;
  const bw = Math.max(0, Number(boxPx?.w) || 0);
  const bh = Math.max(0, Number(boxPx?.h) || 0);
  const a = align === "left" ? "left" : align === "right" ? "right" : "hcenter";
  const v = alignV === "top" ? "top" : alignV === "bottom" ? "bottom" : "vcenter";
  const nx = a === "left" ? x : a === "right" ? x + bw - w : x + (bw - w) / 2;
  const ny = v === "top" ? y : v === "bottom" ? y + bh - h : y + (bh - h) / 2;
  const clamp = (value) => Math.max(0, Math.min(s, Math.round(value)));
  const x0 = clamp(nx);
  const y0 = clamp(ny);
  const x1 = clamp(nx + w);
  const y1 = clamp(ny + h);
  return { x0, y0, x1, y1 };
}

/**
 * FX-2784：直接用编译端 ParityScene 产出的**设备 px 盒**算日期整数 rect。
 * 与 DesignCorosCompile 的 boxBackToAuthoring(roundBack) → fitStudioFontRectBox → rectValue
 * 逐步同式（含 6 位小数回算，避免 .5 边界的浮点差），预览用目标场景盒就能逐像素一致。
 */
export function boxDeviceToAuthoring800(boxDevice, screen) {
  const s = Number(screen) > 0 ? Number(screen) : 800;
  const roundBack = (value) => Math.round(value * 1e6) / 1e6;
  const k = 800 / s;
  return {
    x: roundBack((Number(boxDevice?.x) || 0) * k),
    y: roundBack((Number(boxDevice?.y) || 0) * k),
    w: roundBack(Math.max(0, Number(boxDevice?.w) || 0) * k),
    h: roundBack(Math.max(0, Number(boxDevice?.h) || 0) * k),
  };
}

/** 与编译 fitStudioFontRectBox(box800,...) → rectValue 同式：box800 是编译里已经 roundBack 过的 800 盒。 */
export function deviceFrameRectPxFromAuthoringBox(box, frameW, frameH, screen, align = "center", alignV = "center", digits = 1) {
  const s = Number(screen) > 0 ? Number(screen) : 800;
  const fw = Number(frameW) || 0;
  const fh = Number(frameH) || 0;
  if (!(fw > 0) || !(fh > 0)) return null;
  const px = s / 800;
  if (!(px > 0)) return null;
  const n = Math.max(1, Math.round(Number(digits) || 1));
  const w = (fw / px) * n;
  const h = fh / px;
  const a = align === "left" ? "left" : align === "right" ? "right" : "hcenter";
  const v = alignV === "top" ? "top" : alignV === "bottom" ? "bottom" : "vcenter";
  const nx = a === "left" ? box.x : a === "right" ? box.x + box.w - w : box.x + (box.w - w) / 2;
  const ny = v === "top" ? box.y : v === "bottom" ? box.y + box.h - h : box.y + (box.h - h) / 2;
  const clamp = (value) => Math.max(0, Math.min(s, Math.round(value)));
  return {
    x0: clamp(nx * px),
    y0: clamp(ny * px),
    x1: clamp((nx + w) * px),
    y1: clamp((ny + h) * px),
  };
}

/** 直接用编译端 ParityScene 产出的设备 px 盒 → 800 盒 → 同式 rect。 */
export function deviceFrameRectPxFromSceneBox(boxDevice, frameW, frameH, screen, align = "center", alignV = "center", digits = 1) {
  const box = boxDeviceToAuthoring800(boxDevice, screen);
  return deviceFrameRectPxFromAuthoringBox(box, frameW, frameH, screen, align, alignV, digits);
}