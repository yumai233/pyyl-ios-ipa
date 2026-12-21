/**
 * iconLibrary.ts — 图标库（内置 Material / 开源分片 / 官方图标帧）
 *
 * 与网页同一套接口：
 *   · `/api/editor/icon-library`     开源图标（Bootstrap / Phosphor，MIT）
 *   · `/api/editor/official-icons`   官方图标（从本机/云端官方表盘抽出的真实帧）
 *   · `/api/editor/asset-library/file?id=&file=`  官方图标 PNG
 */
import {API_BASE} from './RemoteMarketRepository';
import {accountGetBytes, accountGetImageUri} from '../../web/account/client';

export type IconPaint = {
  viewBox: string;
  paths: {d: string; mode?: string; strokeWidth?: number; fillRule?: string; linecap?: string; linejoin?: string; alpha?: number}[];
};

export type LibraryIcon = {
  id: string;
  label?: string;
  name?: string;
  zh?: string;
  group?: string;
  source?: string;
  paint: IconPaint;
};

export type OfficialIcon = {
  id: string;
  key: string;
  category?: string;
  width?: number;
  height?: number;
  frames: {file: string; width?: number; height?: number}[];
};

const json = async (url: string) => {
  /* FX-2660：图标补拉是可选增强，不许因为接口无响应把编译/预览卡在进度 0%；
     6 秒超时后走原 glyph 兜底。 */
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, 6000) : null;
  try {
    const res = await fetch(url, {
      headers: {Accept: 'application/json'},
      ...(controller ? {signal: controller.signal} : null),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Record<string, any>;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export async function fetchIconManifest(): Promise<{sources: {id: string; label: string; license?: string; count?: number}[]; total: number}> {
  const body = await json(`${API_BASE}/api/editor/icon-library?for=editor&manifest=1`);
  return {
    total: Number(body.total) || 0,
    sources: Array.isArray(body.sources) ? body.sources : [],
  };
}

export async function fetchIconPage(options: {source?: string; q?: string; offset?: number; limit?: number}): Promise<{
  total: number;
  hasMore: boolean;
  icons: LibraryIcon[];
}> {
  /* FX-2209：RN 的 URLSearchParams 不支持 set() —— 手拼，避免运行时直接抛错。 */
  const params = [
    'for=editor',
    options.source ? `source=${encodeURIComponent(options.source)}` : '',
    options.q ? `q=${encodeURIComponent(options.q)}` : '',
    `offset=${encodeURIComponent(String(options.offset || 0))}`,
    `limit=${encodeURIComponent(String(options.limit || 120))}`,
  ]
    .filter(Boolean)
    .join('&');
  const body = await json(`${API_BASE}/api/editor/icon-library?${params.toString()}`);
  const icons = (Array.isArray(body.icons) ? body.icons : [])
    .filter((item: any) => item && item.id && item.paint && Array.isArray(item.paint.paths))
    .map((item: any) => ({
      id: String(item.id),
      label: String(item.label || item.zh || item.name || item.id),
      name: String(item.name || ''),
      zh: String(item.zh || ''),
      group: String(item.group || ''),
      source: String(item.source || ''),
      paint: item.paint as IconPaint,
    }));
  return {total: Number(body.total) || 0, hasMore: body.hasMore === true, icons};
}

export async function fetchIconsByIds(ids: string[]): Promise<LibraryIcon[]> {
  const wanted = [...new Set(ids.map(String).filter(Boolean))].slice(0, 200);
  if (!wanted.length) return [];
  const body = await json(`${API_BASE}/api/editor/icon-library?for=editor&ids=${encodeURIComponent(wanted.join(','))}`);
  return (Array.isArray(body.icons) ? body.icons : [])
    .filter((item: any) => item && item.id && item.paint && Array.isArray(item.paint.paths))
    .map((item: any) => ({
      id: String(item.id),
      label: String(item.label || item.zh || item.name || item.id),
      name: String(item.name || ''),
      zh: String(item.zh || ''),
      group: String(item.group || ''),
      source: String(item.source || ''),
      paint: item.paint as IconPaint,
    }));
}

/** FX-2682：按元素关键词取「智能推荐」图标（与网页 `fetchIconRecommendations` 同一条 recommend 接口）。 */
export async function fetchRecommendedIcons(tokens: string[], limit = 8): Promise<LibraryIcon[]> {
  const clean = [...new Set((Array.isArray(tokens) ? tokens : []).map(token => String(token || '').trim().toLowerCase()).filter(Boolean))].slice(0, 12);
  if (!clean.length) return [];
  const params = [
    'for=editor',
    `recommend=${encodeURIComponent(clean.join(','))}`,
    `limit=${encodeURIComponent(String(Math.max(1, Math.min(30, limit))))}`,
  ].join('&');
  const body = await json(`${API_BASE}/api/editor/icon-library?${params}`);
  return (Array.isArray(body.icons) ? body.icons : [])
    .filter((item: any) => item && item.id && item.paint)
    .map((item: any) => ({
      id: String(item.id),
      label: String(item.label || item.zh || item.name || item.id),
      name: String(item.name || ''),
      zh: String(item.zh || ''),
      group: String(item.group || ''),
      source: String(item.source || ''),
      paint: item.paint as IconPaint,
    }));
}

export async function fetchOfficialIconsPage(options: {screen?: number; q?: string; limit?: number; offset?: number} = {}): Promise<{items: OfficialIcon[]; total: number; hasMore: boolean}> {
  const params = [
    'for=editor',
    `limit=${encodeURIComponent(String(options.limit || 200))}`,
    options.screen ? `screen=${encodeURIComponent(String(options.screen))}` : '',
    `offset=${encodeURIComponent(String(Math.max(0, Number(options.offset) || 0)))}`,
    options.q ? `q=${encodeURIComponent(options.q)}` : '',
  ]
    .filter(Boolean)
    .join('&');
  const body = await json(`${API_BASE}/api/editor/official-icons?${params.toString()}`);
  const items = (Array.isArray(body.assets) ? body.assets : [])
    .filter((item: any) => item && item.id && Array.isArray(item.frames) && item.frames.length && item.frames[0]?.file)
    .map((item: any) => ({
      id: String(item.id),
      key: String(item.key || ''),
      category: String(item.category || ''),
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      frames: item.frames.map((frame: any) => ({file: String(frame.file), width: Number(frame.width) || 0, height: Number(frame.height) || 0})),
    }));
  const total = Math.max(0, Number(body.total) || items.length);
  const offset = Math.max(0, Number(options.offset) || 0);
  return {items, total, hasMore: offset + (Array.isArray(body.assets) ? body.assets.length : 0) < total};
}

export async function fetchOfficialIcons(options: {screen?: number; q?: string; limit?: number; offset?: number} = {}): Promise<OfficialIcon[]> {
  const page = await fetchOfficialIconsPage(options);
  return page.items;
}

/** 官方图标帧的站内路径（与网页 assetLibraryFileUrl 同一条）。 */
export function officialIconPath(asset: OfficialIcon, index = 0): string {
  const file = asset.frames[index]?.file || asset.frames[0]?.file || '';
  return `/api/editor/asset-library/file?id=${encodeURIComponent(asset.id)}&file=${encodeURIComponent(file)}&for=editor`;
}

/** 官方图标帧的 PNG 绝对地址（仅网页/兼容用；App 取字节必须走带 Bearer 的通道）。 */
export function officialIconUrl(asset: OfficialIcon, index = 0): string {
  return `${API_BASE}${officialIconPath(asset, index)}`;
}

export async function fetchOfficialIconBytes(asset: OfficialIcon, index = 0): Promise<Uint8Array> {
  /* FX-2663：`/api/editor/asset-library/file?...&for=editor` 要求登录（member）。
     以前这里裸 `fetch` 不带 Authorization ⇒ 公网/App 永远 401，点官方图标没反应、缩略图全空白。 */
  const res = await accountGetBytes(officialIconPath(asset, index));
  if (!res.ok || !res.bytes?.length) throw new Error(res.message || '图标下载失败');
  return res.bytes;
}

/* FX-2663：官方图标缩略图也走带 Bearer 的通道（RN <Image> 不能带 Authorization 头）。
   先落盘缓存成 file://（accountGetImageUri），再交给 <Image>；并发限制 8，避免一屏 500 张同时请求。 */
const officialIconDisplayCache = new Map<string, Promise<string>>();
let officialIconActive = 0;
const officialIconQueue: Array<() => void> = [];
const OFFICIAL_ICON_CONCURRENCY = 8;

function runOfficialIconJob<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      officialIconActive += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          officialIconActive = Math.max(0, officialIconActive - 1);
          const next = officialIconQueue.shift();
          if (next) next();
        });
    };
    if (officialIconActive < OFFICIAL_ICON_CONCURRENCY) start();
    else officialIconQueue.push(start);
  });
}

export function officialIconDisplayUri(asset: OfficialIcon, index = 0): Promise<string> {
  const path = officialIconPath(asset, index);
  let job = officialIconDisplayCache.get(path);
  if (!job) {
    job = runOfficialIconJob(() => accountGetImageUri(path));
    officialIconDisplayCache.set(path, job);
    job.catch(() => { officialIconDisplayCache.delete(path); });
  }
  return job;
}
