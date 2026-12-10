/**
 * barToneProbe.ts —— 底栏「自动反色」的取样器（FX-2165）。
 *
 * 站长 2026-12-10：「下方 tab 栏的元素，未来希望能够动态反色……背景是黑色的话，字也是黑色看不清」。
 *
 * 做法：切到某个 Tab 后，把这一屏**缩成 24×24 的 raw 图**（`captureRef`，只在切页后取一次），
 * 取最后 25% 像素（= 屏幕底部）算平均亮度：
 *   · 平均亮度 < 110 ⇒ `setTabBarTone('dark')`（深色玻璃 + 白图标/白字）；
 *   · 否则 `'light'`（现状）。
 *
 * 为什么用 raw 而不是 PNG：PNG 解码要 zlib，Hermes 没有；raw 是逐像素数组，直接能算。
 * `raw` 的字节序是 **ARGB**（见 react-native-view-shot 类型注释）。
 */
import {captureRef} from 'react-native-view-shot';
import {decodeBase64} from '../data/local/base64';
import {setTabBarTone, type BarTone} from './barTone';

const SIDE = 24;
const BOTTOM_RATIO = 0.25;
/** 平均亮度（0–255）低于它就用深色底。 */
const DARK_LUMA = 110;

/** 返回这次取样算出的 tone；拿不到就返回 null（保持现状）。 */
export async function probeTabBarTone(ref: unknown): Promise<BarTone | null> {
  if (!ref) return null;
  try {
    const b64 = await captureRef(ref as never, {
      format: 'raw',
      width: SIDE,
      height: SIDE,
      quality: 0.1,
      result: 'base64',
    });
    const bytes = decodeBase64(String(b64 || ''));
    if (!bytes || bytes.length < 16) return null;

    /* ARGB：每像素 4 字节。机型忽略 width/height 时也能用 —— 只取最后 25% 的像素。 */
    const pixels = Math.floor(bytes.length / 4);
    const start = Math.floor(pixels * (1 - BOTTOM_RATIO));
    let sum = 0;
    let count = 0;
    for (let p = start; p < pixels; p += 1) {
      const i = p * 4;
      const alpha = bytes[i];
      if (alpha < 8) continue;
      sum += 0.2126 * bytes[i + 1] + 0.7152 * bytes[i + 2] + 0.0722 * bytes[i + 3];
      count += 1;
    }
    if (!count) return null;
    const tone: BarTone = sum / count < DARK_LUMA ? 'dark' : 'light';
    setTabBarTone(tone);
    return tone;
  } catch {
    return null;
  }
}
