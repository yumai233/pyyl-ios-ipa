/**
 * draftPublish.ts — FX-2724：创作中心草稿「上传到市场」的唯一执行链。
 *
 * 复用现有发布链（File: app-rn/src/data/remote/binPublish.ts#publishPackage）：
 *   · 简易稿 → compileSimpleDesign；完整稿 → loadStoredProject / snapshot → compileFullProject；
 *   · 上传接口仍是网页/后台一直在用的 POST /api/editor/publish-package，字段不新增；
 *   · 权属判据仍是 PublishRights.publishRightsOf（与简易/完整编辑器发布同一条）；
 *   · 成功后用现有 publishedLinks 映射表把草稿与 workKey 关联，改稿重提走同一个 workKey。
 *
 * 不新增任何服务端接口、服务端字段或存储键。
 */
import RNFS from 'react-native-fs';
import type {Draft} from '../../domain/types';
import {getDraft} from '../../data/local/drafts';
import {loadStoredProject} from '../../data/local/proProject';
import {loadSourceSnapshot} from '../../data/local/sourceSnapshot';
import {prepareDesignFonts} from '../../data/local/fonts';
import {encodeBase64} from '../../data/local/base64';
import {createProject} from '../../editor-core';
import {normalizeTargetId} from '../../engine/targetId';
import {prepareLoadedProDesign} from '../editor-pro/useProEditor';
import {isFullDesign} from '../editor/openAsEditor';
import {compileSimpleDesign, compileFullProject} from './compilePipeline';
import {publishPackage, type PublishPackageResult} from '../../data/remote/binPublish';
import {linkPublishedDraft, publishedWorkForDraft} from '../../data/local/publishedLinks';
import {publishRightsOf} from '../../../../src/watchfaces/editor/PublishRights.mjs';

type PublishRights = {ok: boolean; message?: string; code?: string; reason?: string};

export type DraftPublishPrepared = {
  draft: Draft;
  workKey: string;
  targetId: string;
  /** R4：当前修订的 COROS 成品归档 ZIP（市场唯一投稿附件）。 */
  archiveZip: Uint8Array;
  coverDataUrl?: string;
};

export type DraftPublishMeta = {
  name: string;
  authorName: string;
  description: string;
};

/** 草稿能不能上传到市场 —— 与编辑器发布共用 PublishRights 判据。 */
export function draftPublishRightsError(design: unknown): string {
  const rights = (publishRightsOf as (d: unknown, o?: unknown) => PublishRights)(design);
  if (rights?.ok) return '';
  return String(rights?.message || '仅限你自己制作的表盘：改编、图库表盘和 COROS 图标包无法发布');
}

function coverDataUrlOf(value: unknown): string | undefined {
  const text = String(value || '');
  return /^data:image\/(png|jpe?g|webp);base64,/i.test(text) ? text : undefined;
}

async function coverDataUrlFromDraft(draft: Draft, previewPng?: Uint8Array): Promise<string | undefined> {
  const raw = String((draft.design as Record<string, any> | undefined)?.coverUri || '');
  const inline = coverDataUrlOf(raw);
  if (inline) return inline;
  if (raw.startsWith('file://')) {
    try {
      const path = raw.slice('file://'.length);
      if (path && (await RNFS.exists(path))) {
        const b64 = await RNFS.readFile(path, 'base64');
        if (b64) return `data:image/png;base64,${b64}`;
      }
    } catch {
      /* 封面文件不可读时退回本轮编译预览 */
    }
  }
  if (previewPng?.length) return `data:image/png;base64,${encodeBase64(previewPng)}`;
  return undefined;
}

