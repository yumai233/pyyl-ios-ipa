/**
 * FX-107b：转换产物「超尺寸图片」的**决策与执行**（纯模块，可单测）。
 *
 * 背景（用户实测抱怨）：390×390 转换失败并中止落盘，报错只给一串文字
 *   「2 张图大于 390x390（会被裁切）：watchface_customize.png 1300x1300、bg.png 2834x2834」
 * 用户要求：**遇到这种情况要问用户每张图怎么处理，而且要把图片显示出来**，不要只给文字。
 *
 * 因此超尺寸不再一刀切中止，而是：
 *   1) `planOversized` 结构化列出问题图片（路径/尺寸/目标边长）+ 生成预览缩略图；
 *   2) 前端可视化面板逐图选择：`contain` / `crop` / `keep` / `remove`；
 *   3) `applyImageDecision` 在服务端按选择处理，再落盘。
 */
import { decodePng, encodePngRgba, scalePngSquare, cropPngSquare } from "./ThumbnailPng.mjs";

export const IMAGE_ACTIONS = [
  { id: "contain", label: "等比缩放，完整显示", desc: "整张图缩放进屏幕，不足的地方是黑边（不丢内容）" },
  { id: "crop", label: "居中裁切，填满屏幕", desc: "铺满屏幕，四周超出的部分被裁掉（背景图常用）" },
  { id: "keep", label: "原样保留", desc: "不处理，手表可能会裁切或显示异常（你自己承担）" },
  { id: "remove", label: "删掉这张图", desc: "产物里不再包含它（config 若引用它，表盘会缺图）" },
];

const FULLSCREEN_RATIO = 0.6;

function imageSizeOf(data) {
  const b = Buffer.from(data ?? Buffer.alloc(0));
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  return null;
}

/**
 * 找出「满屏类」且超过目标边长的图片（与 validateConvertedFiles 同一判定口径）。
 * @param {{name:string,data:Buffer}[]} files
 * @param {number} target
 * @returns {{path:string, name:string, width:number, height:number, target:number, thumb:string|null}[]}
 *   thumb = 预览用缩略图的 base64（PNG），前端直接 <img src="data:image/png;base64,...">
 */
export function planOversized(files, target, { thumbSize = 160 } = {}) {
  const out = [];
  for (const f of files || []) {
    if (!/\.(png|jpe?g)$/i.test(f.name)) continue;
    const size = imageSizeOf(f.data);
    if (!size?.width) continue;
    const fullScreenLike = size.width >= target * FULLSCREEN_RATIO && size.height >= target * FULLSCREEN_RATIO;
    if (!fullScreenLike || (size.width <= target && size.height <= target)) continue;
    out.push({
      path: f.name,
      name: String(f.name).split("/").pop(),
      width: size.width,
      height: size.height,
      target,
      thumb: thumbOf(f.data, thumbSize),
    });
  }
  return out;
}

/** 生成预览缩略图（contain 到方形，深色底）。解码失败返回 null（前端退化成占位块）。 */
export function thumbOf(data, size = 160) {
  try {
    const png = scalePngSquare(Buffer.from(data ?? Buffer.alloc(0)), size);
    return png ? png.toString("base64") : null;
  } catch { return null; }
}

/**
 * 按用户选择处理一张图。
 * @param {Buffer} data 原图字节
 * @param {number} target 目标边长
 * @param {"contain"|"crop"|"keep"|"remove"} action
 * @returns {{data: Buffer|null, changed: boolean, note: string}} data=null 表示删除该文件
 */
export function applyImageDecision(data, target, action) {
  const raw = Buffer.from(data ?? Buffer.alloc(0));
  if (action === "remove") return { data: null, changed: true, note: "已删除" };
  if (action === "keep") return { data: raw, changed: false, note: "原样保留（手表可能裁切）" };
  if (action === "crop") {
    const out = cropPngSquare(raw, target);
    if (!out) return { data: raw, changed: false, note: "解码失败，已原样保留" };
    return { data: out, changed: true, note: `居中裁切为 ${target}×${target}` };
  }
  // contain（默认）
  const out = scalePngSquare(raw, target);
  if (!out) return { data: raw, changed: false, note: "解码失败，已原样保留" };
  return { data: out, changed: true, note: `等比缩放至 ${target}×${target}（完整显示）` };
}

export { decodePng, encodePngRgba };
