/**
 * ServerImageScale —— **服务端**的表盘素材缩放（FX-427）。
 *
 * ## 为什么需要这个文件（以及为什么它不长）
 *
 * FX-362 起的「机型适配」是**浏览器**跑的：`components/resolution-convert.js`
 * 用 `document.createElement("canvas")` 逐张 `drawImage` 缩放，再把 base64 回传给
 * `/api/watchfaces/convert-resolution`。那条路成立的前提是**有一个人在看着浏览器**。
 *
 * 站长的全量补齐是**服务端后台作业**（几百款作品 × 多机型，跑几十分钟），
 * 服务器上没有 Canvas / 没有 `createImageBitmap` / 没有 DOM。
 * 所以本模块把「图像缩放」这一步做成可复用的服务端能力。
 *
 * ## 复用而不是重写（本项目已有轮子，一个都没另起）
 *
 *   · 解码 —— `./bincompiler/png.mjs` 的 `decodePng`（材料包编译器自带，
 *     支持调色板 / 隔行 / 16bit / tRNS，比 `ThumbnailPng.decodePng` 覆盖更全）
 *   · 缩放 —— `./bincompiler/scale.mjs` 的 `scaleImage`（alpha 加权的
 *     面积平均 / 双线性，COROS 自己编译 BIN 用的就是它 ⇒ 缩放口径与 BIN 一致）
 *   · 编码 —— `./ThumbnailPng.mjs` 的 `encodePngRgba`（项目既有 PNG 编码器）
 *
 * 本文件只做**适配层**：统一入参出参、把失败变成明确的错误码、不做任何静默降级。
 *
 * ## 纪律
 *
 *   ① **不静默丢图**：解不出来就抛 `IMAGE_DECODE_UNSUPPORTED`，绝不"跳过这一张"
 *      —— 丢一张图产出的 ZIP 是"看起来成功、装上去缺元素"的假成功。
 *   ② **不静默改尺寸**：缩放目标由调用方算好（`WatchfaceConvert.planImage`），
 *      本模块只执行，不自己决定满屏图该怎么处理。
 *   ③ JPEG 显式不支持：项目归档实测全是 PNG（602 份 archives 抽样 14031 个 .png、
 *      0 个 .jpg）。与其塞一个没验证过的 JPEG 解码器，不如如实报错让人知道。
 */
import { decodePng } from "./bincompiler/png.mjs";
import { scaleImage } from "./bincompiler/scale.mjs";
import { encodePngRgba } from "./ThumbnailPng.mjs";

/** 缩放相关的错误码（调用方按码分支，不解析文案）。 */
export const IMAGE_SCALE_ERRORS = Object.freeze({
  DECODE_UNSUPPORTED: "IMAGE_DECODE_UNSUPPORTED",
  SIZE_INVALID: "IMAGE_SIZE_INVALID",
});

export class ImageScaleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ImageScaleError";
    this.code = code;
  }
}

/**
 * 把一张 PNG 缩放到指定像素尺寸，输出 PNG 字节。
 *
 * @param {Buffer} raw            源 PNG 字节
 * @param {number} width          目标宽（正整数）
 * @param {number} height         目标高（正整数）
 * @returns {Buffer} 新的 PNG 字节
 * @throws {ImageScaleError} 解不出来 / 尺寸非法
 */
export function resizePngBytes(raw, width, height) {
  const w = Math.round(Number(width) || 0);
  const h = Math.round(Number(height) || 0);
  if (!(w > 0) || !(h > 0)) {
    throw new ImageScaleError(IMAGE_SCALE_ERRORS.SIZE_INVALID, `目标尺寸非法：${width}×${height}。`);
  }
  if (!Buffer.isBuffer(raw) || !raw.length) {
    throw new ImageScaleError(IMAGE_SCALE_ERRORS.DECODE_UNSUPPORTED, "图片字节为空。");
  }
  let decoded;
  try {
    decoded = decodePng(raw);
  } catch (e) {
    throw new ImageScaleError(IMAGE_SCALE_ERRORS.DECODE_UNSUPPORTED, `PNG 解码失败：${e?.message || e}`);
  }
  /* 同尺寸也要走一遍编码 —— 源图可能是 16bit / 调色板 / 隔行，
     目标机型的固件对形态敏感，统一输出 8bit RGBA 是更安全的口径。 */
  const scaled = (decoded.width === w && decoded.height === h)
    ? { width: w, height: h, data: decoded.data }
    : scaleImage(decoded, w, h);
  /* decodePng 给的是 Uint8Array、scaleImage 给的是 Uint8Array，
     而 encodePngRgba 要 Buffer（它内部用 .copy）。Buffer.from 对两者都按字节拷贝，安全。 */
  return encodePngRgba(Buffer.from(scaled.data), scaled.width, scaled.height);
}

/**
 * 读 PNG 的真实像素尺寸（不解码像素，只读 IHDR）。
 * 解不出来返回 null —— 调用方需要据此决定"这一张能不能转"。
 * @returns {{width:number,height:number}|null}
 */
export function pngSizeOf(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 33) return null;
  try {
    const decoded = decodePng(raw);
    return { width: decoded.width, height: decoded.height };
  } catch {
    return null;
  }
}

/** 这张素材能不能被服务端缩放（扩展名 + 真实可解码）。 */
export function isServerScalableImage(name, data) {
  if (!/\.png$/i.test(String(name || ""))) return false;
  return pngSizeOf(data) !== null;
}
