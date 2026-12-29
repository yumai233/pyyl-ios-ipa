/**
 * 引力表盘编辑器 · 画布可见几何与缩放变换合同（FX-2752）
 *
 * 纯函数、无 React / 无 Reanimated，EditorCanvas 的 worklet 与回归测试共用同一套公式：
 *  - 选框永远围绕真实可见边界（alphaBounds / paintRects），四边只留 SELECTION_PADDING_DP；
 *  - 四角缩放以对角可见边界为固定锚点，文字/图标等比例、图片形状按轴；
 *  - 元素内容与选框使用同一个中心/缩放矩阵，禁止两套几何。
 */

import {boxSizeOfLayer} from './SimpleHit.mjs';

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

/* ======================================================================
 * FX-2761（第 3 轮）唯一坐标/几何真源
 * 坐标空间约定（全仓库只允许这一套转换）：
 *  - 引擎/固件母版：800×800，`paintRects.paint` 为该空间；
 *  - 归一化设计空间：0~1，`layer.x/y/w/h`、paintBounds、layerBounds 均为此空间；
 *  - 画布 dp：`0..size`，UI 摆放/选框/把手/命中框全部为 dp；
 *  - 图片物理像素：整数，仅用于 `alphaBounds`/屏幕位图 -> 必须除以 renderScreen 再归一化。
 * 每次几何解析都携带 designVersion / layerId / canvasSize / mode / frameKey 身份。
 * ====================================================================== */

export const HIT_BASE_PAD_DP = 2;
/* FX-2819：控件槽小数字（如 8.42）真实墨迹只有 ~16dp 高，手指稍偏就落到画布空白被当成
   「取消选中」（用户视频里连点几次都变回"先点画布上一条元素"），根本拖不动。
   命中容错提到 44dp（Android 可点最小触控尺寸），仍通过邻层真实墨迹避让避免抢选。 */
export const HIT_MIN_TOUCH_DP = 44;
export const HIT_MAX_PAD_DP = 20;

export function isValidBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return false;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const w = Number(bounds.w);
  const h = Number(bounds.h);
  return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0;
}

/** 图层可匹配的所有引擎组件 id 别名（UI id / 源组件原始 id / 清洗截断 id）。 */
export function geometryAliasesOfLayer(layerOrId) {
  const out = [];
  const push = (raw) => {
    const value = String(raw ?? '').trim();
    if (!value) return;
    if (!out.includes(value)) out.push(value);
    const safe = value.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
    if (safe && !out.includes(safe)) out.push(safe);
    const short = safe.slice(0, 60);
    if (short && !out.includes(short)) out.push(short);
  };
  if (typeof layerOrId === 'string' || typeof layerOrId === 'number') {
    push(layerOrId);
    return out;
  }
  if (layerOrId && typeof layerOrId === 'object') {
    push(layerOrId.id);
    const ref = layerOrId.sourceRef;
    if (ref && typeof ref === 'object') {
      push(ref.id);
      push(ref.sourceLayerId);
    }
  }
  return out;
}

export function geometryTokenOf({layerId, designVersion, canvasSize, mode, frameKey}) {
  return [
    'geo3',
    String(layerId ?? ''),
    `dv=${String(designVersion ?? '')}`,
    `size=${Number(canvasSize) || 0}`,
    `mode=${mode === 'aod' ? 'aod' : 'light'}`,
    `frame=${String(frameKey ?? '')}`,
  ].join('|');
}

/** 从统一 bounds 表取某层的真实显示边界（固定布局盒回退设计盒，其余缺边界返回 null）。 */
export function displayBoundsOfLayer(layer, boundsMap) {
  if (!layer || typeof layer !== 'object') return null;
  if (layer.visible === false) return null;
  const id = String(layer.id ?? '');
  const kind = String(layer.kind || '');
  const fixedBox = kind === 'image' || kind === 'bgImage' || kind === 'shape';
  const given = boundsMap && id ? boundsMap[id] : null;
  if (isValidBounds(given)) return given;
  if (!fixedBox) return null;
  const box = boxSizeOfLayer(layer);
  const cx = Number.isFinite(Number(layer.x)) ? Math.min(1, Math.max(0, Number(layer.x))) : 0.5;
  const cy = Number.isFinite(Number(layer.y)) ? Math.min(1, Math.max(0, Number(layer.y))) : 0.5;
  return {x: cx - box.w / 2, y: cy - box.h / 2, w: box.w, h: box.h};
}

