/**
 * proProject.ts — 完整模式工程的持久化（设计 + 原始包条目）
 *
 * 为什么单独一个键：完整模式要保住「导入的原始包字节」（这是导入→不改→导出字节一致的唯一前提）。
 *
 * ## FX-2237bc（2026-12-13）: 原始包条目改成**本机文件**，不再塞进 AsyncStorage
 *
 * 站长：「点编辑器（完整/简易）闪一下就闪退，诊断页空空」。
 * 根因链：`kv.set('editor-pro:project:<id>', {…entries: base64 整包…})` 会把整包
 * （base64 后二三十 MB，还要乘以 2 因为 JS 字符串是 UTF-16）写进**一条** AsyncStorage；
 * 打开编辑器时 `JSON.parse` 这么长的串，Hermes 直接 **OOM abort** —— 原生崩溃，
 * JS 层一条日志都留不下，正好对得上现象（崩在 `editorpro:mount` 与 `project-ok` 之间）。
 *
 * 现在：
 *   · 条目字节写成 `Documents/pyyl-projects/<id>/entry-<i>.bin`（可流式读写，不占 JS 堆）；
 *   · KV 只存小的元数据（路径 / 大小 / 设计 / config 的 touched）；
 *   · 设计里的 `data:image/...` 先落成本机文件（`materialize`），元数据也只有几 KB；
 *   · **老格式（整包 base64 在 KV 里）一律不读、直接删除** —— 那种行读一次就可能把进程杀掉。
 */
import RNFS from 'react-native-fs';
import {kv} from './kv';
import {decodeBase64, encodeBase64} from './base64';
import {materializeDesignAssets} from './materialize';
import {mark} from '../../app/breadcrumb';
import type {EditorProject, ProjectEntry} from '../../editor-core';

/** v2：小元数据（设计 + 条目路径）。 */
const V2_KEY = 'editor-pro:p2:';
/** v1：老的「整包 base64 塞 KV」——只删不读。 */
const LEGACY_KEY = 'editor-pro:project:';

const dirFor = (id: string) => `${RNFS.DocumentDirectoryPath}/pyyl-projects/${encodeURIComponent(id)}`;
const metaFileFor = (id: string) => `${dirFor(id)}/meta.json`;
const META_FILE_MAX_CHARS = 16_000_000;

