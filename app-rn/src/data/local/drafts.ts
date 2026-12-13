import {kv} from './kv';
import {materializeDesignAssets} from './materialize';
import {mark} from '../../app/breadcrumb';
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
const LEGACY_SKIP_KEY = 'drafts:legacy:skip';
const INDEX_KEY = 'drafts:index';
const draftKey = (id: string) => `draft:${id}`;
/**
 * FX-2237bc：单份草稿的读取上限（16M 字符）。
 * 旧版把整份设计（含官方字模帧 / 背景 base64）塞成一条记录，几十 MB 的串交给 Hermes
 * 做 `JSON.parse` 会直接 OOM abort（进程被杀、JS 层零日志）—— 宁可说「这份太大，
 * 请重新导入一次」，也绝不把进程读崩。
 */
const DRAFT_MAX_CHARS = 16_000_000;

/** 上一次 getDraft 是不是因为「太大」被拒（编辑器用来说人话，而不是开成空白）。 */
let tooBigId = '';

type DraftMeta = Pick<Draft, 'id' | 'name' | 'targetId' | 'updatedAt' | 'editorMode' | 'wizardStep'> & {
  /** 元素数量（列表直接显示，不必读整份设计）。 */
  elements?: number;
  /** 封面（官方导入时保存的本地文件 / 小图）。 */
  coverUri?: string;
  /** FX-2237bc：这份是旧版存法且太大，读不出来（列表里提示重新导入）。 */
  tooBig?: boolean;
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
    /* FX-2237bc：先看长度，**超过上限绝不 parse**（旧的整表经常几十 MB，
       `JSON.parse` 会把 Hermes 读崩）。跳过一次之后记住，不再每次进页面都试。 */
    if (await kv.get<number | string>(LEGACY_SKIP_KEY)) return;
    const raw = await kv.raw(LEGACY_KEY);
    if (!raw) return;
    if (raw.length > DRAFT_MAX_CHARS) {
      await kv.set(LEGACY_SKIP_KEY, raw.length);
      return;
    }
    const legacy = ((): Draft[] | null => {
      try {
        return JSON.parse(raw) as Draft[];
      } catch {
        return null;
      }
    })();
    if (!Array.isArray(legacy) || !legacy.length) return;
    const index: DraftMeta[] = [];
    for (const draft of legacy) {
      if (!draft || typeof draft.id !== 'string') continue;
      /* 单份也可能超限：那种存进去也读不回来，跳过并在索引里标出来。 */
      const light = await materializeDesignAssets(draft.design).catch(() => draft.design);
      const next = {...draft, design: light};
      const ok = await kv.setBounded(draftKey(draft.id), next, DRAFT_MAX_CHARS);
      index.push({...metaOf(next), ...(ok ? null : {tooBig: true})});
    }
    await writeIndex(index.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
    /* 迁移成功后删掉旧整表（失败也无所谓，下次会再迁一次）。 */
    await kv.remove(LEGACY_KEY);
  } catch {
    /* 读不出来（例如老整表已经超过安卓单条上限）：记一笔，之后不再试。
       旧的 `drafts` 键保持原样，不删。 */
    await kv.set(LEGACY_SKIP_KEY, 'error').catch(() => {});
  }
}

export async function readDrafts(): Promise<Draft[]> {
  await migrateLegacy();
  const index = await readIndex();
  if (!index.length) return [];
  const rows = await Promise.all(
    index.map(item => kv.getBounded<Draft>(draftKey(item.id), DRAFT_MAX_CHARS).then(read => read.value).catch(() => null)),
  );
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
  /* FX-2237bc：入库前先把大图落成本机文件，草稿行永远只有几 KB 路径。
     写不进去（超大）就退化成「只写索引」，至少列表还在。 */
  let light: Draft = draft;
  try {
    const materialized = await materializeDesignAssets(draft.design);
    light = {...draft, design: materialized};
  } catch {
    light = draft;
  }
  const ok = await kv.setBounded(draftKey(light.id), light, DRAFT_MAX_CHARS);
  const index = (await readIndex()).filter(item => item.id !== light.id);
  index.unshift({...metaOf(light), ...(ok ? null : {tooBig: true})});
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
  tooBigId = '';
  const read = await kv.getBounded<Draft>(draftKey(id), DRAFT_MAX_CHARS);
  if (read.tooBig) {
    /* FX-2237bc：旧版把整份设计塞成一条几十 MB 的记录 —— 不 parse（会让 Hermes OOM），
       让编辑器明确告诉用户「这份太大，请重新导入」。 */
    tooBigId = id;
    mark(`draft:too-big:${Math.round(read.size / 1024)}k`);
    return null;
  }
  const one = read.value;
  if (!one || !one.id) return null;
  /* FX-2237ba：老草稿里可能还塞着几十 MB 的 base64（背景 / 字模帧 / 槽图标）。
     读出来先落成本机文件，再交给编辑器 —— 否则一进编辑器就 OOM 闪退。 */
  try {
    const light = await materializeDesignAssets(one.design);
    if (light !== one.design) {
      const next = {...one, design: light};
      void saveDraft(next).catch(() => {});
      return next;
    }
  } catch {
    /* 落盘失败就按原样打开（至少不阻止进入编辑器） */
  }
  return one;
}

/** 上一次 getDraft 是否因为「太大」被拒；取一次就清掉（编辑器用来出人话提示）。 */
export function takeDraftTooBig(): boolean {
  const hit = Boolean(tooBigId);
  tooBigId = '';
  return hit;
}

export type {DraftMeta};
