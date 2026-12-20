/**
 * proProject.ts — 完整模式工程的持久化（设计 + 原始包条目）
 *
 * FX-2237bc：条目字节写成 `Documents/pyyl-projects/<id>/entry-<i>.bin`，
 * KV 只存小的元数据（路径 / 大小 / 设计 / config 的 touched）。
 *
 * 05 轮：改为**整目录原子换名**（staging 写完回读校验 → 备份旧目录 → 换名），
 * 写满/写失败显错抛回，旧工程完整保留；元数据记录 origin（import/remix/made...）。
 */
import RNFS from 'react-native-fs';
import {kv} from './kv';
import {decodeBase64, encodeBase64} from './base64';
import {materializeDesignAssets} from './materialize';
import {mark} from '../../app/breadcrumb';
import {atomicWriteDirectory} from './atomicFile.mjs';
import type {EditorProject, ProjectEntry} from '../../editor-core';

/** v2：小元数据（设计 + 条目路径）。 */
const V2_KEY = 'editor-pro:p2:';
/** v1：老的「整包 base64 塞 KV」——只删不读。 */
const LEGACY_KEY = 'editor-pro:project:';

const baseDir = () => `${RNFS.DocumentDirectoryPath}/pyyl-projects`;
const dirFor = (id: string) => `${baseDir()}/${encodeURIComponent(id)}`;
const metaFileFor = (id: string) => `${dirFor(id)}/meta.json`;
const META_FILE_MAX_CHARS = 16_000_000;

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
  origin?: string;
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

const proIo = () => ({
  exists: (p: string) => RNFS.exists(p),
  mkdir: (p: string) => RNFS.mkdir(p),
  writeFile: (p: string, text: string, encoding: string) => RNFS.writeFile(p, text, encoding as any),
  readFile: (p: string, encoding: string) => RNFS.readFile(p, encoding as any),
  moveFile: (from: string, to: string) => RNFS.moveFile(from, to),
  unlink: (p: string) => RNFS.unlink(p),
});

export async function saveProProject(id: string, project: EditorProject): Promise<void> {
  if (!project || !Array.isArray(project.entries)) {
    throw Object.assign(new Error('完整工程缺 entries，拒绝保存'), {code: 'WRITE_INVALID'});
  }
  let design: Record<string, any> = project.design as Record<string, any>;
  try {
    design = (await materializeDesignAssets(design)) as Record<string, any>;
  } catch {
    /* 落盘失败就用原设计（条目仍须原子写成功） */
  }
  const dir = dirFor(id);
  const files: {path: string; text: string; encoding: string}[] = [];
  const entries: StoredProjectMeta['entries'] = [];
  for (let i = 0; i < project.entries.length; i += 1) {
    const entry = project.entries[i];
    const file = `${dir}/entry-${i}.bin`;
    files.push({path: `entry-${i}.bin`, text: encodeBase64(entry.data), encoding: 'base64'});
    entries.push({path: entry.path, file, size: entry.data.length});
  }
  const meta: StoredProjectMeta = {
    version: 2,
    name: project.name,
    origin: String((project.design as any)?.origin || ''),
    manifest: project.manifest ?? null,
    resolutionDir: project.resolutionDir ?? '',
    configs: [...project.configs.values()].map(doc => ({path: doc.path, touched: [...doc.touched.entries()]})),
    configDirty: Boolean(project.configDirty),
    designDirty: Boolean(project.designDirty),
    design,
    entries,
  };
  const raw = JSON.stringify(meta);
  if (!raw || raw.length > META_FILE_MAX_CHARS) {
    throw Object.assign(new Error(`完整工程元数据 ${raw?.length || 0} 字符超过上限；原存档未改动`), {code: 'WRITE_TOO_LARGE'});
  }
  if (!(await RNFS.exists(baseDir()))) await RNFS.mkdir(baseDir());
  files.push({path: 'meta.json', text: raw, encoding: 'utf8'});
  /* 先验证+全量写 staging 并回读，再换名；失败抛 WRITE_ / DISK_FULL，旧目录原样保留。 */
  await atomicWriteDirectory(dir, files, proIo());
  /* KV 仅兼容旧版本读取，不是真源：失败不覆盖/不抛（文件已原子落盘）。 */
  try {
    const ok = await kv.setBounded(V2_KEY + id, meta, META_MAX_CHARS);
    if (!ok) mark('pro:save:kv-too-big');
  } catch {
    mark('pro:save:kv-failed');
  }
  await kv.remove(LEGACY_KEY + id).catch(() => {});
}

export async function loadStoredProject(id: string): Promise<{
  name: string;
  design: Record<string, any>;
  manifest: Record<string, any> | null;
  resolutionDir: string;
  origin: string;
  entries: ProjectEntry[];
  configs: {path: string; touched: [string, string | null][]}[];
  configDirty: boolean;
  designDirty: boolean;
} | null> {
  let meta = await readMetaFile(id);
  if (meta) mark('pro:read:file');
  if (!meta) meta = (await kv.getBounded<StoredProjectMeta>(V2_KEY + id, META_MAX_CHARS)).value;
  if (!meta) {
    await kv.remove(LEGACY_KEY + id);
    mark('pro:read:no-v2');
    return null;
  }
  /* FX-2659：条目原始字节分 12 路并发读回，冷启动打开完整工程不再逐条等 RNFS 桥。 */
  const metaEntries = Array.isArray(meta.entries) ? meta.entries : [];
  const loaded: (ProjectEntry | null)[] = new Array(metaEntries.length).fill(null);
  let cursor = 0;
  const worker = async () => {
    while (cursor < metaEntries.length) {
      const i = cursor;
      cursor += 1;
      const item = metaEntries[i];
      try {
        const b64 = await RNFS.readFile(item.file, 'base64');
        if (b64) loaded[i] = {path: item.path, data: decodeBase64(b64)};
      } catch {
        /* 单个条目读不出来就跳过（不能因此打不开工程） */
      }
    }
  };
  await Promise.all(Array.from({length: Math.min(12, metaEntries.length)}, worker));
  const entries: ProjectEntry[] = loaded.filter((item): item is ProjectEntry => Boolean(item));
  return {
    name: meta.name,
    design: meta.design ?? {},
    manifest: meta.manifest ?? null,
    resolutionDir: meta.resolutionDir ?? '',
    origin: String(meta.origin || (meta.design as any)?.origin || ''),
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