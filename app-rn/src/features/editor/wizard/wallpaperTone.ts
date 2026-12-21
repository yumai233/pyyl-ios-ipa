/**
 * wallpaperTone.ts —— 壁纸明暗 → 新组件默认色 / 阴影（FX-2237）
 *
 * 规则与网页同一份（FX-1975 / FX-1979）：
 *   · 亮度 = 0.2126R + 0.7152G + 0.0722B；> 0.55 视为亮壁纸；
 *   · 亮壁纸：黑字 + 白色浅阴影；暗壁纸：白字 + 黑色深阴影；
 *   · 只有「还带 autoContrast 标记」的层会跟着壁纸刷新，手改过颜色/阴影的层不覆盖。
 *
 * App 与网页的差别只有两处：
 *   · 照片没有 JS 像素访问 ⇒ Android 原生 `PyylImageTone` 缩到 24×24 取平均亮度；
 *     其它平台拿不到像素时按「暗壁纸」处理（白字可读性更稳），不猜具体颜色。
 *   · 阴影模糊按 466 画布折算（网页母版 800 的 10px ≈ 466 的 6px）。
 */
import {NativeModules, Platform} from 'react-native';
import type {EditorDesign, Layer, LayerKind} from '../../../domain/types';

export type WallpaperTone = 'light' | 'dark';

const TEXT_KINDS: LayerKind[] = [
  'time',
  'hours',
  'minutes',
  'seconds',
  'date',
  'weekday',
  'text',
  'steps',
  'calories',
  'heart',
  'battery',
  'progress',
  'slot',
];

export const isTextLike = (kind: LayerKind) => TEXT_KINDS.includes(kind);

/** 相对亮度（sRGB 0..1，网页同一个公式）。 */
export function lumaOfHex(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return 0.5;
  const v = parseInt(m[1], 16);
  const r = (v >> 16) & 0xff;
  const g = (v >> 8) & 0xff;
  const b = v & 0xff;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function toneOfLuma(luma: number): WallpaperTone {
  return luma > 0.55 ? 'light' : 'dark';
}

const toneCache = new Map<string, WallpaperTone>();

/** 图片明暗走原生（Android）；拿不到就返回 null，让调用方回退。 */
async function imageTone(dataUrl: string): Promise<WallpaperTone | null> {
  const key = `${dataUrl.length}:${dataUrl.slice(0, 64)}`;
  const held = toneCache.get(key);
  if (held) return held;
  if (Platform.OS !== 'android') return null;
  const bridge = NativeModules.PyylImageTone as {tone?: (input: string) => Promise<{tone?: string}>} | undefined;
  if (!bridge?.tone) return null;
  try {
    const out = await bridge.tone(dataUrl);
    const tone: WallpaperTone = out?.tone === 'light' ? 'light' : 'dark';
    toneCache.set(key, tone);
    return tone;
  } catch {
    return null;
  }
}

/** 纯色 / 渐变：直接按同一公式算；照片走原生平均亮度。 */
export async function readWallpaperTone(design: EditorDesign): Promise<WallpaperTone> {
  if (design.backgroundImage) {
    const byImage = await imageTone(design.backgroundImage);
    if (byImage) return byImage;
    /* 预览照片拿不到像素：至少按整张图的底色（palette[0]）判断，再不行按暗。 */
    return toneOfLuma(lumaOfHex(design.palette?.[0] || '#000000'));
  }
  const gradient = design.backgroundGradient;
  if (gradient?.enabled) {
    return toneOfLuma((lumaOfHex(gradient.from) + lumaOfHex(gradient.to)) / 2);
  }
  return toneOfLuma(lumaOfHex(design.palette?.[0] || '#000000'));
}

/** 新组件/自动层的颜色与阴影（网页 FX-1975 同一组值，阴影按 466 折算）。 */
export function contrastDefaults(tone: WallpaperTone): Partial<Layer> {
  if (tone === 'light') {
    return {
      color: '#000000',
      shadowColor: '#FFFFFF',
      shadowBlur: 6,
      shadowAlpha: 55,
      glowAlpha: 0,
    };
  }
  return {
    color: '#FFFFFF',
    shadowColor: '#000000',
    shadowBlur: 6,
    shadowAlpha: 55,
    glowAlpha: 0,
  };
}

/** 给新层套上自动对比色（只改文字类；形状/图片不动）。 */
export function withAutoContrast(layer: Layer, tone: WallpaperTone): Layer {
  if (!isTextLike(layer.kind)) return layer;
  return {...layer, ...contrastDefaults(tone), autoContrast: true};
}

/** 换壁纸后：只刷新仍带 autoContrast 的文字层；返回同一对象引用（无变化时便于跳过一次渲染）。 */
export function recolorAutoLayers(design: EditorDesign, tone: WallpaperTone): EditorDesign {
  const patch = (layers: Layer[]) => {
    let changed = false;
    /* FX-2695：旧稿里「秒」层曾漏在自动对比之外（黑字落在黑底上看起来像一块黑背景）。
       若同一组时间已有自动配色的时/分，秒层又没手改过颜色（autoContrast 未显式 false），
       把它补进自动配色，和时/分同色。 */
    const hasAutoTime = layers.some(layer => layer?.autoContrast && (layer.kind === 'hours' || layer.kind === 'minutes' || layer.kind === 'time'));
    let seeded = false;
    const seededLayers = layers.map(layer => {
      const inheritSecond = hasAutoTime
        && layer?.kind === 'seconds'
        && layer.autoContrast !== true
        && layer.autoContrast !== false
        && String(layer.color || '').toUpperCase() === '#1A1A1A';
      if (!inheritSecond) return layer;
      seeded = true;
      return {...layer, autoContrast: true};
    });
    const next = seededLayers.map(layer => {
      if (!layer?.autoContrast || !isTextLike(layer.kind)) return layer;
      const defaults = contrastDefaults(tone);
      if (
        layer.color === defaults.color &&
        layer.shadowColor === defaults.shadowColor &&
        layer.shadowBlur === defaults.shadowBlur &&
        layer.shadowAlpha === defaults.shadowAlpha
      ) {
        return layer;
      }
      changed = true;
      return {...layer, ...defaults};
    });
    return changed || seeded ? next : layers;
  };
  const layers = patch(design.layers);
  const aodLayers = patch(design.aod.layers);
  if (layers === design.layers && aodLayers === design.aod.layers) return design;
  return {...design, layers, aod: {...design.aod, layers: aodLayers}};
}

/** 用户手改颜色/阴影 ⇒ 这一层退出自动（与网页 patchStyle 清标记一致）。 */
export function clearsAutoContrast(patch: Partial<Layer>): boolean {
  return (
    'color' in patch ||
    'shadowColor' in patch ||
    'shadowBlur' in patch ||
    'shadowAlpha' in patch ||
    'glow' in patch ||
    'glowColor' in patch ||
    'glowAlpha' in patch ||
    'textGradient' in patch
  );
}
