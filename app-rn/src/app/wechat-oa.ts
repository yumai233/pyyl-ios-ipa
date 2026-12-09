/**
 * wechat-oa.ts — 公众号二维码（本机保存，不上传）
 *
 * 微信没有「关注公众号」深链；能做的只有：
 *   · 展示公众号二维码（用户扫一扫或长按识别）；
 *   · 打开微信让用户搜公众号名。
 * 二维码图片由站长在 App 里导入一次（存 AsyncStorage，data URI）。
 */
import {kv} from '../data/local/kv';

const KEY = 'follow:wechatOaQr';
let cache: string | null | undefined;

export async function getWechatOaQr(): Promise<string | null> {
  if (cache !== undefined) return cache;
  try {
    const value = await kv.get<string>(KEY);
    cache = typeof value === 'string' && value.startsWith('data:image/') ? value : null;
  } catch {
    cache = null;
  }
  return cache;
}

export async function setWechatOaQr(dataUri: string): Promise<void> {
  const text = String(dataUri || '');
  cache = text.startsWith('data:image/') ? text : null;
  if (cache) await kv.set(KEY, cache);
}

export async function clearWechatOaQr(): Promise<void> {
  cache = null;
  await kv.set(KEY, '');
}
