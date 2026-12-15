/**
 * cachePolicy.ts — 离线缓存上限执行器（2026-12-15）
 *
 * 设置页的上限以前只做展示（「本期不自动删」）。现在真执行：
 *   · 读取 `settings:cacheLimitMb`（默认 300MB，范围 50–2000）；
 *   · 超过上限时按最旧优先删（library 的 at，其次文件 mtime）；
 *   · 刚安装/刚下载的那一款（keepId）与 keepIds 永不删；
 *   · 同时清掉 library 索引，离线中心不会再留一条点不开的名字。
 *
 * 不删草稿/工程/字体，只清 `packages/` 下的已编译 BIN 缓存。
 */
import {kv} from './kv';
import {files} from './files';
import {readLibrary, forgetPackage} from './library';

export const CACHE_LIMIT_KEY = 'settings:cacheLimitMb';
export const DEFAULT_CACHE_LIMIT_MB = 300;

export async function getCacheLimitMb(): Promise<number> {
  const saved = await kv.get<number>(CACHE_LIMIT_KEY).catch(() => null);
  const n = Number(saved);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CACHE_LIMIT_MB;
  return Math.max(50, Math.min(2000, Math.round(n)));
}

export async function enforceCacheLimit(
  limitMb?: number,
  options: {keepId?: string; keepIds?: string[]} = {},
): Promise<{removed: string[]; before: number; after: number; limitMb: number}> {
  const limit = Math.max(50, Math.min(2000, Math.round(Number(limitMb) || (await getCacheLimitMb()))));
  const limitBytes = limit * 1024 * 1024;
  const packs = await files.listPackages();
  const total = packs.reduce((sum, item) => sum + item.bytes, 0);
  if (total <= limitBytes || !packs.length) {
    return {removed: [], before: total, after: total, limitMb: limit};
  }
  const lib = await readLibrary();
  const atOf = new Map(lib.map(entry => [entry.id, Number(entry.at) || 0]));
  const keep = new Set([...(options.keepIds || []), ...(options.keepId ? [options.keepId] : [])].map(String));
  const ordered = packs.slice().sort((a, b) => (atOf.get(a.id) || 0) - (atOf.get(b.id) || 0));
  const removed: string[] = [];
  let after = total;
  for (const item of ordered) {
    if (after <= limitBytes) break;
    if (keep.has(item.id)) continue;
    await files.removePackage(item.id).catch(() => {});
    await forgetPackage(item.id).catch(() => {});
    removed.push(item.id);
    after -= item.bytes;
  }
  return {removed, before: total, after: Math.max(0, after), limitMb: limit};
}
