/**
 * publishedLinks.ts — FX-2688 已发布 App 投稿与本机草稿的对应关系（只在本机）。
 *
 * 发布成功时记下 workKey → draftId；「我的表盘 / 我的投稿」点「改稿重提」时
 * 优先打开这份草稿并带着 workKey 进编辑器（发布时走同一 key 覆盖 + 重新审核）。
 * 找不到关联草稿时页面会让作者从本机草稿里挑一份。
 */
import {kv} from '../../data/local/kv';

const KEY = 'app:published-links';

async function readMap(): Promise<Record<string, string>> {
  const raw = await kv.get<Record<string, string>>(KEY).catch(() => null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export async function linkPublishedDraft(workKey: string, draftId: string): Promise<void> {
  const w = String(workKey || '').trim();
  const d = String(draftId || '').trim();
  if (!w || !d) return;
  const map = await readMap();
  map[w] = d;
  await kv.set(KEY, map).catch(() => {});
}

export async function draftIdForPublishedWork(workKey: string): Promise<string> {
  const w = String(workKey || '').trim();
  if (!w) return '';
  const map = await readMap();
  return String(map[w] || '').trim();
}

/** 反向查草稿对应的投稿 key（复用同一张本机映射表，不新增存储键）。 */
export async function publishedWorkForDraft(draftId: string): Promise<string> {
  const d = String(draftId || '').trim();
  if (!d) return '';
  const map = await readMap();
  for (const [workKey, linkedDraftId] of Object.entries(map)) {
    if (String(linkedDraftId || '').trim() === d) return String(workKey || '').trim();
  }
  return '';
}

export async function unlinkPublishedWork(workKey: string): Promise<void> {
  const w = String(workKey || '').trim();
  if (!w) return;
  const map = await readMap();
  if (!(w in map)) return;
  delete map[w];
  await kv.set(KEY, map).catch(() => {});
}
