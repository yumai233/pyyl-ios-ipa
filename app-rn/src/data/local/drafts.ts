import RNFS from 'react-native-fs';
import {kv} from './kv';
import {materializeDesignAssets} from './materialize';
import {mark} from '../../app/breadcrumb';
import {atomicWriteText} from './atomicFile.mjs';
import type {Draft} from '../../domain/types';

/**
 * 草稿存储（FX-2237ay 重构，2026-12-16 补本机文件兜底）。
 *
 * 以前所有草稿塞在一个 key（`drafts`）里：每次自动保存都要**读出整表 + 序列化整表 + 写回整表**。
 * 导入过官方表盘后，一份草稿就带几 MB 的 base64（背景 / 官方字模 / 控件槽图标）。
 *
 * 现在：
 *   · 每份草稿一个 key：`draft:<id>`；
 *   · 另存一份轻量索引 `drafts:index`（只放列表要用的元数据）；
 *   · 保存 = 只写这一条 + 更新索引；读取单条 = 只读一个 key；
 *   · 老数据第一次访问时自动拆分迁移（旧 `drafts` 整表读一次后删除）。
 *
 * 2026-12-16（站长：草稿退出重进变成默认形态）：
 *   Android AsyncStorage 单条记录有大小/游标限制，`setBounded` 在 16M 以内也可能写失败，
 *   以前失败后只把索引标 tooBig、正文没写进去；下次打开读不到正文 → 退回空白默认稿，
 *   离开时又把默认稿写回索引，看起来就像「草稿被重置成默认」。
 *   现在 KV 写失败时把整份草稿写到 `Documents/pyyl-drafts/<id>.json`，索引标 fileBackup；
 *   读取优先用文件，保证退出重进后仍是用户那一份。
 */
const LEGACY_KEY = 'drafts';
const LEGACY_SKIP_KEY = 'drafts:legacy:skip';
const INDEX_KEY = 'drafts:index';
const draftKey = (id: string) => `draft:${id}`;
const DRAFT_DIR = `${RNFS.DocumentDirectoryPath}/pyyl-drafts`;

/**
 * FX-2237bc：单份草稿的读取上限（16M 字符）。
 * 旧版把整份设计（含官方字模帧 / 背景 base64）塞成一条记录，几十 MB 的串交给 Hermes
 * 做 `JSON.parse` 会直接 OOM abort（进程被杀、JS 层零日志）——宁可说「这份太大，
 * 请重新导入一次」，也绝不把进程读崩。
 */
const DRAFT_MAX_CHARS = 16_000_000;
const DRAFT_FILE_MAX_CHARS = 16_000_000;

/**
 * 2026-12-18（站长：装完表盘回到创作中心，找不到刚做的这款）：
 * 创作中心原来只在「页面获得焦点 / 浮层 visible 变化」时重读索引。创作中心浮层是常驻挂载的
 * （CreateOverlay 只切 display），而编辑器是压在上面的另一个页面 —— 回来时既没有重新挂载、
 * 也不一定有 focus 事件，列表就停在打开前的旧快照上。
 *
 * 这里给草稿加一个最轻的变更广播：任何 saveDraft / deleteDraft / renameDraft 成功后通知订阅者，
 * 列表页收到就重读一次索引。不再依赖「页面是否刚好重新聚焦」这种偶然条件。
 */
const draftListeners = new Set<(id: string) => void>();

export function subscribeDrafts(listener: (id: string) => void): () => void {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}

function notifyDrafts(id: string): void {
  for (const listener of [...draftListeners]) {
    try {
      listener(id);
    } catch {
      /* 单个订阅者失败不影响保存结果 */
    }
  }
}

/** 上一轮 getDraft 是不是因为「太大」被拒（编辑器用来说人话，而不是开成空白）。 */
let tooBigId = '';

type DraftMeta = Pick<Draft, 'id' | 'name' | 'targetId' | 'updatedAt' | 'editorMode' | 'wizardStep'> & {
  /** 05 轮：来源（import/remix/made/gallery）随草稿保留，不被重开改写。 */
  origin?: string;
  /** 元素数量（列表直接显示，不必读整份设计）。 */
  elements?: number;
  /** 封面（官方导入时保存的本地文件 / 小图）。 */
  coverUri?: string;
  /** KV 放不下时，正文已经完整落到本机文件；读取时优先读它。 */
  fileBackup?: boolean;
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
    ...(draft.origin || (design as any)?.origin
      ? {origin: String(draft.origin || (design as any)?.origin)}
      : null),
    elements,
    ...(typeof design?.coverUri === 'string' ? {coverUri: design.coverUri} : null),
  };
}

function draftFile(id: string): string {
  return `${DRAFT_DIR}/${encodeURIComponent(id)}.json`;
}

async function ensureDraftDir(): Promise<boolean> {
  try {
    if (!RNFS || typeof RNFS.exists !== 'function' || typeof RNFS.mkdir !== 'function') return false;
    if (!(await RNFS.exists(DRAFT_DIR))) await RNFS.mkdir(DRAFT_DIR);
    return true;
  } catch {
    return false;
  }
}