/** 完整稿：按 EditorPro 打开草稿的同一口径恢复工程（stored → snapshot → draft）。 */
export async function fullProjectOfDraft(draft: Draft): Promise<Record<string, any>> {
  const stored = await loadStoredProject(draft.id);
  const snapshot = stored && stored.entries.length
    ? null
    : await loadSourceSnapshot(draft.id).catch(() => null);
  if (stored) {
    const entries = stored.entries.length
      ? stored.entries
      : (snapshot?.entries || []).map((entry: any) => ({
          path: entry.path || entry.name,
          data: entry.data,
        }));
    const next = createProject({
      entries,
      design: prepareLoadedProDesign(stored.design),
      manifest: stored.manifest,
      name: stored.name,
    });
    for (const saved of stored.configs || []) {
      const doc = next.configs.get(saved.path);
      if (!doc) continue;
      for (const [key, value] of saved.touched || []) doc.touched.set(key, value);
    }
    next.configDirty = stored.configDirty;
    next.designDirty = stored.designDirty;
    return next as unknown as Record<string, any>;
  }
  if (!draft?.design || !Array.isArray((draft.design as any)?.components)) {
    throw new Error('这份完整稿工程已经不在本机，请重新打开并保存一次。');
  }
  const entries = (snapshot?.entries || []).map((entry: any) => ({
    path: entry.path || entry.name,
    data: entry.data,
  }));
  return createProject({
    design: prepareLoadedProDesign(draft.design),
    name: draft.name,
    entries,
  }) as unknown as Record<string, any>;
}

/** 完整稿里的开源/上传字体在编译前先注册进引擎（与 EditorPro 打开工程时同一套盘点）。 */
export async function prepareFullDesignFonts(design: Record<string, any>): Promise<void> {
  const components = [
    ...(Array.isArray(design?.components) ? design.components : []),
    ...(Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : []),
    ...(Array.isArray(design?.aod?.components) ? design.aod.components : []),
  ];
  const layers: {fontFamily: string; fontFile: string; fontSource: string; fontWeight: number}[] = [];
  const seen = new Set<string>();
  for (const component of components) {
    const style = component?.style && typeof component.style === 'object' ? component.style : {};
    const family = String(style.fontFamily || '').trim();
    if (!family) continue;
    if (!(style.fontFile || style.fontSource === 'upload' || style.fontSource === 'open')) continue;
    const layerKey = `${family}|${String(style.fontFile || '')}|${String(style.fontSource || '')}`;
    if (seen.has(layerKey)) continue;
    seen.add(layerKey);
    layers.push({
      fontFamily: family,
      fontFile: String(style.fontFile || ''),
      fontSource: String(style.fontSource || ''),
      fontWeight: Number(style.fontWeight) || 400,
    });
  }
  if (!layers.length) return;
  await prepareDesignFonts({layers} as any, undefined, {silent: true});
}

/** 读取并校验一份本机草稿（导出/上传共用）。 */
export async function getDraftForOutput(draftId: string): Promise<Draft> {
  const id = String(draftId || '').trim();
  if (!id) throw new Error('缺少草稿 id，无法上传。');
  const draft = await getDraft(id);
  if (!draft?.design) throw new Error('这份草稿已经不在本机，请刷新后重试。');
  return draft;
}

/** 按草稿类型走对应编译链；导出草稿 ZIP 时把官方安装包一并带回来（与发布同一条编译）。 */
async function compileLoadedDraft(
  draft: Draft,
  onProgress?: (label: string) => void,
  options?: {includeArchive?: boolean},
): Promise<{targetId: string; result: Awaited<ReturnType<typeof compileSimpleDesign>>}> {
  const targetId = normalizeTargetId(String(draft.targetId || (draft.design as any)?.targetId || 'pace-4')) || 'pace-4';
  onProgress?.('正在准备草稿…');
  const full = Boolean(draft.editorMode === 'advanced' || isFullDesign(draft.design));
  if (full) {
    const project = await fullProjectOfDraft(draft);
    await prepareFullDesignFonts(project.design as Record<string, any>);
    const result = await compileFullProject(project as any, targetId, (_ratio, label) => {
      if (label) onProgress?.(label);
    }, {
      publishMeta: (project.design as Record<string, any>)?.publishMeta ?? null,
      ...(options?.includeArchive === true ? {includeArchive: true} : null),
    });
    return {targetId, result};
  }
  await prepareDesignFonts(draft.design as any, undefined, {silent: true});
  const simpleDesign = {...(draft.design as any), targetId};
  const result = options?.includeArchive === true
    ? await compileSimpleDesign(simpleDesign, targetId, (_ratio, label) => {
        if (label) onProgress?.(label);
      }, {includeArchive: true})
    : await compileSimpleDesign(simpleDesign, targetId, (_ratio, label) => {
        if (label) onProgress?.(label);
      });
  return {targetId, result};
}