/** 归一化真实边界 -> 画布 dp 的绝对命中框（不随选中状态改变；先保证真实内容优先）。 */
export function hitRectFromBounds(bounds, canvasSize, opts = {}) {
  if (!isValidBounds(bounds)) return null;
  const size = Number(canvasSize);
  if (!(size > 0)) return null;
  const basePad = Number.isFinite(Number(opts.basePad)) ? Math.max(0, Number(opts.basePad)) : HIT_BASE_PAD_DP;
  const minTouch = Number.isFinite(Number(opts.minTouch)) ? Math.max(1, Number(opts.minTouch)) : HIT_MIN_TOUCH_DP;
  const maxPad = Number.isFinite(Number(opts.maxPad)) ? Math.max(basePad, Number(opts.maxPad)) : HIT_MAX_PAD_DP;
  const inkL = Number(bounds.x) * size;
  const inkT = Number(bounds.y) * size;
  const inkW = Math.max(0.01, Number(bounds.w) * size);
  const inkH = Math.max(0.01, Number(bounds.h) * size);
  const inkR = inkL + inkW;
  const inkB = inkT + inkH;
  const padFor = (inkLen) => Math.min(maxPad, Math.max(basePad, (minTouch - inkLen) / 2));
  let padL = padFor(inkW);
  let padR = padL;
  let padT = padFor(inkH);
  let padB = padT;
  const siblings = Array.isArray(opts.siblings) ? opts.siblings : [];
  for (const other of siblings) {
    if (!other || !isValidBounds(other.bounds) || other.id === opts.id) continue;
    const oL = Number(other.bounds.x) * size;
    const oT = Number(other.bounds.y) * size;
    const oR = oL + Math.max(0.01, Number(other.bounds.w) * size);
    const oB = oT + Math.max(0.01, Number(other.bounds.h) * size);
    const overlapY = Math.min(inkB, oB) - Math.max(inkT, oT) > 0.5;
    const overlapX = Math.min(inkR, oR) - Math.max(inkL, oL) > 0.5;
    if (overlapY) {
      if (oL >= inkR - 0.5) padR = Math.min(padR, Math.max(0, oL - inkR - 0.25));
      else if (oR <= inkL + 0.5) padL = Math.min(padL, Math.max(0, inkL - oR - 0.25));
    }
    if (overlapX) {
      if (oT >= inkB - 0.5) padB = Math.min(padB, Math.max(0, oT - inkB - 0.25));
      else if (oB <= inkT + 0.5) padT = Math.min(padT, Math.max(0, inkT - oB - 0.25));
    }
  }
  let left = Math.max(0, inkL - padL);
  let top = Math.max(0, inkT - padT);
  let right = Math.min(size, inkR + padR);
  let bottom = Math.min(size, inkB + padB);
  /* 极靠近画布边缘也不能把内容自身裁掉。 */
  left = Math.min(left, inkL);
  top = Math.min(top, inkT);
  right = Math.max(right, Math.min(size, inkR));
  bottom = Math.max(bottom, Math.min(size, inkB));
  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

/** 所有图层的统一命中框（同一份真实边界 + 邻层内容避让；选中/取消选中不变）。 */
export function buildLayerHitRects(layers, boundsMap, canvasSize) {
  const entries = [];
  for (const layer of Array.isArray(layers) ? layers : []) {
    if (!layer || layer.visible === false) continue;
    /* FX-2761：透明背景/被隐藏/完全透明层不挂命中框，绝不抢可见元素或空白取消的触摸。 */
    if (layer.kind === 'bgImage' || layer.imageLayer === 'background') continue;
    if (Number.isFinite(Number(layer.opacity)) && Number(layer.opacity) <= 0) continue;
    const id = String(layer.id ?? '');
    if (!id) continue;
    const bounds = displayBoundsOfLayer(layer, boundsMap);
    if (!isValidBounds(bounds)) continue;
    entries.push({id, layer, bounds});
  }
  const out = {};
  for (const entry of entries) {
    out[entry.id] = hitRectFromBounds(entry.bounds, canvasSize, {id: entry.id, siblings: entries});
  }
  return out;
}

/** 画布级统一命中解析（优先级：真实内容 > 容错区域；同层按 zIndex/小面积；空白才 null）。 */
export function resolveCanvasHitTarget(entries, point, canvasSize, opts = {}) {
  const size = Number(canvasSize);
  const px = Number(point?.x);
  const py = Number(point?.y);
  if (!(size > 0) || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  const all = (Array.isArray(entries) ? entries : []).filter((e) => e && e.visible !== false && isValidBounds(e.bounds));
  const exact = [];
  const tolerant = [];
  for (const e of all) {
    const b = e.bounds;
    const ink = {l: b.x * size, t: b.y * size, r: (b.x + b.w) * size, br: (b.y + b.h) * size};
    const area = Math.max(0.01, (ink.r - ink.l) * (ink.br - ink.t));
    const z = Number.isFinite(Number(e.zIndex)) ? Number(e.zIndex) : 0;
    if (px >= ink.l && px <= ink.r && py >= ink.t && py <= ink.br) {
      exact.push({e, area, z});
      continue;
    }
    const hit = hitRectFromBounds(b, size, opts);
    if (!hit) continue;
    if (px >= hit.left && px <= hit.left + hit.width && py >= hit.top && py <= hit.top + hit.height) {
      const dx = px < ink.l ? ink.l - px : px > ink.r ? px - ink.r : 0;
      const dy = py < ink.t ? ink.t - py : py > ink.br ? py - ink.br : 0;
      tolerant.push({e, area, z, dist: Math.hypot(dx, dy)});
    }
  }
  const rank = (a, b) => (b.z - a.z) || (a.area - b.area);
  if (exact.length) {
    exact.sort(rank);
    return exact[0].e.id;
  }
  if (tolerant.length) {
    tolerant.sort((a, b) => (a.dist - b.dist) || rank(a, b));
    return tolerant[0].e.id;
  }
  return null;
}