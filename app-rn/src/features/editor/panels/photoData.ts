/**
 * FX-2178：相册照片 → data URL。
 * Android 上个别机型/ provider 不回 base64，但会回 file:// 路径；这里兜底读一次，
 * 不让「选了照片没反应」发生。
 *
 * P0 FX-2727：选图即做「高质量编辑副本」——
 *   · Android / iOS 原生模块在后台解码、修正 EXIF 方向、按用途降采样
 *     （亮屏/息屏/前景 800、图标 256、动画 512），透明图保留 alpha；
 *   · 输出按内容 sha256 写缓存并校验，同一张图重复选择直接复用；
 *   · 原图不删除、不修改；返回优化后的 data URL，草稿落盘仍走
 *     materializeDesignAssets 的内容寻址文件，不再把 10MB 原图塞进草稿 JSON；
 *   · 原生能力不可用/失败时回退旧路径，不拦主流程。
 */
import {NativeModules} from 'react-native';
import RNFS from 'react-native-fs';
import type {Asset} from 'react-native-image-picker';
import {imageUsagePolicy} from '../../../../../src/watchfaces/clink/compressionPolicy.mjs';

type OptimizeResult = {
  uri?: string;
  path?: string;
  width?: number;
  height?: number;
  size?: number;
  originalSize?: number;
  optimizedBytes?: number;
  sha256?: string;
  format?: string;
  cacheHit?: boolean;
};

type OptimizeNative = {
  optimizeImage?: (
    input: string,
    kind: string,
    maxSize: number,
    format: string,
  ) => Promise<OptimizeResult>;
};

const dataUrlCache = new Map<string, Promise<string>>();
const nativeCache = new Map<string, Promise<OptimizeResult | null>>();

function cacheKeyOf(asset: Asset, kind: string): string {
  return `${kind}|${String(asset.uri || '')}|${String(asset.fileSize || asset.base64?.length || 0)}`;
}

async function readAsDataUrl(asset: Asset): Promise<string> {
  const uriText = String(asset.uri || '');
  const mime = /\.png($|\?)/i.test(uriText) ? 'image/png' : (asset.type || 'image/jpeg');
  if (asset.base64) return `data:${mime};base64,${asset.base64}`;
  const uri = String(asset.uri || '');
  if (!uri) return '';
  try {
    const path = uri.replace(/^file:\/\//, '');
    const base64 = await RNFS.readFile(path, 'base64');
    return base64 ? `data:${mime};base64,${base64}` : '';
  } catch {
    return '';
  }
}

function optimizeNative(asset: Asset, kind: string): Promise<OptimizeResult | null> {
  const key = cacheKeyOf(asset, kind);
  const hit = nativeCache.get(key);
  if (hit) return hit;
  const task = (async (): Promise<OptimizeResult | null> => {
    /* 已是本应用内容寻址缓存里的素材（native 优化副本或草稿落盘文件）：直接读，不再重复解码/重编码。 */
    const existingUri = String(asset.uri || '');
    if (existingUri.includes('/pyyl-assets-opt/') || existingUri.includes('/pyyl-assets/')) return null;
    const native = NativeModules?.PyylImageTone as OptimizeNative | undefined;
    if (!native || typeof native.optimizeImage !== 'function') return null;
    const policy = imageUsagePolicy(kind);
    const uri = String(asset.uri || '');
    let input = '';
    if (uri.startsWith('file://') || uri.startsWith('content://')) input = uri;
    else if (asset.base64) input = `data:${asset.type || 'image/jpeg'};base64,${asset.base64}`;
    else if (uri) input = uri;
    if (!input) return null;
    try {
      return await native.optimizeImage(input, kind, policy.maxSize, policy.format);
    } catch {
      return null;
    }
  })();
  nativeCache.set(key, task);
  return task;
}

async function optimizeThenRead(asset: Asset, kind: string): Promise<string> {
  const result = await optimizeNative(asset, kind);
  const filePath = String(result?.path || '');
  if (!filePath) return readAsDataUrl(asset);
  try {
    const base64 = await RNFS.readFile(filePath.replace(/^file:\/\//, ''), 'base64');
    if (!base64) return readAsDataUrl(asset);
    const mime = result?.format === 'png' ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${base64}`;
  } catch {
    return readAsDataUrl(asset);
  }
}

/** 需要本地文件 URI 的调用方（动画帧 / 编辑器直接加图）用优化后的缓存副本；失败回退原图 URI。 */
export async function photoFileUri(
  asset: Asset | undefined | null,
  kind: string = 'background',
): Promise<string> {
  if (!asset) return '';
  const result = await optimizeNative(asset, kind);
  if (result?.uri) return String(result.uri);
  if (asset.uri) return String(asset.uri);
  return readAsDataUrl(asset);
}

export async function photoDataUrl(
  asset: Asset | undefined | null,
  kind: string = 'background',
): Promise<string> {
  if (!asset) return '';
  const key = cacheKeyOf(asset, kind);
  const hit = dataUrlCache.get(key);
  if (hit) return hit;
  const task = optimizeThenRead(asset, kind);
  dataUrlCache.set(key, task);
  try {
    const out = await task;
    if (!out) dataUrlCache.delete(key);
    return out;
  } catch {
    dataUrlCache.delete(key);
    return '';
  }
}

export function clearPhotoDataUrlCache(): void {
  dataUrlCache.clear();
  nativeCache.clear();
}