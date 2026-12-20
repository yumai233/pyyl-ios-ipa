/* ============================================================
   DesignBackground —— FX-1209：背景的纯色 / 渐变 / 辉光（唯一算法）
   ------------------------------------------------------------
   为什么单独一份：
     · 预览（浏览器 canvas）与发布（Node 里生成 background.png）必须像素一致；
     · 所以渐变**不用 canvas 的 createLinearGradient 去算**，而是同一份纯 JS
       `backgroundPixels()` 生成 RGBA：预览 putImageData，发布 encodePngRgba。
     · canvas 渐变只作为老浏览器 / 没有 ImageData 时的兜底。

   数据（background.gradient）：
     { enabled, type:"linear"|"radial"|"mirror", from, to, angle, glow }
     · 纯色 = enabled:false（或没有 gradient）；
     · 渐变 = enabled:true, glow:false；
     · 辉光 = enabled:true, glow:true（radial；中心色 → 边缘色，中心有一小段平台）。
   ============================================================ */
import { withBackgroundDefaults, withGradientDefaults } from "./DesignDefaults.mjs";

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
export const GRADIENT_KINDS = ["linear", "radial", "mirror"];

function clamp01(value) {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function rgbOf(hex) {
  if (!HEX_RE.test(String(hex || ""))) return null;
  const value = String(hex).slice(1);
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

/** 读一份带默认值的 gradient（没有就返回 null，老设计保持纯色）。 */
export function gradientOf(background) {
  const src = background && typeof background === "object" ? background : {};
  if (!src.gradient || typeof src.gradient !== "object") return null;
  return withGradientDefaults(src.gradient);
}

export function isGradientActive(background) {
  const gradient = gradientOf(background);
  return Boolean(gradient && gradient.enabled === true && HEX_RE.test(gradient.from) && HEX_RE.test(gradient.to));
}

/** 渐变几何：线性按角度铺满画布；径向以画布中心为圆心，半径覆盖四角。 */
export function gradientGeometry(gradient, width, height) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  if (String(gradient.type) === "radial") {
    return { type: "radial", cx: w / 2, cy: h / 2, r: Math.hypot(w, h) / 2 };
  }
  const angle = (Number(gradient.angle) || 0) * Math.PI / 180;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  return {
    type: "linear",
    x0: w / 2 - dx * half, y0: h / 2 - dy * half,
    x1: w / 2 + dx * half, y1: h / 2 + dy * half,
  };
}

/** 颜色停靠点：辉光在中心 55% 保持中心色，再过渡到边缘色。 */
export function gradientStops(gradient) {
  if (String(gradient.type) === "mirror") {
    /* 轴对称：中心是结束色，向两侧回到起始色（左右/上下都对称）。 */
    return [[0, gradient.from], [0.5, gradient.to], [1, gradient.from]];
  }
  return gradient.glow === true
    ? [[0, gradient.from], [0.55, gradient.from], [1, gradient.to]]
    : [[0, gradient.from], [1, gradient.to]];
}

function sampleStops(stops, t) {
  const value = clamp01(t);
  for (let index = 1; index < stops.length; index += 1) {
    const [t1, c1] = stops[index];
    const [t0, c0] = stops[index - 1];
    if (value <= t1) {
      const span = t1 - t0;
      const k = span > 0 ? (value - t0) / span : 0;
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * k),
        Math.round(c0[1] + (c1[1] - c0[1]) * k),
        Math.round(c0[2] + (c1[2] - c0[2]) * k),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

/**
 * 生成背景 RGBA（预览与发布共用）。
 * @returns {Uint8ClampedArray} 长度 width*height*4，alpha 固定 255（背景是不透明底）
 */
export function backgroundPixels(background, width, height) {
  const w = Math.max(1, Math.floor(Number(width) || 1));
  const h = Math.max(1, Math.floor(Number(height) || 1));
  const bg = withBackgroundDefaults(background);
  const base = rgbOf(bg.color) || [0, 0, 0];
  const out = new Uint8ClampedArray(w * h * 4);
  const gradient = gradientOf(bg);
  const active = Boolean(gradient && gradient.enabled === true && HEX_RE.test(gradient.from) && HEX_RE.test(gradient.to));
  if (!active) {
    for (let i = 0; i < w * h; i += 1) {
      out[i * 4] = base[0]; out[i * 4 + 1] = base[1]; out[i * 4 + 2] = base[2]; out[i * 4 + 3] = 255;
    }
    return out;
  }
  const stops = gradientStops(gradient).map(([t, color]) => [t, rgbOf(color)]);
  const geo = gradientGeometry(gradient, w, h);
  const dx = geo.type === "linear" ? geo.x1 - geo.x0 : 0;
  const dy = geo.type === "linear" ? geo.y1 - geo.y0 : 0;
  const len2 = dx * dx + dy * dy;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let t;
      if (geo.type === "radial") {
        t = Math.hypot(x + 0.5 - geo.cx, y + 0.5 - geo.cy) / geo.r;
      } else {
        t = len2 > 0 ? ((x + 0.5 - geo.x0) * dx + (y + 0.5 - geo.y0) * dy) / len2 : 0;
      }
      const [r, g, b] = sampleStops(stops, t);
      const i = (y * w + x) * 4;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
    }
  }
  return out;
}

/** canvas 兜底（没有 ImageData 时用）；参数与 backgroundPixels 同一套几何/停靠点。 */
export function canvasGradient(ctx, gradient, width, height) {
  const geo = gradientGeometry(gradient, width, height);
  const grad = geo.type === "radial"
    ? ctx.createRadialGradient(geo.cx, geo.cy, 0, geo.cx, geo.cy, geo.r)
    : ctx.createLinearGradient(geo.x0, geo.y0, geo.x1, geo.y1);
  for (const [t, color] of gradientStops(gradient)) grad.addColorStop(t, color);
  return grad;
}

/* ============================================================
   FX-1680 / FX-1690（站长 2026-11-27）：「用户上传任何背景图片，都会把它裁成圆形。
   确保这个表盘背景图永远都是圆形，永远不要用方形，也不要给用户这个选择。」
   ------------------------------------------------------------
   唯一一份圆——预览（canvas）与发布（background.png / AODbg.png）都读这里：
     · `circleMaskGeometry()` 圆心/半径（(w-1)/2 + min/2，故意按像素中心算）；
     · `circleMaskAlpha()` 逐像素乘 alpha（边缘 1px 羽化），发布侧 `circleMaskPng` 直接用它；
     · `clipCirclePath()` 预览侧用**同一套几何**画裁剪路径（canvas 不做逐像素，省性能）。
   ⇒ **没有形状开关**：挂了背景图就一定是圆。`background.cropShape` 是 FX-1680 短暂存在的
      旧键，现在**一律忽略**（只为不把已存草稿判成未知键；校验器仍收它）。
   ============================================================ */
export const BACKGROUND_CROP_SHAPES = ["circle", "square"];

/** 背景形状：有照片就一定是 `circle`；纯色/渐变没有"裁"这回事（返回 `square` 表示不裁）。 */
export function backgroundCropShape(background) {
  const src = background && typeof background === "object" ? background : {};
  return String(src.imageId || "").trim() ? "circle" : "square";
}

export function circleMaskGeometry(width, height) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  /* FX-2638：C-LINK Studio maskCanvasToCircle 圆心就是 w/2、半径 min(w,h)/2
     （display/watchfaceExportPipeline.ts:82-97 `arc(canvas.width/2, canvas.height/2, min/2)`）。
     旧口径 (w-1)/2 会让整个圆向左上偏 0.5px，和参考归档逐像素对不上。 */
  return { cx: w / 2, cy: h / 2, radius: Math.min(w, h) / 2 };
}