/** 把整份草稿写到本机文件（KV 单条写失败时的兜底）。
    05 轮：先验证再写临时文件、回读一致后换名；写满/失败抛错，旧草稿文件保持不变。 */
async function writeDraftFile(draft: Draft): Promise<boolean> {
  if (!draft?.id) throw Object.assign(new Error('草稿缺 id，无法写入'), {code: 'WRITE_INVALID'});
  if (typeof RNFS?.writeFile !== 'function') throw Object.assign(new Error('本机存储不可用，无法写入草稿'), {code: 'WRITE_UNAVAILABLE'});
  if (!(await ensureDraftDir())) throw Object.assign(new Error('无法创建草稿目录，原存档未改动'), {code: 'WRITE_FAILED'});
  const raw = JSON.stringify(draft);
  if (!raw) throw Object.assign(new Error('草稿内容为空，原存档未改动'), {code: 'WRITE_INVALID'});
  const io = {
    exists: (p: string) => RNFS.exists(p),
    writeFile: (p: string, text: string, encoding?: string) => RNFS.writeFile(p, text, encoding as any),
    readFile: (p: string, encoding?: string) => RNFS.readFile(p, encoding as any),
    moveFile: (from: string, to: string) => RNFS.moveFile(from, to),
    unlink: (p: string) => RNFS.unlink(p),
  };
  await atomicWriteText(draftFile(draft.id), raw, io, {maxChars: DRAFT_FILE_MAX_CHARS});
  return true;
}

async function readDraftFile(id: string): Promise<Draft | null> {
  try {
    if (!id || !RNFS || typeof RNFS.exists !== 'function' || typeof RNFS.readFile !== 'function') return null;
    const path = draftFile(id);
    if (!(await RNFS.exists(path))) return null;
    try {
      const info = typeof RNFS.stat === 'function' ? await RNFS.stat(path) : null;
      if (info && Number(info.size) > DRAFT_FILE_MAX_CHARS) return null;
    } catch {
      /* stat 失败仍尝试读文件 */
    }
    const raw = await RNFS.readFile(path, 'utf8');
    if (!raw || raw.length > DRAFT_FILE_MAX_CHARS) return null;
    const parsed = JSON.parse(raw) as Draft;
    return parsed && typeof parsed.id === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

async function removeDraftFile(id: string): Promise<void> {
  try {
    if (!id || !RNFS || typeof RNFS.exists !== 'function' || typeof RNFS.unlink !== 'function') return;
    const path = draftFile(id);
    if (await RNFS.exists(path)) await RNFS.unlink(path);
  } catch {
    /* 忽略 */
  }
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
       `JSON.parse` 会把 Hermes 读崩）。跳过一次之后记住，不再每次进页面都尝试。 */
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
      let fileBackup = false;
      if (!ok) fileBackup = await writeDraftFile(next);
      index.push({...metaOf(next), ...(ok ? null : fileBackup ? {fileBackup: true} : {tooBig: true})});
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
     写不进去（超大或 AsyncStorage 单条失败）就落本机文件兜底，至少正文不丢。 */
  let light: Draft = draft;
  try {
    const materialized = await materializeDesignAssets(draft.design);
    light = {...draft, design: materialized};
  } catch {
    light = draft;
  }
  let ok = false;
  try {
    ok = await kv.setBounded(draftKey(light.id), light, DRAFT_MAX_CHARS);
  } catch {
    ok = false;
  }
  /* 05 轮：写失败不再静默标 tooBig 返回成功 —— 本机文件原子写失败直接抛错，
     旧 KV/旧文件/旧索引保持原样，调用方显错。 */
  const fileBackup = ok ? false : await writeDraftFile(light);
  const index = (await readIndex()).filter(item => item.id !== light.id);
  index.unshift({
    ...metaOf(light),
    ...(ok ? null : {fileBackup: true}),
  });
  await writeIndex(index.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
  notifyDrafts(light.id);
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
  await removeDraftFile(id);
  notifyDrafts(id);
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
  const meta = (await readIndex()).find(item => item.id === id);
  let one: Draft | null = meta?.fileBackup ? await readDraftFile(id) : null;
  if (!one) {
    const read = await kv.getBounded<Draft>(draftKey(id), DRAFT_MAX_CHARS);
    if (read.tooBig) {
      one = await readDraftFile(id);
      if (!one) {
        tooBigId = id;
        mark(`draft:too-big:${Math.round(read.size / 1024)}k`);
        return null;
      }
    } else one = read.value;
  }
  if (!one || !one.id) return null;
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

/** 上一轮 getDraft 是否因为「太大」被拒；取一次就清掉（编辑器用来出人话提示）。 */
export function takeDraftTooBig(): boolean {
  const hit = Boolean(tooBigId);
  tooBigId = '';
  return hit;
}

export type {DraftMeta};
