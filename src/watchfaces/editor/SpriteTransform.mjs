/* ============================================================
   FX-1269 · 图片/精灵变换的归一化与几何（纯函数）
   ------------------------------------------------------------
   上游口径：`watchfaceSpriteTransform.ts`
     · skew 钳在 [-80, 80]（度）
     · transformOrigin 归一化到 [0,1]，默认中心
     · crop 归一化到源图 [0,1]，最小 0.001
   我们的设计字段放在 `style` 上（image/text/shape 都是烘焙层）：
     flipX / flipY / skewX / skewY / transformOrigin / crop / tintColor / tintStrength
   ============================================================ */

export const SPRITE_SKEW_LIMIT = 80;

export function normalizeSkew(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(-SPRITE_SKEW_LIMIT, Math.min(SPRITE_SKEW_LIMIT, n)) : 0;
}

export function normalizeOrigin(origin) {
  const x = Number(origin?.x ?? 0.5);
  const y = Number(origin?.y ?? 0.5);
  return {
    x: Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0.5,
    y: Number.isFinite(y) ? Math.max(0, Math.min(1, y)) : 0.5,
  };
}

export function normalizeCropRect(crop) {
  const minimum = 0.001;
  if (!crop || ![crop.x, crop.y, crop.w, crop.h].every((v) => Number.isFinite(Number(v)))) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const x = Math.max(0, Math.min(1 - minimum, Number(crop.x)));
  const y = Math.max(0, Math.min(1 - minimum, Number(crop.y)));
  const w = Math.max(minimum, Math.min(1 - x, Number(crop.w)));
  const h = Math.max(minimum, Math.min(1 - y, Number(crop.h)));
  return { x, y, w, h };
}

/** 着色：颜色必须是 #RRGGBB，强度 0..1（0 = 不着色）。 */
export function normalizeTint(color, strength) {
  const hex = /^#[0-9a-fA-F]{6}$/.test(String(color || "")) ? String(color).toUpperCase() : "";
  const s = Number(strength);
  return { color: hex, strength: hex && Number.isFinite(s) ? Math.max(0, Math.min(1, s)) : 0 };
}

/** 以 design 坐标算旋转原点（与上游 `watchfaceTransformOriginPoint` 同口径）。 */
export function originPoint(box, origin) {
  const b = box || {};
  const o = normalizeOrigin(origin);
  return {
    x: (Number(b.x) || 0) + (Number(b.w) || 0) * o.x,
    y: (Number(b.y) || 0) + (Number(b.h) || 0) * o.y,
  };
}