/** 本地编译这份草稿，生成与编辑器发布相同的 COROS 成品归档 ZIP 和封面。 */
export async function prepareDraftForPublish(
  draftId: string,
  onProgress?: (label: string) => void,
): Promise<DraftPublishPrepared> {
  const draft = await getDraftForOutput(draftId);
  const rightsError = draftPublishRightsError(draft.design);
  if (rightsError) throw new Error(rightsError);
  const {targetId, result} = await compileLoadedDraft(draft, onProgress, {includeArchive: true});
  /* 编辑后旧编译结果必须失效：编译期间草稿被保存过就拒绝这份产物，让用户重来。 */
  const latest = await getDraftForOutput(draftId).catch(() => null);
  if (latest && latest.updatedAt && draft.updatedAt && latest.updatedAt !== draft.updatedAt) {
    throw new Error('草稿在编译期间被修改，请重新点上传以使用最新修订。');
  }
  const archiveZip = result.archiveZip;
  const previewPng = result.previewPng;
  if (!archiveZip?.length) throw new Error('这次编译没有生成成品归档 ZIP，请打开草稿检查后再试。');
  const coverDataUrl = await coverDataUrlFromDraft(draft, previewPng);
  let workKey = '';
  try {
    workKey = await publishedWorkForDraft(draft.id);
  } catch {
    /* 关联关系读不到时按首次投稿处理 */
  }
  return {draft, workKey, targetId, archiveZip, coverDataUrl};
}

/**
 * 导出草稿：只走本机编译并取回手表看得懂的官方安装包 ZIP（与网页「导出安装包（ZIP）」同口径）。
 * 不判 PublishRights、不发布、不上传，任何本机草稿都可以导出做诊断。
 */
export async function exportDraftArchive(
  draftId: string,
  onProgress?: (label: string) => void,
): Promise<{draft: Draft; targetId: string; archiveZip: Uint8Array}> {
  const draft = await getDraftForOutput(draftId);
  const {targetId, result} = await compileLoadedDraft(draft, onProgress, {includeArchive: true});
  const archiveZip = result.archiveZip;
  if (!archiveZip?.length) throw new Error('这次编译没有生成手表可用的 ZIP，请打开草稿检查后再试。');
  return {draft, targetId, archiveZip};
}

/** 把编译好的草稿设计包交给现有发布接口；成功后复用 publishedLinks 关联草稿。 */
export async function publishPreparedDraft(
  prepared: DraftPublishPrepared,
  meta: DraftPublishMeta,
  onUploading?: () => void,
): Promise<PublishPackageResult> {
  const name = String(meta?.name || '').trim().slice(0, 60);
  if (!name) throw new Error('请先填写表盘名。');
  const authorName = String(meta?.authorName || '').trim();
  const description = String(meta?.description || '').trim();
  const perform = (workKey: string) => publishPackage({
    name,
    authorName,
    description,
    targetId: prepared.targetId,
    archiveZip: prepared.archiveZip,
    ...(prepared.coverDataUrl ? {coverDataUrl: prepared.coverDataUrl} : null),
    ...(workKey ? {workKey} : null),
  });
  onUploading?.();
  let out: PublishPackageResult;
  try {
    out = await perform(prepared.workKey);
  } catch (error) {
    const err = error as Error & {status?: number; code?: string};
    /* 关联的旧投稿已被删除时，丢掉失效 workKey，按首次投稿重新进审，不让上传卡死。 */
    if (prepared.workKey && (Number(err?.status) === 404 || err?.code === 'WORK_NOT_FOUND')) {
      out = await perform('');
    } else {
      throw error;
    }
  }
  const key = String(out.key || out.id || '').trim();
  if (key) {
    try {
      await linkPublishedDraft(key, prepared.draft.id);
    } catch {
      /* 关联失败不影响已经成功的上传结果 */
    }
  }
  return out;
}