function circleIntegral(u, r) {
  if (u <= -r) return -Math.PI * r * r / 4;
  if (u >= r) return Math.PI * r * r / 4;
  const s = Math.sqrt(Math.max(0, r * r - u * u));
  return 0.5 * (u * s + r * r * Math.asin(u / r));
}

/** 圆与像素正方形的精确相交面积（像素中心为 (x+0.5,y+0.5)）。 */
function circlePixelArea(x, y, cx, cy, r) {
  const ax = Math.max(x - cx, -r);
  const bx = Math.min(x + 1 - cx, r);
  if (ax >= bx) return 0;
  const strip = 2 * (circleIntegral(bx, r) - circleIntegral(ax, r));
  const above = (Y) => {
    if (Y >= r) return 0;
    if (Y <= -r) return strip;
    const hw = Math.sqrt(Math.max(0, r * r - Y * Y));
    const l = Math.max(ax, -hw);
    const h = Math.min(bx, hw);
    const len = h - l;
    if (Y >= 0) {
      if (len <= 0) return 0;
      return (circleIntegral(h, r) - circleIntegral(l, r)) - Y * len;
    }
    if (len <= 0) return strip;
    /* Y<0：先算圆带 v>=Y 的整条（两侧），再扣掉 |u|<hw 里低于 Y 的那一小条。 */
    const below = Math.max(0, Y * len + (circleIntegral(h, r) - circleIntegral(l, r)));
    return strip - below;
  };
  const top = y - cy;
  const bottom = y + 1 - cy;
  return Math.max(0, above(top) - above(bottom));
}

/** 圆外 alpha 归零；边缘按**精确面积覆盖**取 8-bit alpha，并做浏览器 canvas 的
    premultiply → unpremultiply 往返量化（与 Chromium canvas destination-in 同口径）。
    `rgba` 就地修改并返回。 */
