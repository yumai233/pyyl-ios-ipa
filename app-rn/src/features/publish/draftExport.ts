/**
 * draftExport.ts — FX-2725：创作中心草稿「导出草稿 / 导出预览图」的唯一执行链。
 *
 * 口径与网页端一致：
 *   · 导出草稿 = 本机编译一次，取与网页「导出安装包（ZIP）」同一条链产出的官方
 *     COROS 表盘 ZIP（compileSimpleDesign / compileFullProject 的 includeArchive），
 *     不发布、不上传、不判 PublishRights；
 *   · 导出预览图 = 按草稿目标机型分辨率、当前手机时间，走编辑器同一套引擎实时渲染
 *     亮屏 + 息屏（MIP 机型没有息屏显示，只出亮屏），不用草稿卡里的旧封面。
 *
 * 不新增服务端接口、字段或存储键。
 */
import type {Draft} from '../../domain/types';
import {prepareDesignFonts} from '../../data/local/fonts';
import {decodeBase64} from '../../data/local/base64';
import {normalizeTargetId} from '../../engine/targetId';
import {renderDesignPreview} from '../../engine/bridge';
import {PUBLISH_MODELS} from '../../domain/publishModels';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {buildWizardPayload} from '../editor/wizard/wizardPreview';
import {buildRenderPayload, hydrateProjectFileUris} from '../editor-pro/renderPayload';
import {isFullDesign} from '../editor/openAsEditor';
import {
  fullProjectOfDraft,
  getDraftForOutput,
  prepareFullDesignFonts,
} from './draftPublish';

export type DraftPreviewPair = {
  draft: Draft;
  targetId: string;
  screen: number;
  hasAod: boolean;
  brightPng: Uint8Array;
  aodPreviewPng?: Uint8Array;
};

function pngBytesOfDataUrl(dataUrl: string): Uint8Array {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  if (!/^data:image\/png;base64,/i.test(text) || comma < 0) throw new Error('预览没有生成 PNG');
  const bytes = decodeBase64(text.slice(comma + 1));
  if (!bytes?.length) throw new Error('预览没有生成 PNG');
  return bytes;
}

/** 与简易编辑器 isoAtLocalMinutes 同口径：引擎按 UTC 分量读时间，这里把本地时间平移到 UTC。 */
function localNowIso(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString();
}

function targetScreenOf(targetId: string): number {
  const hit = PUBLISH_MODELS.find(item => item.targetId === targetId);
  return hit?.resolution || 390;
}

function targetHasAod(targetId: string): boolean {
  const target = WATCH_TARGETS.find(item => item.id === targetId);
  return target ? !target.mip : true;
}

/** 实时渲染草稿的亮屏 + 息屏预览图（走编辑器同一套引擎与 AOD 投影，不用旧封面）。 */
export async function renderDraftPreviewPair(
  draftId: string,
  onProgress?: (label: string) => void,
): Promise<DraftPreviewPair> {
  const draft = await getDraftForOutput(draftId);
  const targetId = normalizeTargetId(String(draft.targetId || (draft.design as any)?.targetId || 'pace-4')) || 'pace-4';
  const screen = targetScreenOf(targetId);
  const hasAod = targetHasAod(targetId);
  const at = localNowIso();
  const full = Boolean(draft.editorMode === 'advanced' || isFullDesign(draft.design));

  onProgress?.('正在准备草稿…');
  let preparedFull: Record<string, any> | null = null;
  if (full) {
    const project = await fullProjectOfDraft(draft);
    await prepareFullDesignFonts(project.design as Record<string, any>);
    preparedFull = await hydrateProjectFileUris(project as any) as unknown as Record<string, any>;
  } else {
    await prepareDesignFonts(draft.design as any, undefined, {silent: true});
  }

  const renderOne = async (aod: boolean): Promise<Uint8Array> => {
    onProgress?.(aod ? '正在生成息屏预览…' : '正在生成亮屏预览…');
    if (full && preparedFull) {
      const payload = buildRenderPayload(preparedFull as any, screen, aod ? 'aod' : 'bright', {at});
      const out = await renderDesignPreview(payload);
      return pngBytesOfDataUrl(out.dataUrl);
    }
    const built = await buildWizardPayload(draft.design as any, screen, {aod, at});
    if (!built) throw new Error('预览生成失败：草稿内容还没准备好。');
    const out = await renderDesignPreview(built.payload);
    return pngBytesOfDataUrl(out.dataUrl);
  };

  const brightPng = await renderOne(false);
  let aodPreviewPng: Uint8Array | undefined;
  if (hasAod) aodPreviewPng = await renderOne(true);
  return {
    draft,
    targetId,
    screen,
    hasAod,
    brightPng,
    ...(aodPreviewPng?.length ? {aodPreviewPng} : null),
  };
}

/** 导出文件名前缀：清掉文件系统非法字符，保留中文表盘名。 */
export function exportFileBase(raw: unknown, fallback = '表盘'): string {
  const text = String(raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 48);
  return text || fallback;
}

/** 本地时间戳（文件名用，避免重复导出覆盖）。 */
export function exportStamp(date: Date = new Date()): string {
  const d = date;
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}