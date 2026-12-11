/**
 * FX-2178：相册照片 → data URL。
 * Android 上个别机型/ provider 不回 base64，但会回 file:// 路径；这里兜底读一次，
 * 不让「选了照片没反应」发生。
 */
import RNFS from 'react-native-fs';
import type {Asset} from 'react-native-image-picker';

export async function photoDataUrl(asset: Asset | undefined | null): Promise<string> {
  if (!asset) return '';
  const mime = asset.type || 'image/jpeg';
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
