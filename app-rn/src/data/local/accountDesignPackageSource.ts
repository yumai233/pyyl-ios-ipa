/**
 * accountDesignPackageSource.ts — FX-2685 作者本人取自己 App 投稿的设计源包。
 *
 * 走账号 Bearer 端点 `/api/account/works/package`：
 *   · 只有 submitterId === 当前登录用户才 200，待审核 / 已驳回 / 已下架也可取；
 *   · 不进公开包缓存，也不与公开作品混用；
 *   · 单独成文件，避免把 kv 的原生依赖拖进「公开设计包源」的纯单测。
 */
import {API_BASE} from '../remote/RemoteMarketRepository';
import {downloadBytesWithProgress, type DownloadResult} from './downloadBytes';
import {kv} from './kv';

export async function fetchAccountDesignPackage(
  key: string,
  onProgress?: (ratio: number | null) => void,
): Promise<DownloadResult> {
  const k = String(key || '').trim();
  if (!k) return {ok: false, status: 400, bytes: null, error: '缺少作品标识'};
  /* 与 web/account/client.ts 的 ACCOUNT_TOKEN_KEY 同一个 key。 */
  const token = (await kv.get<string>('account:token').catch(() => '')) || '';
  const headers: Record<string, string> = {'X-App-Client': 'pyyl-app', Accept: 'application/zip'};
  if (token) headers.Authorization = `Bearer ${token}`;
  return downloadBytesWithProgress(
    `${API_BASE}/api/account/works/package?key=${encodeURIComponent(k)}`,
    {label: '正在下载草稿…', silent: true, headers, onProgress: ratio => onProgress?.(ratio)},
  );
}