/**
 * officialFontsCore.ts — 官方字模的纯函数（不依赖网络 / AsyncStorage，单测直接 import）
 */
import {decodeBase64} from '../local/base64';

export type GlyphFrame = {dataUrl: string; w: number; h: number};

/** PNG IHDR：宽高在 16..24 字节（大端）。只用头部，不依赖 zlib。 */
export function pngSizeOf(bytes: Uint8Array): {w: number; h: number} {
  if (bytes.length < 24) return {w: 0, h: 0};
  const w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
  const h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
  return {w: w > 0 ? w : 0, h: h > 0 ? h : 0};
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  return decodeBase64(comma >= 0 ? text.slice(comma + 1) : text);
}

export function framesFromDataUrls(list: string[]): GlyphFrame[] {
  return (list ?? []).map(dataUrl => {
    const size = pngSizeOf(dataUrlToBytes(dataUrl));
    return {dataUrl, w: size.w, h: size.h};
  });
}

export type GlyphBox = {char: string; index: number; x: number; w: number};

/** 标点/空格的宽度（与画布同一份，改一处即可）。 */
export function glyphPunctWidth(char: string, height: number): number {
  if (char === ':') return height * 0.34;
  if (char === '.' || char === ',') return height * 0.22;
  if (char === '/') return height * 0.30;
  if (char === '%') return height * 0.55;
  if (char === '-' || char === '+') return height * 0.26;
  /* FX-2237bk：日期类（「12月31日」「周三」）也要能混排 —— 汉字按一个字宽算。 */
  if (/[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char)) return height * 0.96;
  if (/\s/.test(char)) return height * 0.22;
  return height * 0.30;
}

/** 数字串 → 逐字盒；冒号/空格等返回 null（由上层用文字画）。 */
export function glyphLayout(text: string, frames: GlyphFrame[], height: number): (GlyphBox | null)[] {
  const out: (GlyphBox | null)[] = [];
  let x = 0;
  /* FX-2237bk：个别帧的 PNG 头读不出高度时，以前整块退回系统字体（看起来就是「有的数字没生效」）。
     现在按「这组字模里第一个能量出高度的帧」补一个比例，图照样贴。 */
  const ratioOf = (frame: GlyphFrame, fallback: number) =>
    frame.h > 0 && frame.w > 0 ? frame.w / frame.h : fallback;
  const fallbackRatio = frames.reduce<number | null>((found, frame) => (
    found === null && frame.h > 0 && frame.w > 0 ? frame.w / frame.h : found
  ), null) ?? 0.62;
  for (const char of String(text ?? '')) {
    const digit = /^[0-9]$/.test(char) ? Number(char) : -1;
    const frame = Number.isInteger(digit) && digit >= 0 && digit < frames.length ? frames[digit] : null;
    if (!frame) {
      out.push(null);
      continue;
    }
    const w = ratioOf(frame, fallbackRatio) * height;
    out.push({char, index: digit, x, w});
    x += w;
  }
  return out;
}

/** 整段字形的像素尺寸（宽 × 高）——「应用字模后位置偏 / 把手对不上」就是这条没对齐。 */
export function glyphBlockSize(text: string, frames: GlyphFrame[], height: number): {w: number; h: number} {
  const boxes = glyphLayout(text, frames, height);
  const chars = String(text ?? '');
  let w = 0;
  boxes.forEach((box, index) => {
    w += box ? box.w : glyphPunctWidth(chars[index], height);
  });
  return {w: Math.max(1, w), h: Math.max(1, height)};
}
