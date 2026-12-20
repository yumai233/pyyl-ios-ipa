/* ============================================================
   AnimationFit.mjs —— MIP 机型「一帧列表 ≤ 64KB」的适配（纯算法）
   ------------------------------------------------------------
   逐条移植 CorosLink 0.1.79 `electron/watchfaceCompiler/animationFit.ts`：
     ① 先把**所有帧都没画到的空白边**裁掉（画面上完全等价）；
     ② 还不够就把帧**等间隔丢**（保留循环时长：被丢的时长累加到前一帧）；
     ③ 只留得下 1 帧时当静止图，给最长时长（`0xffff`），让手表少重绘；
     ④ 单帧就超过 64KB ⇒ 返回 undefined（编译器给警告、不带动画）。
   为什么要单独成文件：**编译器与预览必须得到同一结果**（预览要按机型显示「会被丢哪几帧」）。

   ⚠ 纯函数：输入是已经转成 2222 字节的帧（`to2222` 的结果），不碰 DOM/Node。
   ============================================================ */

/** 一个 MIP 帧列表能索引的字节数（帧结束偏移是 u16）。 */
export const MIP_FRAME_LIST_BYTES = 0xffff;

/** COROS `To2222Buffer` 的通道分档：<43 / <128 / <213 / else。 */
export function mipLevel(value) {
  return value < 43 ? 0 : value < 128 ? 1 : value < 213 ? 2 : 3;
}

/**
 * 把 RGBA8 像素转成 MIP 的 2222 索引色（每像素 1 字节，`0xff` = 全透明）。
 * **与 `bincompiler/bitmap.mjs` 的 `to2222` 是同一份实现** —— 编译器 import 这里，
 * 编辑器预览也 import 这里，才能保证「预览说只播 N 帧」与「表上只播 N 帧」是同一个数字。
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba 长度 = width × height × 4
 * @returns {Uint8Array} 长度 = width × height
 */
export function to2222Pixels(width, height, rgba) {
  const count = Math.max(0, (width | 0) * (height | 0));
  const out = new Uint8Array(count).fill(255);
  if (!rgba || !rgba.length) return out;
  for (let index = 0; index < count; index++) {
    const at = index * 4, alpha = rgba[at + 3];
    if (alpha < 64) continue;
    out[index] = 3 - (alpha >> 6) << 6 | mipLevel(rgba[at]) << 4 | mipLevel(rgba[at + 1]) << 2 | mipLevel(rgba[at + 2]);
  }
  return out;
}

/** PCX 风格 RLE（`CBZ::Compress`）：最长 63 的连续段，或任何 ≥ 0xc0 的字节，写成「计数 + 值」。 */
export function cbzCompressBytes(input) {
  const output = new Uint8Array(input.length * 2);
  let length = 0;
  for (let i = 0; i < input.length;) {
    const value = input[i];
    let run = 1;
    while (run < 63 && i + run < input.length && input[i + run] === value) run++;
    if (run > 1 || value >= 0xc0) { output[length++] = 0xc0 | run; output[length++] = value; }
    else output[length++] = value;
    i += run;
  }
  return output.subarray(0, length);
}

/**
 * 把一组 2222 帧适配进一个 MIP 帧列表。
 * @returns {{x:number,y:number,width:number,height:number,kept:number[],delays:number[],capped:boolean,frames:Uint8Array[],bytes:number}|undefined}
 */
/** V2-12：预览动画拷贝上限（对齐 CorosLink 0.2.0 watchfacePreviewAnimation.ts）。 */
export const MAX_PREVIEW_ANIMATION_BYTES = 16 * 1024 * 1024;

/** 2222 索引色还原成 RGBA（预览显示 MIP 裁切帧用；和编译器共享同一份分档）。 */
export function mip2222ToRgba(frame) {
  const out = new Uint8ClampedArray(frame.length * 4);
  for (let index = 0; index < frame.length; index++) {
    const value = frame[index], at = index * 4, alpha = 3 - (value >> 6);
    if (alpha === 0) continue;
    out[at] = ((value >> 4) & 3) * 85;
    out[at + 1] = ((value >> 2) & 3) * 85;
    out[at + 2] = (value & 3) * 85;
    out[at + 3] = alpha * 85;
  }
  return out;
}

/**
 * V2-12：把 MIP 适配结果换算成**预览专用**坐标（母版单位）。
 * 对齐 watchfacePreviewAnimation.ts：`toCanvas = 1 / scale`，
 * x = (round(anim.x * scale) + plan.x) / scale；不写回设计稿/原生 config。
 */
export function planMipPreview(encoded, width, height, delays, { x = 0, y = 0, scale = 1 } = {}) {
  const plan = planMipAnimation(encoded, width, height, delays);
  const safeScale = Number(scale) > 0 ? Number(scale) : 1;
  if (!plan) return { kind: "tooLarge", scale: safeScale };
  return {
    kind: "fitted",
    ...plan,
    x: (Math.round((Number(x) || 0) * safeScale) + plan.x) / safeScale,
    y: (Math.round((Number(y) || 0) * safeScale) + plan.y) / safeScale,
    width: plan.width / safeScale,
    height: plan.height / safeScale,
    scale: safeScale,
  };
}

export function planMipAnimation(encoded, width, height, delays) {
  if (!Array.isArray(encoded) || !encoded.length) return undefined;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (const frame of encoded) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (frame[y * width + x] === 0xff) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  /* 所有帧都全透明 ⇒ 退化成 1 个透明像素（不能出现 0×0）。 */
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; }
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const cropped = encoded.map((frame) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      out.set(frame.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + w), y * w);
    }
    return out;
  });
  /* RLE 与否由第一帧决定，然后对所有帧统一 —— 第 0 帧永远保留，所以尺寸判断对任何取舍都成立。 */
  const useRle = cbzCompressBytes(cropped[0]).length < cropped[0].length;
  const sizes = cropped.map((frame) => (useRle ? cbzCompressBytes(frame).length : frame.length));
  for (let keep = cropped.length; keep >= 1; keep--) {
    const kept = Array.from({ length: keep }, (_, i) => Math.floor((i * cropped.length) / keep));
    const bytes = kept.reduce((sum, index) => sum + sizes[index], 0);
    if (bytes > MIP_FRAME_LIST_BYTES) continue;
    const still = keep === 1 && cropped.length > 1;
    const sums = kept.map((start, i) => delays.slice(start, kept[i + 1] ?? delays.length).reduce((sum, d) => sum + d, 0));
    return {
      x: x0, y: y0, width: w, height: h, kept, bytes,
      frames: kept.map((index) => cropped[index]),
      delays: still ? [0xffff] : sums.map((sum) => Math.min(0xffff, sum)),
      capped: !still && sums.some((sum) => sum > 0xffff),
    };
  }
  return undefined;
}
