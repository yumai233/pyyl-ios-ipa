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

/** 数字串 → 逐字盒；冒号/空格等返回 null（由上层用文字画）。 */
export function glyphLayout(text: string, frames: GlyphFrame[], height: number): (GlyphBox | null)[] {
  const out: (GlyphBox | null)[] = [];
  let x = 0;
  for (const char of String(text ?? '')) {
    const digit = /^[0-9]$/.test(char) ? Number(char) : -1;
    const frame = Number.isInteger(digit) && digit >= 0 && digit < frames.length ? frames[digit] : null;
    if (!frame || !frame.h) {
      out.push(null);
      continue;
    }
    const w = (frame.w / frame.h) * height;
    out.push({char, index: digit, x, w});
    x += w;
  }
  return out;
}
