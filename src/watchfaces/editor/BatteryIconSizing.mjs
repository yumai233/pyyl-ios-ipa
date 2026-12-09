/* ============================================================
   FX-1346 · 电量 12 帧图标的尺寸口径（纯函数，浏览器 + Node 共用）
   ------------------------------------------------------------
   为什么单独一个模块：预览（DesignRenderPainters）与发布（batteryFramesForExport）
   必须**同一套像素**。以前两边各写一遍 `fontSize × screen/800 × iconScale`，
   这次加 native / height 两种模式后，再各写一遍必然漂移。

   模式（`style.batteryIconSizing`）：
     · native：保持每帧原始像素尺寸（目标设备像素 1:1）；
     · height：给定目标设备高度 px，按每帧原图比例等比缩放；
     · scale ：沿用旧行为 `fontSize × screen/800 × iconScale`（旧稿缺省）。
   旧稿没有 `batteryIconSizing` ⇒ 自动走 scale + `style.iconScale`，行为不变。

   ⚠ 12 帧的**顺序/命名**（00 充电 / 01 0% / 02–11 10%…100%）不在这里定义，
     由调用方原样保留；本模块只算宽高。
   ⚠ 纯函数：不碰 document / canvas / Buffer。
   ============================================================ */

import { ICON_SCALE_RANGE } from "./IconSlot.mjs";

export const BATTERY_ICON_SIZING_MODES = Object.freeze(["native", "height", "scale"]);
export const BATTERY_ICON_HEIGHT_RANGE = Object.freeze({ min: 6, max: 400 });
/* FX-1604（站长 2026-11-25）：「电池图标太小了，哪怕拉到 200% 都仍然很小」。
   200% 只是个拍脑袋的上限 —— 上游 CorosLink 的同一个控件（Icon scale）最小 0.1、**没有上限**。
   这里把上限跟指标图标共用一份（`IconSlot.ICON_SCALE_RANGE`），并抬到 8 倍；
   `min` 仍是 0.5（老稿的 50% 能原样读）。 */
export const BATTERY_ICON_SCALE_RANGE = ICON_SCALE_RANGE;

const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** 旧稿兼容：没有 sizing 时，scale 模式取既有 iconScale（默认 1）。
 *  FX-1500（站长 2026-11-23）：「图标尺寸永远只按缩放，不需要其他的。」
 *  ⇒ native / height 一律折算成 scale（native = 1，height 无法在不知道帧尺寸时换算，按 1 兜底），
 *  于是一个尺寸口径、一个滑杆。旧稿里存过的 native/height 不再生效。 */
export function normalizeBatteryIconSizing(raw, { iconScale = 1 } = {}) {
  const legacyScale = clamp(Number(iconScale) || 1, BATTERY_ICON_SCALE_RANGE.min, BATTERY_ICON_SCALE_RANGE.max);
  if (!isObj(raw)) return { mode: "scale", scale: legacyScale };
  const scale = finite(Number(raw.scale))
    ? clamp(Number(raw.scale), BATTERY_ICON_SCALE_RANGE.min, BATTERY_ICON_SCALE_RANGE.max)
    : legacyScale;
  return { mode: "scale", scale };
}

export function batteryIconSizingOf(style) {
  return normalizeBatteryIconSizing(style?.batteryIconSizing, { iconScale: style?.iconScale });
}

/** 帧的真实像素尺寸（只读 width/height 或 naturalWidth/naturalHeight，不猜）。 */
export function batteryFrameSourceSize(frame) {
  return {
    width: Math.max(1, Math.round(Number(frame?.width || frame?.naturalWidth) || 1)),
    height: Math.max(1, Math.round(Number(frame?.height || frame?.naturalHeight) || 1)),
  };
}

/**
 * 单帧在「目标设备像素」与「800 母版像素」下的尺寸。
 * 预览把 masterHeight 乘 canvas/800 就是画布像素；发布直接用 width/height。
 * @param {{frame:object|{width:number,height:number}, style:object, screen?:number, masterSize?:number, fontBasis?:number}} input
 *   `fontBasis`（FX-1604）= `style.fontSize` 是按哪一套母版给的：
 *     · 导出走 800 母版稿 ⇒ 缺省 800（行为不变）；
 *     · 编辑器画布用的是 466 母版稿 ⇒ 传 466，否则会被再乘一次 466/800，
 *       导入的 12 帧电池图标只有该有的大小的 58%（站长：「电池图标太小了」）。
 * @returns {{mode:string, width:number, height:number, masterWidth:number, masterHeight:number,
 *            sourceWidth:number, sourceHeight:number, scale?:number}}
 */
export function batteryFrameSizeFor({ frame, style, screen = 800, masterSize = 800, fontBasis = 800 } = {}) {
  const source = batteryFrameSourceSize(frame);
  const sizing = batteryIconSizingOf(style);
  const targetScreen = Number(screen) > 0 ? Number(screen) : 800;
  const master = Number(masterSize) > 0 ? Number(masterSize) : 800;
  const basis = Number(fontBasis) > 0 ? Number(fontBasis) : 800;
  const ratio = source.width / source.height;
  if (sizing.mode === "native") {
    return {
      mode: "native",
      width: source.width,
      height: source.height,
      masterWidth: Math.max(1, Math.round(source.width * master / targetScreen)),
      masterHeight: Math.max(1, Math.round(source.height * master / targetScreen)),
      sourceWidth: source.width,
      sourceHeight: source.height,
    };
  }
  if (sizing.mode === "height") {
    const height = sizing.height;
    const width = Math.max(1, Math.round(ratio * height));
    const masterHeight = Math.max(1, Math.round(height * master / targetScreen));
    const masterWidth = Math.max(1, Math.round(ratio * masterHeight));
    return { mode: "height", width, height, masterWidth, masterHeight, sourceWidth: source.width, sourceHeight: source.height };
  }
  const fontSize = Math.max(1, Number(style?.fontSize) || 40);
  const scale = sizing.scale;
  /* 旧口径逐字保留（基准是 800 母版稿）：目标 = ×screen/800，预览 = ×master/800。
     FX-1604：基准改成 `fontBasis`（编辑器画布 = 466），否则会被缩两次。 */
  const height = Math.max(6, Math.round(fontSize * targetScreen / basis * scale));
  const width = Math.max(1, Math.round(ratio * height));
  const masterHeight = Math.max(6, Math.round(fontSize * master / basis * scale));
  const masterWidth = Math.max(1, Math.round(ratio * masterHeight));
  return { mode: "scale", width, height, masterWidth, masterHeight, sourceWidth: source.width, sourceHeight: source.height, scale };
}

/** 12 帧逐帧尺寸（顺序原样保留；不做任何排序/改名）。 */
export function batteryFrameSizingPlan(frames, style, screen = 800, masterSize = 800, fontBasis = 800) {
  return (Array.isArray(frames) ? frames : []).map((frame, index) => ({
    index,
    ...batteryFrameSizeFor({ frame, style, screen, masterSize, fontBasis }),
  }));
}

/** 面板/验收用的口径摘要（不含任何设计写回）。 */
export function batteryIconSizingSummary(style, screen = 800) {
  const sizing = batteryIconSizingOf(style);
  return {
    mode: sizing.mode,
    ...(sizing.mode === "height" ? { height: sizing.height } : {}),
    ...(sizing.mode === "scale" ? { scale: sizing.scale } : {}),
    screen: Number(screen) > 0 ? Number(screen) : 800,
  };
}