/** 2026-12-16：meta.json 是工程真源；KV 只做兼容/快速回退。 */
async function writeMetaFile(id: string, meta: StoredProjectMeta): Promise<boolean> {
  try {
    if (!RNFS || typeof RNFS.exists !== 'function' || typeof RNFS.mkdir !== 'function' || typeof RNFS.writeFile !== 'function') return false;
    const dir = dirFor(id);
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    const raw = JSON.stringify(meta);
    if (!raw || raw.length > META_FILE_MAX_CHARS) return false;
    await RNFS.writeFile(metaFileFor(id), raw, 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function readMetaFile(id: string): Promise<StoredProjectMeta | null> {
  try {
    if (!RNFS || typeof RNFS.exists !== 'function' || typeof RNFS.readFile !== 'function') return null;
    const path = metaFileFor(id);
    if (!(await RNFS.exists(path))) return null;
    const raw = await RNFS.readFile(path, 'utf8');
    if (!raw || raw.length > META_FILE_MAX_CHARS) return null;
    const meta = JSON.parse(raw) as StoredProjectMeta;
    return meta && meta.version === 2 && meta.design && typeof meta.design === 'object' ? meta : null;
  } catch {
    return null;
  }
}

export type StoredProjectMeta = {
  version: 2;
  name: string;
  manifest: Record<string, any> | null;
  resolutionDir: string;
  configs: {path: string; touched: [string, string | null][]}[];
  configDirty: boolean;
  designDirty: boolean;
  design: Record<string, any>;
  entries: {path: string; file: string; size: number}[];
};

/** 元数据上限（1.5M 字符）：超过就说明不是 v2 该有的体量，宁可当没有也不冒险 parse。 */
const META_MAX_CHARS = 1_500_000;

export async function saveProProject(id: string, project: EditorProject): Promise<void> {
  const dir = dirFor(id);
  const files: StoredProjectMeta['entries'] = [];
  try {
    if (!(await RNFS.exists(dir))) await RNFS.mkdir(dir);
    for (let i = 0; i < project.entries.length; i++) {
      const entry = project.entries[i];
      const file = `${dir}/entry-${i}.bin`;
      /* 已经写过且大小一致就跳过（每次保存不必重写几十 MB 的原始包）。 */
      try {
        const info = await RNFS.stat(file);
        if (Number(info.size) === entry.data.length) {
          files.push({path: entry.path, file, size: entry.data.length});
          continue;
        }
      } catch {
        /* 文件不存在：往下写 */
      }
      await RNFS.writeFile(file, encodeBase64(entry.data), 'base64');
      files.push({path: entry.path, file, size: entry.data.length});
    }
  } catch {
    /* 条目落盘失败：仍然把设计存下来（编辑器可用，只是导出时缺原始包） */
  }
  let design: Record<string, any> = project.design as Record<string, any>;
  try {
    design = (await materializeDesignAssets(design)) as Record<string, any>;
  } catch {
    /* 落盘失败就用原设计 */
  }
  const meta: StoredProjectMeta = {
    version: 2,
    name: project.name,
    manifest: project.manifest ?? null,
    resolutionDir: project.resolutionDir ?? '',
    configs: [...project.configs.values()].map(doc => ({path: doc.path, touched: [...doc.touched.entries()]})),
    configDirty: Boolean(project.configDirty),
    designDirty: Boolean(project.designDirty),
    design,
    entries: files,
  };
  /* 先落本机 meta.json（不受 AsyncStorage 单条大小限制）；KV 再写一份兼容老版本。 */
  const fileOk = await writeMetaFile(id, meta);
  const ok = await kv.setBounded(V2_KEY + id, meta, META_MAX_CHARS);
  if (!ok) {
    /* 元数据都超了：说明设计里还扛着巨图 —— 只留设计本身，条目放弃。 */
    await kv.setBounded(V2_KEY + id, {...meta, entries: []}, META_MAX_CHARS);
  }
  if (!fileOk && !ok) mark('pro:save:failed');
  /* 老的巨行：不解析，直接删（一直留着只会在别的版本里再害一次）。 */
  await kv.remove(LEGACY_KEY + id);
}

export async function loadStoredProject(id: string): Promise<{
  name: string;
  design: Record<string, any>;
  manifest: Record<string, any> | null;
  resolutionDir: string;
  entries: ProjectEntry[];
  configs: {path: string; touched: [string, string | null][]}[];
  configDirty: boolean;
  designDirty: boolean;
} | null> {
  let meta = await readMetaFile(id);
  if (meta) mark('pro:read:file');
  if (!meta) meta = (await kv.getBounded<StoredProjectMeta>(V2_KEY + id, META_MAX_CHARS)).value;
  if (!meta) {
    /* 没有 v2：可能就是老格式的巨行。不读、删掉，让上层退回「只有设计」的草稿。 */
    await kv.remove(LEGACY_KEY + id);
    mark('pro:read:no-v2');
    return null;
  }
  const entries: ProjectEntry[] = [];
  for (const item of Array.isArray(meta.entries) ? meta.entries : []) {
    try {
      const b64 = await RNFS.readFile(item.file, 'base64');
      if (b64) entries.push({path: item.path, data: decodeBase64(b64)});
    } catch {
      /* 单个条目读不出来就跳过（不能因此打不开工程） */
    }
  }
  return {
    name: meta.name,
    design: meta.design ?? {},
    manifest: meta.manifest ?? null,
    resolutionDir: meta.resolutionDir ?? '',
    entries,
    configs: Array.isArray(meta.configs) ? meta.configs : [],
    configDirty: Boolean(meta.configDirty),
    designDirty: Boolean(meta.designDirty),
  };
}

export async function removeProProject(id: string): Promise<void> {
  await kv.remove(V2_KEY + id);
  await kv.remove(LEGACY_KEY + id);
  try {
    const dir = dirFor(id);
    if (await RNFS.exists(dir)) await RNFS.unlink(dir);
  } catch {
    /* 忽略 */
  }
}
