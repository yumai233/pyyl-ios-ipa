/**
 * proProject.ts — 完整模式工程的持久化（草稿 + 原始包条目）
 *
 * 为什么单独一个 KV 键：完整模式要保住「导入的原始包字节」（这是导入→不改→导出字节一致的唯一前提），
 * 普通草稿（`drafts`）只存 design。两份分开存，但用同一个草稿 id 串起来；
 * 简易模式完全不知道这个键的存在（不动它一行代码）。
 */
import {kv} from './kv';
import {decodeBase64, encodeBase64} from './base64';
import type {EditorProject, ProjectEntry} from '../../editor-core';

const KEY = 'editor-pro:project:';

export type StoredProject = {
  version: 1;
  name: string;
  design: Record<string, any>;
  manifest: Record<string, any> | null;
  resolutionDir: string;
  entries: {path: string; data: string}[];
  configs: {path: string; touched: [string, string | null][]}[];
  configDirty: boolean;
  designDirty: boolean;
};

export async function saveProProject(id: string, project: EditorProject): Promise<void> {
  const stored: StoredProject = {
    version: 1,
    name: project.name,
    design: project.design,
    manifest: project.manifest,
    resolutionDir: project.resolutionDir,
    // 只存 config 之外的条目 + 全部条目（字节），因为导出要逐字节回写
    entries: project.entries.map(entry => ({path: entry.path, data: encodeBase64(entry.data)})),
    configs: [...project.configs.values()].map(doc => ({path: doc.path, touched: [...doc.touched.entries()]})),
    configDirty: project.configDirty,
    designDirty: project.designDirty,
  };
  await kv.set(KEY + id, stored);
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
  const stored = await kv.get<StoredProject>(KEY + id);
  if (!stored || stored.version !== 1 || !stored.design) return null;
  return {
    name: stored.name,
    design: stored.design,
    manifest: stored.manifest ?? null,
    resolutionDir: stored.resolutionDir ?? '',
    entries: (stored.entries ?? []).map(entry => ({path: entry.path, data: decodeBase64(entry.data)})),
    configs: stored.configs ?? [],
    configDirty: Boolean(stored.configDirty),
    designDirty: Boolean(stored.designDirty),
  };
}

export async function removeProProject(id: string): Promise<void> {
  await kv.remove(KEY + id);
}
