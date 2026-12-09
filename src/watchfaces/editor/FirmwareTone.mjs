/* ============================================================
   FirmwareTone — G34H：AOD 压暗与颜色量化的唯一算式
   ------------------------------------------------------------
   预览与编译必须同一条：编译把文字颜色乘 `AOD_DIM_FACTOR`；预览盖一层黑
   （alpha = 1 - factor）。两者在 8-bit 上必须给出同一个通道值。
   本模块是唯一实现：
     · `scaleHex(hex, factor)`：逐通道 `round(c * factor)`（与固件/编译同一取整）；
     · `firmwareColor(hex, factor)`：`0xRRGGBB`（编译写 config 的形状）；
     · `aodOverlayAlpha()`：`1 - AOD_DIM_FACTOR`，断言与 `AodTone` 常量一致。
   不做 gamma / 线性化 / 色彩空间转换 —— 固件是直接 8-bit 乘法。
   ============================================================ */
import { AOD_DIM_FACTOR, AOD_PREVIEW_OVERLAY_ALPHA } from "./AodTone.mjs";

export { AOD_DIM_FACTOR, AOD_PREVIEW_OVERLAY_ALPHA };

const clamp255 = (value) => Math.max(0, Math.min(255, Math.round(value)));

export function isHexColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || ""));
}

/** 逐通道乘 factor，返回 `#RRGGBB`（大写）。非法输入返回空串。 */
export function scaleHex(hex, factor = AOD_DIM_FACTOR) {
  if (!isHexColor(hex)) return "";
  const f = Number(factor);
  if (!Number.isFinite(f)) return "";
  const n = parseInt(hex.slice(1), 16);
  const r = clamp255(((n >> 16) & 0xff) * f);
  const g = clamp255(((n >> 8) & 0xff) * f);
  const b = clamp255((n & 0xff) * f);
  return `#${((r << 16) | (g << 8) | b).toString(16).toUpperCase().padStart(6, "0")}`;
}

/** 编译写进 config 的颜色：`0xRRGGBB`（与 `scaleHex` 同一个通道值）。 */
export function firmwareColor(hex, factor = AOD_DIM_FACTOR) {
  const scaled = scaleHex(hex, factor);
  return scaled ? `0x${scaled.slice(1)}` : "";
}

/** 预览 AOD 黑层 alpha：必须等于 `1 - AOD_DIM_FACTOR`。 */
export function aodOverlayAlpha() {
  return AOD_PREVIEW_OVERLAY_ALPHA;
}

/** `1 - factor` 与预览 alpha 的差（测试用；0 = 同一份）。 */
export function aodOverlayDelta() {
  return Math.abs(1 - AOD_DIM_FACTOR - AOD_PREVIEW_OVERLAY_ALPHA);
}
