/**
 * wizardPreview.ts —— 简易编辑器的「引擎渲染」载荷（FX-2237bu）
 *
 * 站长 2026-12-13：简易编辑器的底图也要和网页 / 完整编辑器同一套像素。
 *
 * 链路：`EditorDesign` → `designJsonFromEditor()`（网页 design JSON）
 *      → 素材（背景 / 图片层 / 官方字模帧）从 `file://` 转成 `data:`（按路径缓存）
 *      → 隐藏 WebView 里的 `renderDesign` 出一张 PNG。
 *
 * 失败一律返回 null（调用方回退到现在的自绘画布），绝不让画布变空。
 */
import RNFS from 'react-native-fs';
import {designJsonFromEditor} from '../../../editor-core/designFromEditor.mjs';
import {previewValues} from '../../../../../src/watchfaces/editor/PreviewSamples.mjs';
import type {EditorDesign} from '../../../domain/types';
import type {RenderDesignPayload} from '../../../engine/bridge';

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** `file://…` → `data:image/…;base64,…`（按路径缓存；WebView 读不了 file://）。 */
const fileCache = new Map<string, string>();

async function toDataUrl(uri: string): Promise<string> {
  const text = String(uri || '').trim();
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  const cached = fileCache.get(text);
  if (cached !== undefined) return cached;
  const path = text.replace(/^file:\/\//, '');
  const ext = (path.split('.').pop() || '').toLowerCase();
  const mime = MIME[ext];
  if (!mime) return '';
  try {
    if (!(await RNFS.exists(path))) return '';
    const b64 = await RNFS.readFile(path, 'base64');
    const url = `data:${mime};base64,${b64}`;
    if (fileCache.size > 120) fileCache.clear();
    fileCache.set(text, url);
    return url;
  } catch {
    return '';
  }
}

export type WizardPreviewPayload = {
  payload: RenderDesignPayload;
  /** 素材缺失/路径读不到时的说明（诊断页能看到）。 */
  warnings: string[];
};

/**
 * @param excludeLayerId 出一张「不含这一层」的底图（拖动时用，避免重影）
 * @param dropBackground 背景步骤拖动照片时，底图不要带照片
 */
export async function buildWizardPayload(
  design: EditorDesign,
  screen: number,
  options: {excludeLayerId?: string | null; dropBackground?: boolean; aod?: boolean} = {},
): Promise<WizardPreviewPayload | null> {
  const warnings: string[] = [];
  const layers = (design.layers ?? []).filter(layer => layer && layer.id !== options.excludeLayerId);
  const source = {
    ...design,
    layers,
    ...(options.dropBackground ? {backgroundImage: undefined} : null),
  };
  const built = designJsonFromEditor(source as Record<string, any>, {targetId: design.targetId}) as {
    ok?: boolean;
    design?: Record<string, any>;
    message?: string;
  };
  if (!built?.ok || !built.design) return null;

  const assets: Record<string, string[]> = {};
  if (source.backgroundImage) {
    const url = await toDataUrl(String(source.backgroundImage));
    if (url) assets.bgphoto = [url];
    else warnings.push('BG_MISSING');
  }
  for (const layer of layers) {
    if (!layer) continue;
    const imageId = String((layer as {imageId?: string}).imageId || '');
    const imageData = String((layer as {imageData?: string}).imageData || '');
    if (imageId && imageData) {
      const url = await toDataUrl(imageData);
      if (url) assets[imageId] = [url];
      else warnings.push(`IMG_MISSING:${imageId}`);
    }
    /* 控件槽官方图标（id 与 `designFromEditor` 的约定一致）。 */
    const icons = (layer as {slotIcons?: Record<string, {image?: string}>}).slotIcons ?? {};
    for (const [metric, spec] of Object.entries(icons)) {
      if (!spec?.image) continue;
      const url = await toDataUrl(String(spec.image));
      if (url) assets[`sloticons:${String((layer as {id?: string}).id || '')}:${metric}`] = [url];
    }
  }

  /* 官方字模：整帧交给引擎（键 = 组件 id，与网页同一个约定）。 */
  const officialFonts: Record<string, {kind: string; images: string[]; w?: number; h?: number}> = {};
  for (const layer of layers) {
    const font = (layer as {officialFont?: {id?: string; kind?: string; frames?: {dataUrl?: string; w?: number; h?: number}[]}}).officialFont;
    if (!font?.frames?.length) continue;
    const images: string[] = [];
    for (const frame of font.frames) {
      const url = await toDataUrl(String(frame?.dataUrl || ''));
      if (url) images.push(url);
    }
    if (!images.length) {
      warnings.push(`FONT_MISSING:${String(font.id || '')}`);
      continue;
    }
    officialFonts[String((layer as {id?: string}).id || '')] = {
      kind: String(font.kind || 'digits'),
      images,
      w: Number(font.frames[0]?.w) || 0,
      h: Number(font.frames[0]?.h) || 0,
    };
  }

  const payload: RenderDesignPayload = {
    design: built.design,
    screen,
    mode: options.aod ? 'aod' : 'bright',
    /* FX-2237bw：引擎图按 2× 出（调用方把 screen 放大），显示时缩小 ⇒ 不再模糊；
       `sourceScreen` 固定 466（简单编辑器的 466 画布口径），放大输出不改变字号。 */
    sourceScreen: 466,
    master: {width: 800, height: 800},
    ...(Object.keys(assets).length ? {assets} : null),
    ...(Object.keys(officialFonts).length ? {officialFonts} : null),
    values: previewValues(),
  };
  return {payload, warnings};
}

/** 缓存版本号：改这里可以让所有草稿强制重出一次图。 */
export const WIZARD_PREVIEW_VERSION = 1;
