import {kv} from './kv';

/**
 * 本机「已缓存表盘」的元数据（2026-12-14 / 2026-12-16 收口）。
 *
 * 缓存文件只按作品 id 落在 `files.ts` 的私有目录里（`<id>.bin`）；这里记：
 *   id → 名字 / 封面 / 机型 / 时间。离线中心只读这份索引，并会从草稿索引补名。
 * 注意：`未命名表盘` / `本地表盘` 这类占位名绝不写成正式名字——宁可留空让上层补，
 * 也不能把占位名固化下来（站长反馈离线内容全是「未命名表盘/本地表盘」就是这么来的）。
 */
export type LibraryEntry = {
  id: string;
  name: string;
  coverUrl?: string;
  targetId?: string;
  /** 最近一次写入时间。 */
  at: number;
};

const KEY = 'library:installed';
const MAX = 200;

const PLACEHOLDER_NAMES = new Set(['', '未命名', '未命名表盘', '本地表盘', '表盘', '我的表盘']);

/** 返回可展示的真实名字；占位名 / 空串一律返回空串。 */
export function realPackageName(value: unknown): string {
  const name = String(value ?? '').trim();
  if (!name) return '';
  if (PLACEHOLDER_NAMES.has(name)) return '';
  return name;
}

export async function readLibrary(): Promise<LibraryEntry[]> {
  const list = await kv.get<LibraryEntry[]>(KEY);
  return Array.isArray(list) ? list.filter(x => x && typeof x.id === 'string') : [];
}

/** 记下（或更新）一款已缓存表盘的名字 / 封面。 */
export async function rememberPackage(entry: {
  id: string;
  name?: string;
  coverUrl?: string;
  targetId?: string;
}): Promise<void> {
  if (!entry.id) return;
  const list = await readLibrary();
  const prev = list.find(x => x.id === entry.id);
  const name = realPackageName(entry.name) || realPackageName(prev?.name);
  const coverUrl = String(entry.coverUrl || '').trim() || prev?.coverUrl;
  const next: LibraryEntry = {
    id: entry.id,
    name,
    ...(coverUrl ? {coverUrl} : null),
    targetId: entry.targetId || prev?.targetId,
    at: Date.now(),
  };
  await kv.set(KEY, [next, ...list.filter(x => x.id !== entry.id)].slice(0, MAX));
}

/** 删掉缓存后同步清掉索引（列表里不再留着一条点不开的名字）。 */
export async function forgetPackage(id: string): Promise<void> {
  if (!id) return;
  const list = await readLibrary();
  if (!list.some(x => x.id === id)) return;
  await kv.set(KEY, list.filter(x => x.id !== id));
}

/** 清空全部离线包索引（离线中心「清空离线内容」/ 设置页清缓存共用）。 */
export async function clearLibrary(): Promise<void> {
  await kv.remove(KEY);
}
