import {kv} from './kv';

/**
 * 本机「已缓存表盘」的元数据（2026-12-14）。
 *
 * 为什么需要：缓存文件只按作品 id 落在 `files.ts` 的私有目录里（`<id>.bin`），
 * 离线中心以前只能把 id 当标题显示 —— 站长看到的「已缓存表盘不显示名字、不显示封面」就是这么来的。
 *
 * 现在安装/下载落盘时顺手记一条（id → 名字 / 封面 / 机型），离线中心直接读这份索引：
 *   · 老用户以前缓存的包没有这条记录 ⇒ 离线中心用目录接口补一次，补不到就标「本地表盘」；
 *   · 只追加/覆盖同一条，永不整表膨胀（上限 200 条，超出丢最旧）。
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
  const name = String(entry.name || '').trim() || prev?.name || '';
  const next: LibraryEntry = {
    id: entry.id,
    name,
    coverUrl: entry.coverUrl || prev?.coverUrl,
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