export function circleMaskAlpha(rgba, width, height) {
  const pixels = rgba;
  if (!pixels || !pixels.length) return pixels;
  const w = Math.max(1, Math.floor(Number(width) || 1));
  const h = Math.max(1, Math.floor(Number(height) || 1));
  const { cx, cy, radius } = circleMaskGeometry(w, h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4 + 3;
      if (i >= pixels.length) continue;
      const area = circlePixelArea(x, y, cx, cy, radius);
      if (area >= 1) continue;
      const cov = Math.max(0, Math.min(1, area));
      const oldA = pixels[i];
      const next = Math.round(oldA * cov);
      pixels[i] = next;
      if (next <= 0) {
        pixels[i - 3] = 0;
        pixels[i - 2] = 0;
        pixels[i - 1] = 0;
        continue;
      }
      if (next >= 255) continue;
      /* Chromium 8-bit canvas 存的是 premultiplied；toDataURL 时再 unpremultiply。 */
      for (let c = 1; c <= 3; c += 1) {
        const prem = Math.round(pixels[i - c] * next / 255);
        pixels[i - c] = Math.min(255, Math.round(prem * 255 / next));
      }
    }
  }
  return pixels;
}

/** 预览用：把 canvas 裁剪路径画成同一个圆（`ctx.clip()` / `destination-in` 都吃）。 */
export function clipCirclePath(ctx, width, height) {
  const geo = circleMaskGeometry(width, height);
  ctx.beginPath();
  ctx.arc(geo.cx, geo.cy, Math.max(0, geo.radius), 0, Math.PI * 2);
  ctx.closePath();
  return geo;
}

/* ============================================================
   FX-1824（站长 2026-12-03）：「加图后可拖动、双指/滑杆缩放」
   ------------------------------------------------------------
   背景照片的**几何只有这一处**：1× 语义 = 铺满画面（cover），再乘 zoom，
   中心对齐中心，最后按 offsetX/offsetY 平移（右/下为正）。
     · 预览（canvas）用它算绘制矩形；
     · 发布（`background.png` / `AODbg.png`，见 DesignCorosCompile 的 coverPng）用它算裁切原点；
     · 编辑器拖动/捏合写的就是 `background.zoom / offsetX / offsetY` 这三个字段。
   所以"画布上拖成什么样、发布出来就是什么样"不是靠自觉，而是同一条公式。
   判据：`test/fx1824-bg-wizard-adjust.test.mjs` 用一张逐列色标图逐像素对账。
   ============================================================ */

/** 预览侧：照片在 frame（画布 px）里的绘制矩形。 */
export function backgroundCoverRect({ iw, ih, frame, zoom = 1, offsetX = 0, offsetY = 0 } = {}) {
  const f = frame && typeof frame === "object" ? frame : { x: 0, y: 0, w: 1, h: 1 };
  const w0 = Math.max(1, Number(iw) || 1);
  const h0 = Math.max(1, Number(ih) || 1);
  const fw = Math.max(1, Number(f.w) || 1);
  const fh = Math.max(1, Number(f.h) || 1);
  const z = Number(zoom) > 0 ? Number(zoom) : 1;
  const s = Math.max(fw / w0, fh / h0) * z;
  const w = w0 * s;
  const h = h0 * s;
  return {
    x: (Number(f.x) || 0) + (fw - w) / 2 + (Number(offsetX) || 0),
    y: (Number(f.y) || 0) + (fh - h) / 2 + (Number(offsetY) || 0),
    w,
    h,
    scale: s,
  };
}

/** 发布侧：目标屏 `size×size` 的裁切原点（整数像素；只用于 zoom ≥ 1 的铺满裁切，
 *  FX-2628 起 zoom < 1 由 `DesignCorosCompile.compositeZoomedOutPng` 按 `backgroundCoverRect` 合成）。
 *  ⚠ 与 `backgroundCoverRect` 必须描述同一件事：
 *    `ox ≈ -rect.x`、`oy ≈ -rect.y`（差 ≤1px，来自 `Math.round` 的取整）。
 *  ⚠ FX-1824（实测）：这里以前是 `+ offset`，而预览是"照片跟着手指走"（正 offset ⇒ 照片右移）
 *    ⇒ 同一张照片在表上是**反方向**偏的（预览往右、装到表上往左）。现在统一按预览：
 *    正 offset 把可见窗口往左挪（`span/2 - offset`），照片才会真的右移。 */
export function backgroundCropOrigin({ iw, ih, size, zoom = 1, offsetX = 0, offsetY = 0 } = {}) {
  const px = Math.max(1, Math.round(Number(size) || 1));
  const w0 = Math.max(1, Number(iw) || 1);
  const h0 = Math.max(1, Number(ih) || 1);
  const z = Math.max(1, Number(zoom) || 1);
  const scale = Math.max(px / w0, px / h0) * z;
  const sw = Math.max(px, Math.round(w0 * scale));
  const sh = Math.max(px, Math.round(h0 * scale));
  const k = px / 800;
  const spanX = Math.max(0, sw - px);
  const spanY = Math.max(0, sh - px);
  const ox = Math.max(0, Math.min(spanX, Math.round(spanX / 2 - (Number(offsetX) || 0) * k)));
  const oy = Math.max(0, Math.min(spanY, Math.round(spanY / 2 - (Number(offsetY) || 0) * k)));
  return { ox, oy, sw, sh, scale };
}


