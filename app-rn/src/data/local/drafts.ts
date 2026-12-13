import {kv} from './kv';
import type {Draft} from '../../domain/types';

/**
 * 草稿存储（FX-2237ay 重构）
 *
 * 以前所有草稿塞在一个 key（`drafts`）里：每次自动保存都要**读出整表 + 序列化整表 + 写回整表**。
 * 导入过官方表盘后，一份草稿就带几 MB 的 base64（背景 / 官方字模帧 / 控件槽图标），
 * 几份叠在一起就变成几十 MB 的单条记录 —— 安卓 AsyncStorage 单条有 ~2MB 的窗口限制，
 * 读写会卡到十几秒甚至直接崩（站长：「点编辑器马上闪退 / 卡死」）。
 *
 * 现在：
 *   · 每份草稿一个 key：`draft:<id>`（单条不会再膨胀到几十 MB）；
 *   · 另存一份轻量索引 `drafts:index`（只放列表要用的元数据）；
 *   · 保存 = 只写这一份 + 更新索引；读取单份 = 只读一个 key。
 *   · 老数据第一次访问时自动拆分迁移（旧的 `drafts` 整表读一次后删除）。
 */

const LEGACY_KEY = 'drafts';
const INDEX_KEY = 'drafts:index';
const draftKey = (id: string) => `draft:${id}`;

type DraftMeta = Pick<Draft, 'id' | 'name' | 'targetId' | 'updatedAt' | 'editorMode' | 'wizardStep'> & {
  /** 元素数量（列表直接显示，不必读整份设计）。 */
  elements?: number;
  /** 封面（官方导入时保存的本地文件 / 小图）。 */
  coverUri?: string;
};

let migrated = false;

function metaOf(draft: Draft): DraftMeta {
  const design = draft.design as unknown as {layers?: unknown[]; components?: unknown[]; coverUri?: string} | undefined;
  const elements = Array.isArray(design?.layers)
    ? design?.layers.length ?? 0
    : Array.isArray(design?.components)
      ? design?.components.length ?? 0
      : 0;
  return {
    id: draft.id,
    name: draft.name,
    targetId: draft.targetId,
    updatedAt: draft.updatedAt,
    editorMode: draft.editorMode,
    wizardStep: draft.wizardStep,
    elements,
    ...(typeof design?.coverUri === 'string' ? {coverUri: design.coverUri} : null),
  };
}

async function readIndex(): Promise<DraftMeta[]> {
  const list = await kv.get<DraftMeta[]>(INDEX_KEY);
  return Array.isArray(list) ? list : [];
}

async function writeIndex(list: DraftMeta[]): Promise<void> {
  await kv.set(INDEX_KEY, list);
}

/** 老数据：整表读一次，拆成单份，写索引，然后删掉旧 key。 */
async function migrateLegacy(): Promise<void> {
  if (migrated) return;
  migrated = true;
  try {
    const legacy = await kv.get<Draft[]>(LEGACY_KEY);
    if (!Array.isArray(legacy) || !legacy.length) return;
    const index: DraftMeta[] = [];
    for (const draft of legacy) {
      if (!draft || typeof draft.id !== 'string') continue;
      await kv.set(draftKey(draft.id), draft);
      index.push(metaOf(draft));
    }
    await writeIndex(index.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
    /* 迁移成功后删掉旧整表（失败也无所谓，下次会再迁一次）。 */
    await kv.remove(LEGACY_KEY);
  } catch {
    /* 读不出来（例如老整表已经超过安卓单条上限）：不再重试，避免每次进页面都卡一次。
       旧的 `drafts` 键保持原样，不删。 */
  }
}

export async function readDrafts(): Promise<Draft[]> {
  await migrateLegacy();
  const index = await readIndex();
  if (!index.length) return [];
  const rows = await Promise.all(index.map(item => kv.get<Draft>(draftKey(item.id)).catch(() => null)));
  return rows.filter((item): item is Draft => Boolean(item && item.id));
}

/** 列表页只需要元数据 —— 不再把每份草稿的几 MB 设计读出来。 */
export async function listDrafts(): Promise<DraftMeta[]> {
  await migrateLegacy();
  const index = await readIndex();
  return index.slice().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export async function saveDraft(draft: Draft): Promise<Draft[]> {
  await migrateLegacy();
  await kv.set(draftKey(draft.id), draft);
  const index = (await readIndex()).filter(item => item.id !== draft.id);
  index.unshift(metaOf(draft));
  await writeIndex(index.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
  return [];
}

export async function deleteDraft(id: string): Promise<Draft[]> {
  await migrateLegacy();
  const index = (await readIndex()).filter(item => item.id !== id);
  await writeIndex(index);
  try {
    await kv.remove(draftKey(id));
  } catch {
    /* 忽略 */
  }
  return [];
}

export async function renameDraft(id: string, name: string): Promise<Draft[]> {
  await migrateLegacy();
  const draft = await getDraft(id);
  if (draft) {
    await saveDraft({...draft, name, updatedAt: new Date().toISOString(), design: {...draft.design, name}});
  }
  return [];
}

export async function getDraft(id: string): Promise<Draft | null> {
  await migrateLegacy();
  const one = await kv.get<Draft>(draftKey(id)).catch(() => null);
  return one && one.id ? one : null;
}

export type {DraftMeta};
