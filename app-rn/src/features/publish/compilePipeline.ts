/**
 * compilePipeline.ts —— App 端「编辑器设计 → 设计包 → 烘焙背景 → 字模 → BIN」统一编译链
 *
 * 2026-12-15（站长：导入简易编辑器布局全乱 / 完整编辑器报 DESIGN_UNKNOWN_KEY /
 * 导入官方表盘与模板后预览好好的、装到表上布局完全混乱）：
 *
 * 以前 App 有两条完全不同的链：
 *   · 简易编辑器走 engine.html 的 `compile`，它从空白 starter 重建、按另一套坐标映射，
 *     不保留导入稿的官方字模 / 原始组件，还把 file:// 背景当 base64 传给 atob ⇒ 报错；
 *   · 完整编辑器走 `compilePackage`，但字模在 RN JS 线程调用（Hermes 没有 document），
 *     拿不到模板官方字模时 12 处 fontId 全被清空 ⇒ 表上退回内置字体，字宽/字距/位置全变；
 *     也没把原始源包底稿交给编译链。
 *
 * 现在两条链统一走这一份：R01 设计包 + 与网页同一条的静态层烘焙 + 引擎 WebView 内生成字模
 * （fontPlan）+ 原始源包底稿（baseZipByEntries）。预览/编译用同一份几何、同一套字体。
 */
import RNFS from 'react-native-fs';
import {decodeBase64, encodeBase64} from '../../data/local/base64';
import {PUBLISH_MODELS} from '../../domain/publishModels';
import { DEFAULT_DATE_LANGUAGE } from '../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';
import {buildProjectPackage} from '../../editor-core/package.mjs';
import {componentOfLayer, componentsOfLayer, designJsonFromEditor, simpleBackgroundZoom, metricIconAssetBase, buildHybridDesignFromSource as buildHybridDesignFromSourceCore, AOD_BG_IMAGE_ID, customBatteryFramesOfDesign} from '../../editor-core/designFromEditor.mjs';
import {sourceSnapshotRequirement} from '../../editor-core/SourceEditModel.mjs';
import {normalizeAppTemplateDefaultFonts} from '../../editor-core/AppFontNormalize.mjs';
import {slotIconKey, stableHash, mimeOfPath} from '../../../../src/watchfaces/editor/ResourceResolver.mjs';
import {normalizeDesignForPublish} from '../../../../src/watchfaces/editor/DesignRepair.mjs';
import {buildZipStored} from '../../../../src/watchfaces/editor/DesignPackage.mjs';
import {resolveImportSourceAssets} from '../../../../src/watchfaces/editor/ImportSourceAssets.mjs';
import {previewDateRole} from '../../../../src/watchfaces/editor/PreviewDateLanguage.mjs';
import {batteryFrameSizingPlan} from '../../../../src/watchfaces/editor/BatteryIconSizing.mjs';
import {stateIconPlan} from '../../../../src/watchfaces/editor/StateIcons.mjs';
import {aodPreviewDesign} from '../../../../src/watchfaces/editor/AodPreview.mjs';
import {withProjectedLayers} from '../../../../src/watchfaces/editor/DesignLayerModel.mjs';
import {filterHiddenGroupsForPublish} from '../../../../src/watchfaces/editor/EditorGroups.mjs';
import {fontIdForComponent, officialKindFor, withFontIds} from '../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {getIconPaint, registerIconPaint} from '../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {defaultControlIconGlyph} from '../../../../src/watchfaces/editor/DesignRenderIcons.mjs';
import {collectControlSlotIconFonts, formatControlIconIssue} from '../../../../src/watchfaces/editor/ControlSlotIcons.mjs';
import {DESIGN_CONTROL_METRICS, DESIGN_TYPE_DEFAULTS} from '../../../../src/watchfaces/editor/DesignComponentDefaults.mjs';
import {configAssetPlan} from '../../../../src/watchfaces/editor/ConfigAssets.mjs';
import {metricIconSlot} from '../../../../src/watchfaces/editor/IconSlot.mjs';
import {planStateIconFrame, statusFrameHeight} from '../../../../src/watchfaces/editor/StatusFramePlan.mjs';
import {toAuthoringCoords, toEditorCoords} from '../../../../src/watchfaces/editor/EditorMaster.mjs';
import {fetchIconsByIds} from '../../data/remote/iconLibrary';
import {compilePackage, imageDataUrlToPng, normalizeOfficialFont, normalizeTargetId, renderDesignPreview, renderFontAssetsForPackage, renderIconPng, renderScaledPngs} from '../../engine/bridge';
import {buildWizardPayload} from '../editor/wizard/wizardPreview';
import {materializePaintedGlyphLayers} from '../editor/wizard/paintedGlyphs';
import {PUBLISH_PREVIEW_AT} from '../../../../src/watchfaces/editor/PreviewSamples.mjs';
import {buildRenderPayload} from '../editor-pro/renderPayload';
import {buildPublishZip} from '../editor-pro/projectPackage';

export type CompileOutcome = {
  bytes: Uint8Array;
  sha256: string;
  magic: string;
  warnings?: string[];
  /** FX-2303：本次编译用的 R01 设计源包 ZIP（发布时直接上传它，不再上传成品 BIN）。 */
  packageZip?: Uint8Array;
  /** FX-2707：includeArchive 时引擎产出的 COROS 表盘 ZIP（反馈附件用：高驰能读懂、能编译）。 */
  archiveZip?: Uint8Array;
};

type FontSourceMap = Record<string, {kind: string; images: string[]; prebaked?: boolean; nativeHeight?: number}>;

/** FX-2708：从 PNG dataURL 头（16..24 字节）读原始帧高——预览按「官方字模原始像素格子」贴图，
 *  编译侧若按组件 fontSize 重新归一化会让画布带留白的字模缩小一圈（装表比预览小）。 */
function dataUrlPngSize(dataUrl: string): {w: number; h: number} {
  try {
    const b64 = dataUrlBase64(String(dataUrl || ''));
    if (!b64) return {w: 0, h: 0};
    const bytes = decodeBase64(b64.slice(0, 40));
    if (!bytes || bytes.length < 24) return {w: 0, h: 0};
    if (!(bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) return {w: 0, h: 0};
    const w = (((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0) || 0;
    const h = (((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0) || 0;
    return {w, h};
  } catch {
    return {w: 0, h: 0};
  }
}

function dataUrlPngHeight(dataUrl: string): number {
  return dataUrlPngSize(dataUrl).h;
}

type PackageFont = {id: string; frames: {name: string; bytes: Uint8Array}[]; pad?: number};

/** FX-2704：发布设计包必须随包带全部位图字库帧（官方/开源/上传/自定义电量）；按 id 去重，先到优先。 */
function mergePackageFonts(...lists: (PackageFont[] | undefined | null)[]): PackageFont[] {
  const out = new Map<string, PackageFont>();
  for (const list of lists) {
    for (const font of list ?? []) {
      const id = String(font?.id || '');
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || out.has(id)) continue;
      const frames = (Array.isArray(font?.frames) ? font.frames : [])
        .filter(frame => /^[A-Za-z0-9._-]{1,40}\.png$/i.test(String(frame?.name || '')) && frame?.bytes?.length);
      if (frames.length) out.set(id, {...font, id, frames});
    }
  }
  return [...out.values()];
}

function packageFontIdsInEntries(entries: {path?: string; name?: string}[] | undefined): string[] {
  const ids = new Set<string>();
  for (const entry of entries ?? []) {
    const path = String(entry?.path || entry?.name || '').replace(/\\/g, '/');
    const m = /(?:^|\/)assets\/fonts\/([A-Za-z0-9_-]{1,64})\/([^/]+\.png)$/i.exec(path);
    if (m && m[2]) ids.add(m[1]);
  }
  return [...ids];
}

function packageFontsFromEntries(entries: {path?: string; name?: string; data?: Uint8Array}[] | undefined, ids: string[]): PackageFont[] {
  const wanted = new Set(ids.map(String));
  const buckets = new Map<string, {name: string; bytes: Uint8Array}[]>();
  for (const entry of entries ?? []) {
    const path = String(entry?.path || entry?.name || '').replace(/\\/g, '/');
    const m = /(?:^|\/)assets\/fonts\/([A-Za-z0-9_-]{1,64})\/([^/]+\.png)$/i.exec(path);
    if (!m || !wanted.has(m[1])) continue;
    const bytes = entry?.data instanceof Uint8Array ? entry.data : null;
    if (!bytes?.length) continue;
    const list = buckets.get(m[1]) || [];
    list.push({name: m[2], bytes});
    buckets.set(m[1], list);
  }
  return [...buckets.entries()].map(([id, frames]) => ({id, frames}));
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const uriCache = new Map<string, string>();
const URI_CACHE_MAX = 2048;
/** FX-2660：内容寻址/源包快照文件在读期间不会变，跳过每条 RNFS.exists 的桥调用。 */
function immutableLocalFile(path: string): boolean {
  return /[\\/]pyyl-sources[\\/][^\\/]+[\\/]entry-\d+\.bin$/i.test(path)
    || /[\\/]pyyl-assets[\\/][^\\/]+$/i.test(path);
}

/** file:// / 绝对路径 / data: → data URL（WebView 侧只认 data URL）。 */
export async function uriToDataUrl(uri: string): Promise<string> {
  const text = String(uri || '').trim();
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  const cached = uriCache.get(text);
  if (cached !== undefined) return cached;
  const path = text.replace(/^file:\/\//, '');
  const ext = (path.split('.').pop() || '').toLowerCase();
  const mime = MIME[ext] || 'image/png';
  try {
    if (!immutableLocalFile(path) && !(await RNFS.exists(path))) return '';
    const b64 = await RNFS.readFile(path, 'base64');
    if (!b64) return '';
    const url = `data:${mime};base64,${b64}`;
    if (uriCache.size >= URI_CACHE_MAX) {
      const oldest = uriCache.keys().next().value;
      if (oldest != null) uriCache.delete(oldest);
    }
    uriCache.set(text, url);
    return url;
  } catch {
    return '';
  }
}

function extOfUri(uri: string): string {
  const text = String(uri || '');
  if (text.startsWith('data:')) {
    const m = /^data:image\/([a-z0-9]+)/i.exec(text);
    const e = (m?.[1] || 'png').toLowerCase();
    return e === 'jpeg' ? 'jpg' : e;
  }
  const e = (text.replace(/^file:\/\//, '').split('.').pop() || 'png').toLowerCase();
  return e === 'jpeg' ? 'jpg' : e;
}

async function bytesOfUri(uri: string): Promise<Uint8Array | null> {
  const text = String(uri || '').trim();
  if (!text) return null;
  try {
    if (text.startsWith('data:')) {
      const comma = text.indexOf(',');
      if (comma < 0) return null;
      return decodeBase64(text.slice(comma + 1));
    }
    const rawPath = text.replace(/^file:\/\//, '');
    const path = rawPath.includes('%') ? decodeURIComponent(rawPath) : rawPath;
    if (!(await RNFS.exists(path))) return null;
    const b64 = await RNFS.readFile(path, 'base64');
    return decodeBase64(b64);
  } catch {
    return null;
  }
}

/** 2026-12-18：相册 JPEG/WebP/GIF 位图 → 真 PNG data URL（PNG 原样返回）。
 *  为什么必须转：设计包/编译链的图片资产路径按 `assets/images/<id>.png`，
 *  而校验/编译器只解 PNG；相册默认返回 jpeg，过去打出来是 bgphoto.jpg ⇒
 *  安装页爆红 `[IMAGE_ASSET_MISSING] design/background/imageId ... assets/images/bgphoto.png`。
 *  这里在打包前统一转 PNG（最长边 ≤ maxSide），设计引用与包内文件就一致了。 */
async function normalizeImageUriToPng(uri: unknown, maxSide = 800): Promise<string> {
  const text = String(uri || '').trim();
  if (!text) return '';
  if (/^data:image\/png[;,]/i.test(text)) return text;
  let source = text;
  if (!source.startsWith('data:')) {
    source = await uriToDataUrl(source);
    if (!source) return '';
  }
  if (!source.startsWith('data:image/')) return '';
  const comma = source.indexOf(',');
  if (comma < 0 || !source.slice(comma + 1).trim()) return '';
  if (/^data:image\/png[;,]/i.test(source)) return source;
  try {
    const png = await imageDataUrlToPng(source, maxSide);
    if (/^data:image\/png[;,]/.test(png)) return png;
  } catch {
    /* 转码失败保留原图，后续打包/校验会给出明确错误 */
  }
  return text;
}

async function normalizeImageLayerImages<T extends Record<string, any>>(layer: T): Promise<T> {
  if (!layer || typeof layer !== 'object') return layer;
  const next: Record<string, any> = {...layer};
  if (typeof next.imageData === 'string' && next.imageData) {
    const png = await normalizeImageUriToPng(next.imageData, 800);
    if (png) next.imageData = png;
    else {
      /* 旧草稿指向已失效的本机文件：清掉悬空引用，别让打包/校验再报缺图爆红。 */
      delete next.imageData;
      if (next.kind === 'image' || next.kind === 'bgImage') next.imageId = undefined;
    }
  }
  if (typeof next.iconImage === 'string' && next.iconImage) {
    const png = await normalizeImageUriToPng(next.iconImage, 800);
    if (png) next.iconImage = png;
    else delete next.iconImage;
  }
  if (next.slotIcons && typeof next.slotIcons === 'object' && !Array.isArray(next.slotIcons)) {
    const icons: Record<string, any> = {};
    for (const [metric, spec] of Object.entries(next.slotIcons as Record<string, any>)) {
      if (spec && typeof spec === 'object' && typeof spec.image === 'string') {
        const png = await normalizeImageUriToPng(spec.image, 800);
        if (png) icons[metric] = {...spec, image: png};
        else {
          const {image: _drop, ...rest} = spec;
          if (Object.keys(rest).length) icons[metric] = rest;
        }
      } else {
        icons[metric] = spec;
      }
    }
    next.slotIcons = icons;
  }
  return next as T;
}

async function normalizeEditorImagesToPng(design: EditorDesignLike): Promise<EditorDesignLike> {
  const out: Record<string, any> = {...(design as any)};
  if (out.backgroundImage) out.backgroundImage = await normalizeImageUriToPng(out.backgroundImage, 800);
  if (out.sourceAodBackgroundDataUrl) {
    out.sourceAodBackgroundDataUrl = await normalizeImageUriToPng(out.sourceAodBackgroundDataUrl, 800);
  }
  if (Array.isArray(out.layers)) {
    out.layers = await Promise.all((out.layers as any[]).map((layer) => normalizeImageLayerImages(layer)));
  }
  if (out.aod && typeof out.aod === 'object' && Array.isArray(out.aod.layers)) {
    out.aod = {...out.aod, layers: await Promise.all((out.aod.layers as any[]).map((layer) => normalizeImageLayerImages(layer)))};
  }
  if (out.aod && typeof out.aod === 'object' && typeof (out.aod as any).backgroundImage === 'string' && (out.aod as any).backgroundImage) {
    const aodPng = await normalizeImageUriToPng(String((out.aod as any).backgroundImage), 800);
    out.aod = {...out.aod, ...(aodPng ? {backgroundImage: aodPng} : {backgroundImage: undefined})};
  }
  return out as EditorDesignLike;
}

function targetResolution(targetId: string): number {
  const normalized = normalizeTargetId(targetId);
  const hit = PUBLISH_MODELS.find(item => item.targetId === normalized);
  return hit?.resolution || 390;
}

function sanitizeComponentId(raw: unknown, index = 0): string {
  return String(raw || `c${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `c${index}`;
}

/** FX-2704：AOD 覆盖里的 null = 清掉亮屏继承字段（与 DesignModes.applyModeOverrides 同口径）。 */
function deleteNullKeys(value: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, item] of Object.entries(value || {})) {
    if (item === null || item === undefined) continue;
    out[key] = item;
  }
  return out;
}

/**
 * 把「组件 → 官方字模原始帧（data URL）」按目标分辨率归一化成 engine 侧 fontPlan。
 * 归一化在引擎 WebView 里跑（有 canvas），帧高 = 组件 fontSize(800 母版) × 目标屏 / 800，
 * 与网页 ensureOfficialFonts({heightScale: screen/800}) 同一条。
 */
export async function buildFontPlan(
  design: Record<string, any>,
  sources: FontSourceMap,
  targetScreen: number,
  fallbackToCustom = true,
  customBatteryFrames?: Map<string, string[]>,
): Promise<{
  screen: number;
  fallbackToCustom: boolean;
  officialFonts: Record<string, {kind: string; dataUrls: string[]; w: number; h: number}>;
  batteryFrames?: Record<string, string[]>;
}> {
  /* 2026-12-15（站长：装到表上所有字体都缩小）：
     以前把 modeOverrides.aod 的覆盖项也塞进 byId 并覆盖同名组件 —— 很多官方稿的 AOD 覆盖
     只写位置/颜色、不带 fontSize（或者写的是息屏较小字号），于是按默认 40/息屏字号归一化，
     亮屏所有字模都缩小一圈。字模尺寸只按**亮屏基础组件**的 fontSize 算（与网页
     ensureOfficialFonts 只遍历 design.components 同口径）；AOD 专属新组件才用它自己的 style。 */
  const baseComponents = Array.isArray(design?.components) ? design.components : [];
  const byId = new Map<string, Record<string, any>>();
  for (const component of baseComponents) {
    if (component && typeof component.id === 'string' && component.id) byId.set(component.id, component);
  }
  const aodComponents = Array.isArray(design?.modeOverrides?.aod?.components)
    ? design.modeOverrides.aod.components
    : [];
  /* FX-2704：modeOverrides.aod 里覆盖亮屏组件的完整对象（用 id 查）也要能参与字库尺寸计算。 */
  const aodById = new Map<string, Record<string, any>>();
  for (const override of aodComponents) {
    const id = String(override?.id || '');
    if (!id || typeof override !== 'object') continue;
    const base = byId.get(id) || null;
    const mergedStyle = deleteNullKeys({...(base?.style || {}), ...(override?.style || {})});
    const mergedBinding = deleteNullKeys({...(base?.binding || {}), ...(override?.binding || {})});
    aodById.set(id, {...(base || {}), ...override, type: override.type || base?.type, style: mergedStyle, binding: mergedBinding});
  }
  for (const override of aodComponents) {
    const id = String(override?.id || '');
    if (!id || byId.has(id) || typeof override?.type !== 'string') continue;
    byId.set(id, override);
  }
  const officialFonts: Record<string, {kind: string; dataUrls: string[]; w: number; h: number}> = {};
  const k = targetScreen > 0 ? targetScreen / 800 : 1;
  /* FX-2655：源包导入时 langFonts/slotFonts/aodFont 里的 fontSize 记的是**源机型 px**
     （ImportCorosPackage 的 fontSizeOf 取源帧高，没跟设计稿一起放大到 800 母版）。
     以前直接乘 targetScreen/800，390 源包的中文星期 39px → 目标 390 只剩 19px（缩了一半 ⇒ 上表像像素块、
     800 预览封面也小一圈）。这类自己的 fontSize 要按「源机型 → 目标机型」换算。 */
  const sourceScreen = Number((design as any)?.importMeta?.sourceConfig?.screen) || 0;
  const nestedK = sourceScreen > 0 && sourceScreen !== 800 ? targetScreen / sourceScreen : k;
  for (const key of Object.keys(sources)) {
    const src = sources[key];
    if (!src || !Array.isArray(src.images) || !src.images.length) continue;
    const keyParts = String(key).split(':');
    const isAodVariant = keyParts.length >= 2 && keyParts[1] === 'aod';
    const baseId = keyParts[0];
    const component = (isAodVariant ? aodById.get(baseId) : null) || byId.get(baseId) || byId.get(String(key));
    const style = component?.style || {};
    const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : null;
    /* 2026-12-15（农历1 中文版）：按语言的星期/月份字模在源稿里带自己的 fontSize
       （如中文星期整幅竖排 691px，英文 66px）；以前统一按组件 66 缩成 7×32，中文字模全糊/看不见。
       槽位/AOD/语言字模都按各自条目里的 fontSize 归一化，与源 config 的 rect 高宽对得上。 */
    let fontSize = Number(style.fontSize) || 40;
    let nestedOwnSize = false;
    if (keyParts.length >= 2 && baseId === String(component?.id || '')) {
      const role = keyParts[1];
      if ((role === 'high' || role === 'low') && style.slotFonts?.[role]?.fontSize) {
        fontSize = Number(style.slotFonts[role].fontSize) || fontSize;
        nestedOwnSize = true;
      } else if (role === 'aod' && style.aodFont?.fontSize) {
        fontSize = Number(style.aodFont.fontSize) || fontSize;
        nestedOwnSize = true;
      } else if (style.langFonts?.[role] && typeof style.langFonts[role] === 'object') {
        const table = style.langFonts[role] as Record<string, any>;
        const rest = keyParts.slice(2).join(':');
        const info = table[rest] || (keyParts[2] !== undefined ? table[keyParts[2]] : null);
        if (info && Number(info.fontSize) > 0) {
          fontSize = Number(info.fontSize);
          nestedOwnSize = true;
        }
      }
    }
    const nativeHeight = Number((src as {nativeHeight?: number}).nativeHeight) || 0;
    /* FX-2708：源模板/简易层官方字模的原始帧高（800 母版像素）才是预览绘制高度；
       以前统一按 fontSize 归一，源帧画布带透明留白时可见字形被缩小一圈（装表比预览小）。 */
    const height = nativeHeight > 0
      ? Math.max(8, Math.round(nativeHeight * k))
      : Math.max(8, Math.round(fontSize * (nestedOwnSize ? nestedK : k)));
    /* 2026-12-15（对账工具 tools/watchface-recon.mjs 实测）：App 以前的 normalizeFont 只做
       「每帧各自拉高到 height」，跟网页 ensureOfficialFonts 差了三件事：
         · 导入官方稿的 mask 字模（officialFont.mask=true）没有按亮度当 alpha 并染成组件颜色
           ⇒ 表上是一块白/黑方块；
         · 描边 / 阴影 / 发光 / 倾斜（style 上已选）没有烘进字模帧；
         · 整族格子没有按源字形盒等比缩放（宽窄/字距和网页不一样）。
       现在这些参数逐项交给引擎，与网页 normalizeOfficialFont 同一条算式。 */
    const prebaked = src.prebaked === true;
    /* FX-2708：随包已烘焙帧本身就是目标屏像素（FX-2707 写入），再按 fontSize 归一会被二次缩小。 */
    if (prebaked) {
      const size = dataUrlPngSize(src.images[0]);
      if (size.h > 0 && size.w > 0) {
        officialFonts[key] = {
          kind: String(official?.kind || src.kind || 'digits'),
          dataUrls: src.images,
          w: size.w,
          h: size.h,
        };
        continue;
      }
    }
    const importedFont = !prebaked && String(official?.source || '') === 'zip-import';
    const colorOk = /^#[0-9a-f]{6}$/i.test(String(style.color || ''));
    const wantsRecolor = !prebaked && (official?.recolor === true || (importedFont && official?.mask === true));
    const recolor = colorOk && wantsRecolor ? String(style.color).toLowerCase() : '';
    const effectValues = {
      strokeWidth: Number(style.strokeWidth) || 0,
      strokeColor: style.strokeColor || style.color || '#000000',
      shadowBlur: Number(style.shadowBlur) || 0,
      shadowAlpha: Number(style.shadowAlpha) || 0,
      shadowColor: style.shadowColor || '#000000',
      shadowOffsetX: Number(style.shadowOffsetX) || 0,
      shadowOffsetY: Number(style.shadowOffsetY) || 0,
      glow: Number(style.glow) || 0,
      glowAlpha: Number(style.glowAlpha) || 0,
      glowColor: style.glowColor || style.color || '#ffffff',
      italicAngle: Number(style.italicAngle) || Number(style.skewX) || 0,
    };
    const hasFx = !prebaked && (effectValues.strokeWidth > 0
      || (effectValues.shadowBlur > 0 && effectValues.shadowAlpha > 0)
      || (effectValues.glow > 0 && effectValues.glowAlpha > 0)
      || Math.abs(effectValues.italicAngle) > 0.01);
    try {
      const norm = await normalizeOfficialFont(src.images, height, {
        ...(recolor ? {recolor} : null),
        ...(importedFont && official?.mask === true ? {maskKey: true} : null),
        /* 旧云端解析数据把黑色已上色字模也标成 mask=true；自动按源帧亮度判断，
           黑色字模保留原色，不让默认 #ffffff 把官方黑字洗成白字。 */
        ...(importedFont && official?.mask === true && official?.recolor !== true ? {autoMask: true} : null),
        ...(hasFx ? {effects: effectValues, effectScale: k} : null),
      });
      if (norm.dataUrls?.length) {
        officialFonts[key] = {
          kind: String(official?.kind || src.kind || 'digits'),
          dataUrls: norm.dataUrls,
          w: norm.w,
          h: norm.h,
        };
      }
    } catch {
      /* 单套字模失败不拖垮整单：engine 侧会清掉对应 fontId（dropMissingFontRefs）。 */
    }
  }
  /* FX-2675：自定义电量 12 帧（单图生成 / 12 张序列帧）—— 按组件 iconAt 高度归一化成
     目标屏像素帧，交给引擎 renderDesignFontAssets 写成 `<fontId>__battery`（与网页同一条）。 */
  const batteryFrames: Record<string, string[]> = {};
  if (customBatteryFrames && customBatteryFrames.size) {
    for (const component of [...baseComponents, ...aodComponents] as any[]) {
      if (!component || component.type !== 'battery') continue;
      const id = String(component.id || '');
      const frames = customBatteryFrames.get(id);
      if (!id || !frames?.length) continue;
      const style = component.style && typeof component.style === 'object' ? component.style : {};
      const iconAtSize = Number(style.iconAt?.size) || 0;
      const height = iconAtSize > 0
        ? Math.max(1, Math.round(iconAtSize * k))
        : Math.max(6, Math.round((Number(style.fontSize) || 40) * k * (Number(style.iconScale) || 1)));
      try {
        const norm = await normalizeOfficialFont(frames, height, {});
        if (norm.dataUrls?.length) batteryFrames[id] = norm.dataUrls.slice(0, 12);
      } catch {
        /* 单套电量帧失败不拖垮整单；回退内置 12 帧。 */
      }
    }
  }
  return {screen: targetScreen, fallbackToCustom, officialFonts, ...(Object.keys(batteryFrames).length ? {batteryFrames} : null)};
}

/**
 * 2026-12-15（站长：农历1装到表上字体巨大/发糊完全错乱）：
 * 把官方字模在 App 侧就整理成最终设计包的 `assets/fonts/<fontId>/` 逐帧 PNG + 带 fontId 的 design。
 * 这条与网页 renderDesignFontAssets / 引擎 fontPlan 同一套 id 规则（f_<组件id>、__week/__month、
 * __high/__low、__aod、<语言字库id>__<role>_<语言>），但**不依赖引擎页版本** ——
 * 之前 App 的引擎页若还是旧版（不认 fontPlan），字模没进包、fontId 被 dropMissingFontRefs 清空，
 * 固件就退回底稿里 800 母版的 recovered 字模（96×207）铺在 390 屏上 ⇒ 巨大/重叠/糊成一团。
 */
/** 与 DesignCorosCompile.fontFrameMinimum 同一口径：字库目录至少要有多少帧。 */
function minFontFrames(fontId: string): number {
  const base = String(fontId).replace(/__aod$/, '');
  if (base.startsWith('wi_') || base.startsWith('ctl_') || base.endsWith('__high')) return 1;
  if (base.endsWith('__ampm')) return 2;
  if (base.endsWith('__week') || base.includes('__week_')) return 7;
  if (base.endsWith('__month') || base.includes('__month_')) return 12;
  if (base.endsWith('__battery')) return 12;
  return 10;
}

function materializeOfficialFontsForPackage(
  design: Record<string, any>,
  officialFonts: Record<string, {kind?: string; dataUrls?: string[]; w?: number; h?: number}>,
  fallbackToCustom: boolean,
): {design: Record<string, any>; fonts: {id: string; frames: {name: string; bytes: Uint8Array}[]}[]; fontIds: Set<string>} {
  const withIds = withFontIds(design, {fallbackToCustom}) as Record<string, any>;
  const fonts: {id: string; frames: {name: string; bytes: Uint8Array}[]}[] = [];
  const fontIds = new Set<string>();
  const pushFont = (id: string, dataUrls: string[] | undefined) => {
    const fid = String(id || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(fid) || fontIds.has(fid) || !Array.isArray(dataUrls) || !dataUrls.length) return;
    const frames: {name: string; bytes: Uint8Array}[] = [];
    dataUrls.forEach((dataUrl, index) => {
      const bytes = decodeBase64(dataUrlBase64(String(dataUrl || '')));
      if (bytes?.length) frames.push({name: `${String(index).padStart(2, '0')}.png`, bytes});
    });
    if (!frames.length) return;
    /* 帧数不足的官方字模不进包（进了也会被编译端 FONT_ASSETS_INCOMPLETE 整单拒绝）：
       宁可让 dropMissingFontRefs 清空 fontId 回退模板字体，也不要安装页爆红。 */
    if (frames.length < minFontFrames(fid)) return;
    fonts.push({id: fid, frames});
    fontIds.add(fid);
  };
  const baseComponents = Array.isArray(withIds.components) ? withIds.components : [];
  /* FX-2704：AOD 覆盖里字体样式不同的组件（withFontIds 分配了 f_aod_*）也要把它自己的官方字模
     帧写进包；否则编译端 FONT_ASSETS_INCOMPLETE / 退回模板像素字。键为 `<id>:aod`（与 buildFontPlan 同源）。 */
  const aodOverrides = (Array.isArray(withIds.modeOverrides?.aod?.components) ? withIds.modeOverrides.aod.components : [])
    .filter((item: any) => item && typeof item.type === 'string' && typeof item.style?.fontId === 'string'
      && String(item.style.fontId).startsWith('f_aod_'));
  const fontComponents = [
    ...baseComponents.map((component: any) => ({component, keySuffix: ''})),
    ...aodOverrides.map((component: any) => ({component, keySuffix: ':aod'})),
  ];
  for (const {component, keySuffix} of fontComponents) {
    const style = component?.style && typeof component.style === 'object' ? component.style : {};
    const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : null;
    const officialId = String(official?.id || '').trim();
    if (!officialId) continue;
    const needKind = officialKindFor(component);
    if (!needKind || String(official.kind || '') !== needKind) continue;
    const officialKey = `${String(component.id || '')}${keySuffix}`;
    const entry = officialFonts[officialKey];
    if (!entry?.dataUrls?.length) continue;
    const baseId = String(style.fontId || fontIdForComponent(component) || '').trim();
    if (!baseId) continue;
    pushFont(baseId, entry.dataUrls);
    const roleId = needKind === 'week' ? `${baseId}__week` : needKind === 'month' ? `${baseId}__month` : baseId;
    if (roleId !== baseId) pushFont(roleId, entry.dataUrls);
    const slotTable = style.slotFonts && typeof style.slotFonts === 'object' ? style.slotFonts : null;
    if (slotTable && needKind === 'digits') {
      for (const level of ['high', 'low']) {
        const slotEntry = officialFonts[`${officialKey}:${level}`];
        if (slotEntry?.dataUrls?.length) pushFont(`${baseId}__${level}`, slotEntry.dataUrls);
      }
    }
    const aodId = String(style.aodFontId || '').trim();
    const aodEntry = officialFonts[`${officialKey}:aod`];
    if (/^[A-Za-z0-9_-]{1,64}$/.test(aodId) && aodEntry?.dataUrls?.length) pushFont(aodId, aodEntry.dataUrls);
    const langTable = style.langFonts && typeof style.langFonts === 'object' ? style.langFonts : null;
    const langFonts = langTable && langTable[needKind] && typeof langTable[needKind] === 'object' ? langTable[needKind] : null;
    if (langFonts) {
      for (const lang of Object.keys(langFonts)) {
        const langInfo = (langFonts as Record<string, any>)[lang];
        const langId = String(langInfo?.id || '').trim();
        const langEntry = officialFonts[`${officialKey}:${needKind}:${lang}`];
        if (/^[A-Za-z0-9_-]{1,64}$/.test(langId) && langEntry?.dataUrls?.length) {
          pushFont(`${langId}__${needKind}_${lang}`, langEntry.dataUrls);
        }
      }
    }
  }
  return {design: withIds, fonts, fontIds};
}

/** 源包里的 PNG 素材（未建模键/图标/月相/农历字模引用）交给编译链按目标屏重采样。 */
function collectSourcePngExtras(
  entries: {path?: string; file?: string; data?: Uint8Array}[],
): {files: {name: string; bytes: Uint8Array}[]; names: string[]} {
  const files: {name: string; bytes: Uint8Array}[] = [];
  const names: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const raw = String(entry?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const bytes = entry?.data;
    if (!raw || !bytes?.length) continue;
    const m = /^watchface_\d{3,4}x\d{3,4}\/(.+)$/.exec(raw);
    const rel = m ? m[1] : raw;
    if (!/\.png$/i.test(rel) || rel.startsWith('assets/')) continue;
    /* FX-2677：源包自己的 preview.png 不是固件素材 —— 以前它进 extraFiles 后
       和 buildDesignPackage 生成的缩略图撞名，编译直接判 DESIGN_ZIP_DUPLICATE_ENTRY。 */
    if (rel.toLowerCase() === 'preview.png') continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,160}\.png$/i.test(rel) || rel.includes('..')) continue;
    if (seen.has(rel)) continue;
    total += bytes.length;
    if (total > 8 * 1024 * 1024) break;
    seen.add(rel);
    files.push({name: rel, bytes});
    names.push(rel);
  }
  return {files, names};
}

/** 从施工条目拼一份原始源包底稿（给编译链提供模板字体/图标/配置原文）。
    2026-12-15：源稿是 800 母版而目标屏是 390/466/260 时**不再把源条目原路径硬改成目标目录** ——
    那样底稿里 800 像素的 recovered 字模/图标会被原样当成 390 素材（农历1装表巨大字体的根因之一）。
    只保留原目录；真正的目标布局素材由设计包生成（背景/字模/缩放后的源图标）。 */
function baseZipFromEntries(
  entries: {path?: string; file?: string; data?: Uint8Array}[],
  _targetScreen: number,
): string {
  if (!Array.isArray(entries) || !entries.length) return '';
  const seen = new Set<string>();
  const out: {name: string; bytes: Uint8Array}[] = [];
  for (const entry of entries) {
    const key = String(entry?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const bytes = entry?.data;
    if (!key || seen.has(key) || !bytes?.length) continue;
    seen.add(key);
    out.push({name: key, bytes});
  }
  if (!out.length) return '';
  return bytesToBase64(buildZipStored(out));
}

function bytesToBase64(bytes: Uint8Array): string {
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] & 255;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] & 255 : NaN;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] & 255 : NaN;
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | (Number.isNaN(b1) ? 0 : b1 >> 4)];
    out += Number.isNaN(b1) ? '=' : B64[((b1 & 15) << 2) | (Number.isNaN(b2) ? 0 : b2 >> 6)];
    out += Number.isNaN(b2) ? '=' : B64[b2 & 63];
  }
  return out;
}

function dataUrlBase64(dataUrl: string): string {
  const comma = String(dataUrl || '').indexOf(',');
  return comma >= 0 ? String(dataUrl).slice(comma + 1) : String(dataUrl || '');
}

/* ---------------- 简易编辑器（EditorDesign） ---------------- */

async function collectSimpleFontSources(design: EditorDesignLike): Promise<FontSourceMap> {
  const sources: FontSourceMap = {};
  const scan = async (layers: EditorDesignLike['layers'], scope: 'light' | 'aod') => {
    for (let i = 0; i < layers.length; i += 1) {
      const layer: any = layers[i];
      if (!layer || layer.visible === false) continue;
      const font = layer.officialFont;
      if (!font || !Array.isArray(font.frames) || !font.frames.length) continue;
      const images: string[] = [];
      for (const frame of font.frames) {
        const url = await uriToDataUrl(String(frame?.dataUrl || ''));
        if (url) images.push(url);
      }
      if (!images.length) continue;
      const actual = dataUrlPngHeight(images[0]);
      /* FX-2665：简易日期层会拆成 <id>-month / -day / -weekday / 文字；官方字模键要按每个
         实际组件 id 登记、且只落到用途匹配的组件上（星期字模只给 weekday，数字字模给月/日）。
         以前只登记 layer.id：拆开的组件拿不到帧，或整层被错种类字模顶掉 → 表上退回内置小字模。 */
      const builtComponents = componentsOfLayer(layer, i);
      const list = builtComponents.length ? builtComponents : [];
      for (const built of list) {
        if (!built) continue;
        const need = officialKindFor(built);
        const fontKind = String(font.kind || 'digits');
        if (!need || need !== fontKind) continue;
        const key = sanitizeComponentId(built.id, i);
        /* FX-2704：息屏覆盖里同 id 换了官方字模/字体样式时，用独立的 `id:aod` 键
           （与 buildFontPlan / DesignFontExport 的 AOD 变体一致）；以前同 id 被亮屏优先跳过，
           息屏仍贴亮屏那套字模。 */
        const sourceKey = scope === 'aod' ? `${key}:aod` : key;
        if (scope === 'light' || !sources[sourceKey]) {
          /* FX-2708：简易编辑器的官方字模预览按原始帧像素格子绘制（与 fontSize 无关）；
             编译端必须沿用同一高度，否则源模板字模画布带留白时会被缩到 fontSize ⇒ 装表缩小。 */
          const nativeHeight = actual || Number(font.h) || Number(font.frames?.[0]?.h) || 0;
          sources[sourceKey] = {kind: fontKind, images, ...(nativeHeight > 0 ? {nativeHeight} : null)};
        }
      }
    }
  };
  await scan(design.layers || [], 'light');
  if (design.aod?.mode === 'custom' && Array.isArray(design.aod.layers)) await scan(design.aod.layers, 'aod');
  return sources;
}

type EditorDesignLike = {
  id?: string;
  name?: string;
  targetId?: string;
  layers: any[];
  aod?: {mode?: string; backgroundColor?: string; layers?: any[]};
  [key: string]: any;
};

async function renderSimpleBake(
  design: EditorDesignLike,
  screen: number,
): Promise<{
  backgroundPngBase64: string;
  background800PngBase64: string;
  foregroundPngBase64?: string;
  aodBackgroundPngBase64?: string;
  aodBackground800PngBase64?: string;
}> {
  const STATIC = new Set(['text', 'shape', 'image', 'bgImage']);
  const staticAll = (design.layers || []).filter((layer: any) => layer && layer.visible !== false && STATIC.has(String(layer.kind)));
  const foreground = staticAll.filter((layer: any) => (layer.kind === 'image' || layer.kind === 'bgImage')
    && String(layer.imageLayer || '') === 'foreground');
  const baked = staticAll.filter((layer: any) => !foreground.includes(layer));
  const out: {
    backgroundPngBase64: string;
    background800PngBase64: string;
    foregroundPngBase64?: string;
    aodBackgroundPngBase64?: string;
    aodBackground800PngBase64?: string;
  } = {backgroundPngBase64: '', background800PngBase64: ''};
  const bakeDesignFor = (layers: any[]): EditorDesignLike => ({
    ...design,
    layers,
    rawComponents: undefined,
    aod: {mode: 'custom', backgroundColor: '#000000', layers: []},
  });
  const renderAt = async (layers: any[], size: number, transparent = false): Promise<string> => {
    /* 2026-12-15（站长：装到表上背景没了 / 像像素字体）：官方导入稿往往没有静态文字/形状层，
       只有壁纸照片 + 官方字模。以前这里 `if (baked.length)` 才烘焙 ⇒ 没静态层时一张背景都不传，
       引擎回退成纯黑底。没有静态层也必须用同一渲染器烘背景（backgroundOnly 允许 0 组件）。 */
    const built = await buildWizardPayload(
      bakeDesignFor(layers) as any,
      size,
      transparent ? {transparentBackground: true} : (layers.length ? {} : {backgroundOnly: true}),
    );
    if (!built) throw new Error('静态层烘焙失败：设计稿为空');
    const rendered = await renderDesignPreview(built.payload);
    return dataUrlBase64(rendered.dataUrl);
  };
  /* 前景图层单独烘焙成一张 800×800 透明 PNG（编译链会把它做成 Fg.png，真的盖在时间上面）；
     以前 App 只把它算进背景烘焙又被 filter 掉，结果前景图装到表上直接消失。 */
  /* FX-2630：非官方源稿（纯简易自建稿）也与网页 bakeStaticForPublish 同链 —— 把动态数据层的
     默认/自选图标（步数 / 心率 / 卡路里）和单位烘进背景；否则画布/预览有图标、装表后消失。 */
  const renderBakeAt = async (layers: any[], size: number): Promise<string> => {
    const allDesign = bakeDesignFor(design.layers || []);
    /* 用全量设计构造 payload（动态层自选图标的素材才会进 assets）；再换回只含静态层的 design。 */
    let built = await buildWizardPayload(allDesign as any, size, {aod: false});
    if (!built) built = await buildWizardPayload(bakeDesignFor(layers) as any, size, {backgroundOnly: true});
    if (!built) throw new Error('静态层烘焙失败：设计稿为空');
    const fullJson = designJsonFromEditor(allDesign as any, {allowEmptyComponents: true}) as {ok?: boolean; design?: Record<string, any>};
    if (!fullJson?.ok || !fullJson.design) {
      throw new Error('静态层烘焙失败：设计稿为空');
    }
    /* FX-2631：静态组件从完整设计里筛（含组合日期拆出的「月 / 日」字面 text），
       不再只看原简易图层的 kind —— 否则那些字面层只进 bakeOverlay，不会被烘焙进背景。 */
    const staticComponents = (Array.isArray(fullJson.design.components) ? fullJson.design.components : [])
      .filter((c: any) => c && ['text', 'shape', 'image'].includes(String(c.type))
        && !(c.type === 'image' && (String(c.binding?.layer || '') === 'foreground' || c.style?.foreground === true)));
    const staticDesign = {...fullJson.design, components: staticComponents};
    const payload = built.payload as Record<string, any>;
    payload.design = staticDesign;
    payload.bakeMode = true;
    payload.bakeOverlay = {
      drawIcons: true,
      drawExtras: true,
      design: fullJson.design,
      templateFonts: null,
    };
    const rendered = await renderDesignPreview(payload as any);
    return dataUrlBase64(rendered.dataUrl);
  };
  if (foreground.length) out.foregroundPngBase64 = await renderAt(foreground, 800, true);
  out.backgroundPngBase64 = await renderBakeAt(baked, screen);
  out.background800PngBase64 = screen === 800 ? out.backgroundPngBase64 : await renderBakeAt(baked, 800);
  /* FX-2633：息屏静态层（文字/图片/形状）要烘进 AODbg（与网页 bakeAodStaticForPublish /
     完整编辑器 renderFullBake 同一条链）。以前简易编译只烘亮屏背景 ⇒ 息屏静态层全丢，
     手表睡眠模式只剩 AOD 纯色底（站长 2026-12-17 实测「息屏完全纯色」）。
     没有 AOD 静态层时返回空，让编译链按 AOD 底色/专属背景图生成。 */
  const renderAodBakeAt = async (size: number): Promise<string> => {
    /* V2-14：去掉 `design.aod.layers.length` 门禁 —— 「无 AOD / 继承亮屏 / 仅改息屏底色」
       也可能有要烘进 AODbg 的静态层（继承亮屏的 text/shape）或只需走真实 AOD 口径；
       是否真有静态层由 buildWizardPayload(aod:true) → aodPreviewDesign 后统一判定。 */
    const built = await buildWizardPayload(design as any, size, {aod: true});
    if (!built) return '';
    const aodDesign = built.payload.design as Record<string, any>;
    const staticComponents = (Array.isArray(aodDesign.components) ? aodDesign.components : [])
      .filter((c: any) => c && c.visible !== false
        && ['text', 'shape', 'image'].includes(String(c.type))
        && !(String(c.type) === 'image' && (String(c.binding?.layer || '') === 'foreground' || c.style?.foreground === true)));
    if (!staticComponents.length) return '';
    const payload = {...built.payload, design: {...aodDesign, components: staticComponents}, bakeMode: true};
    const rendered = await renderDesignPreview(payload as any);
    return dataUrlBase64(rendered.dataUrl);
  };
  const aodBaked = await renderAodBakeAt(screen);
  if (aodBaked) {
    out.aodBackgroundPngBase64 = aodBaked;
    out.aodBackground800PngBase64 = screen === 800 ? aodBaked : await renderAodBakeAt(800);
  }
  return out;
}

/** 从简易稿里保存的官方源文件清单重建原始底包（供原件直出/底稿素材/未建模键透传）。
 *  FX-2660：源包素材现在指向 pyyl-sources 快照的原始字节文件（entry-<i>.bin），
 *  这里用 8 路并发读回并保留原顺序 —— 原来顺序 332 次 exists+readFile 会把
 *  「正在编译…」卡在 0% 好几秒。 */
async function simpleSourceEntries(design: EditorDesignLike, screen: number): Promise<{path: string; data: Uint8Array}[]> {
  const files = Array.isArray((design as any).sourceEntries) ? (design as any).sourceEntries : [];
  const sourceDir = String((design as any).importMeta?.sourceDir || (design as any).importMeta?.sourceConfig?.dir || `watchface_${screen}x${screen}`).replace(/\/+$/, '');
  const dir = sourceDir || `watchface_${screen}x${screen}`;
  const slots: ({path: string; data: Uint8Array} | null)[] = new Array(files.length).fill(null);
  const readEntry = async (file: any): Promise<{path: string; data: Uint8Array} | null> => {
    const url = await uriToDataUrl(String(file?.dataUrl || ''));
    const comma = url.indexOf(',');
    if (comma < 0) return null;
    const bytes = decodeBase64(url.slice(comma + 1));
    const rawRel = String(file?.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    /* 严格 V2 07：已带源分辨率目录的条目原样保留（两尺寸同名异图不压成一个路径）。 */
    const rel = /^watchface_\d+x\d+\//.test(rawRel) ? rawRel : `${dir}/${rawRel}`;
    if (!rawRel || !bytes?.length) return null;
    return {path: rel, data: bytes};
  };
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < files.length) {
      const index = cursor;
      cursor += 1;
      slots[index] = await readEntry(files[index]).catch(() => null);
    }
  };
  await Promise.all(Array.from({length: Math.min(8, files.length)}, worker));
  const entries: {path: string; data: Uint8Array}[] = slots.filter((item): item is {path: string; data: Uint8Array} => Boolean(item));
  const srcCfg = (design as any).importMeta?.sourceConfig || {};
  const enc = new TextEncoder();
  if (srcCfg.text) entries.push({path: `${dir}/config.txt`, data: enc.encode(String(srcCfg.text))});
  if (srcCfg.aodText) entries.push({path: `${dir}/AODconfig.txt`, data: enc.encode(String(srcCfg.aodText))});
  const aodBgUrl = await uriToDataUrl(String((design as any).sourceAodBackgroundDataUrl || ''));
  const comma = aodBgUrl.indexOf(',');
  if (comma >= 0) {
    const bytes = decodeBase64(aodBgUrl.slice(comma + 1));
    if (bytes?.length) {
      /* 与完整编辑器 recon/导入一致：AOD 背景既落到目标布局，也登记成 design 引用的
         `assets/images/aod_bg_import.png`（否则 resolveImportSourceAssets 取不到 AOD 背景，
         简易编辑器编出来 AODbg 退回纯黑方块）。 */
      entries.push({path: 'assets/images/aod_bg_import.png', data: bytes});
      entries.push({path: `${dir}/AODbg.png`, data: bytes});
      const aodBgRef = /\[background_icon\]\s*=\s*([^\r\n]+)/.exec(String(srcCfg.aodText || ''));
      const aodBgRel = aodBgRef ? String(aodBgRef[1]).trim().replace(/\\/g, '/').replace(/^\/+/, '') : '';
      if (aodBgRel && !aodBgRel.startsWith('AODbg.png')) entries.push({path: `${dir}/${aodBgRel}`, data: bytes});
    }
  }
  return entries;
}

/**
 * 简易编辑器统一编译入口：EditorDesign → R01 设计包 + 静态层烘焙 + 引擎字模 → BIN。
 * 不再走旧 engine.compile（那是一条从空白 starter 重建的独立映射，和预览/网页都不是一套）。
 */
export async function compileSimpleDesign(
  design: EditorDesignLike,
  targetId: string,
  onProgress?: (ratio: number | null, label: string) => void,
  options?: {includeArchive?: boolean},
): Promise<CompileOutcome> {
  const requestedTarget = normalizeTargetId(targetId || design.targetId || 'pace-4');
  /* 旧草稿/外部导入可能带着已下线的 targetId；不能到编译最后一步才报「未知机型」爆红，
     收敛不到就按默认 PACE 4 继续（用户在安装页选的机型永远在 PUBLISH_MODELS 里）。 */
  const normalizedTarget = PUBLISH_MODELS.some(item => item.targetId === requestedTarget) ? requestedTarget : 'pace-4';
  const screen = targetResolution(normalizedTarget);
  onProgress?.(null, '正在准备设计稿…');
  /* FX-2631：用户从开源图标库选的远程字形（引擎字表没有）在导出前栅格成 PNG 资产，
     单加步数/心率图标与控件槽图标都能随包烘焙，不再丢失。 */
  design = await materializePaintedGlyphLayers(design, screen) as EditorDesignLike;
  /* 相册 JPEG/WebP 照片在打包前统一转 PNG（否则 bgphoto.jpg 与校验器要的 .png 对不上，安装爆红）。 */
  design = await normalizeEditorImagesToPng(design);
  onProgress?.(null, '正在生成设计稿…');
  const built = designJsonFromEditor(design as any, {
    targetId: normalizedTarget,
    name: design.name,
    /* 纯壁纸 / 纯色表盘（用户删光了元素）也能装：编译链有 staticMode 静态包路径。
       以前这里因为 components 为空直接抛「这一版没有任何可发布的元素」，安装页爆红。 */
    allowEmptyComponents: true,
  } as any) as {ok?: boolean; design?: Record<string, any>; backgroundAsset?: boolean; imageIds?: string[]; message?: string};
  if (!built?.ok || !built.design) throw new Error(built?.message || '这一版没有任何可发布的元素');
  /* 2026-12-15（对账：±1px 几何差）：网页发布前会把 466 编辑稿 `toAuthoringCoords(exact)`
     放大到 800；App 直接拿 800 源值，两者在取整上差 1px。这里补同一条 800→466→800 往返，
     与网页发布载荷同一口径（只动几何，不动数据量）。 */
  built.design = toAuthoringCoords(toEditorCoords(built.design as any), {exact: true}) as Record<string, any>;
  normalizeAppTemplateDefaultFonts(built.design);

  /* 2026-12-15（站长：官方模板/官方表盘导入后字体、字模、很多元素丢失）：
     带源稿快照的导入稿走完整编译链：在官方原稿上叠加简单图层改动 + 原始源文件底包，
     不再用简化模型重造整张表；没编辑过时与原表盘（Link/库 ZIP）同一条原件直出路径。 */
  const hybridDesign = buildHybridDesignFromSourceCore(design as any);
  if (!hybridDesign) {
    const requirement = sourceSnapshotRequirement(design as Record<string, any>);
    if (requirement.required) {
      throw new Error(`缺少原设计快照（${requirement.reason}），已禁止按简化图层重新编译覆盖原包；请重新导入源包。`);
    }
  }
  const slotImageByKey = simpleSlotImageMap(design);
  if (hybridDesign) {
    onProgress?.(null, '正在读取原表盘素材…');
    const sourceEntries = await simpleSourceEntries(design, screen);
    if (sourceEntries.length) {
      onProgress?.(null, '正在准备编译…');
      /* 混合稿背景（官方源背景 / 用户新换的照片）转成 data URL：renderFullBake 会用
         resolveImportSourceAssets 渲染背景，file:// 在这里读不到（会被判成缺素材→黑底）。 */
      const hybridBgDataUrl = design.backgroundImage ? await uriToDataUrl(String(design.backgroundImage)) : '';
      if (hybridBgDataUrl) hybridDesign.background = {...(hybridDesign.background || {}), dataUri: hybridBgDataUrl};
      /* FX-2322：混合稿（官方模板/表盘上做的简易改动）以前只交源包底稿，没把用户在简易编辑器里
         新选的壁纸（bgphoto）与新加的图片层（img-*）字节传给设计包 ⇒ 安装时报
         IMAGE_ASSET_MISSING。这里和下面的非混合分支共用同一份「从图层里收集图片」逻辑。 */
      const hybridAssets: {id: string; ext: string; bytes: Uint8Array}[] = [];
      const addHybridAsset = async (id: string, uri: unknown) => {
        const key = String(id || '').trim();
        if (!key) return;
        const bytes = await bytesOfUri(String(uri || ''));
        if (!bytes || !bytes.length) return;
        const ext = extOfUri(String(uri || ''));
        const hash = stableHash(bytes);
        const sameId = hybridAssets.find(a => a.id === key);
        if (sameId) {
          /* 同键同字节共享；同键异图不覆盖也不丢：确定性内容后缀并保留两份字节。 */
          if (sameId.bytes && stableHash(sameId.bytes) === hash) return;
          const disambiguated = `${key}__${hash.slice(0, 8)}`;
          if (!hybridAssets.some(a => a.id === disambiguated)) {
            hybridAssets.push({id: disambiguated, ext, bytes});
          }
          return;
        }
        hybridAssets.push({id: key, ext, bytes});
      };
      if (design.backgroundImage) await addHybridAsset('bgphoto', design.backgroundImage);
      /* FX-2657：用户确认烧屏风险后自选/更换的息屏壁纸，字节随包（assets/images/aod_bg_photo.png）。 */
      if ((design.aod as any)?.backgroundImage) await addHybridAsset(AOD_BG_IMAGE_ID, (design.aod as any).backgroundImage);
      const scanHybridImages = async (layers: any[]) => {
        for (let i = 0; i < layers.length; i += 1) {
          const layer: any = layers[i];
          if (!layer) continue;
          if ((layer.kind === 'image' || layer.kind === 'bgImage') && layer.imageId && layer.imageData) {
            await addHybridAsset(String(layer.imageId), layer.imageData);
          }
          if (layer.kind === 'slot' && layer.slotIcons && typeof layer.slotIcons === 'object') {
            for (const [metric, spec] of Object.entries(layer.slotIcons as Record<string, any>)) {
              if (spec?.image) await addHybridAsset(slotIconKey(layer, metric, String(spec.image)), spec.image);
            }
          }
          /* FX-2630：独立数据层自选官方 PNG 图标随包（assets/images/<base>.png）。 */
          if (layer.iconImage) await addHybridAsset(metricIconAssetBase(layer, i, layer.kind), layer.iconImage);
        }
      };
      await scanHybridImages(design.layers || []);
      if (design.aod?.mode === 'custom' && Array.isArray(design.aod.layers)) await scanHybridImages(design.aod.layers);
      const hybridProject = {
        name: design.name || '我的表盘',
        entries: sourceEntries,
        design: hybridDesign,
        manifest: (design as any).manifest || null,
      };
      /* FX-2665：源稿导入的简易稿里用户新选/换过的官方字模帧只存在简易图层上
         （sourceDesign 里的组件只有 sourceDir/id）——带给完整编译链，避免新官方字模没进包。 */
      const extraFontSources = await collectSimpleFontSources(design);
      return compileFullProject(hybridProject as any, normalizedTarget, onProgress, {
        publishMeta: (hybridDesign as any).publishMeta || null,
        slotIconImages: Object.fromEntries(slotImageByKey),
        extraFontSources,
        customBatteryFrames: customBatteryFramesOfDesign(design),
        simpleNativeOfficialFonts: true,
        ...(hybridAssets.length ? {extraAssets: hybridAssets} : null),
      });
    }
  }

  const assets: {id: string; ext: string; bytes: Uint8Array}[] = [];
  const addAsset = async (id: string, uri: unknown) => {
    const key = String(id || '').trim();
    if (!key) return;
    const bytes = await bytesOfUri(String(uri || ''));
    if (!bytes || !bytes.length) return;
    const hash = stableHash(bytes);
    const sameId = assets.find(a => a.id === key);
    if (sameId) {
      if (sameId.bytes && stableHash(sameId.bytes) === hash) return;
      const disambiguated = `${key}__${hash.slice(0, 8)}`;
      if (!assets.some(a => a.id === disambiguated)) assets.push({id: disambiguated, ext: extOfUri(String(uri || '')), bytes});
      return;
    }
    assets.push({id: key, ext: extOfUri(String(uri || '')), bytes});
  };
  if (built.backgroundAsset && design.backgroundImage) await addAsset('bgphoto', design.backgroundImage);
  if ((design.aod as any)?.backgroundImage) await addAsset(AOD_BG_IMAGE_ID, (design.aod as any).backgroundImage);
  const scanImages = async (layers: any[]) => {
    for (let i = 0; i < layers.length; i += 1) {
      const layer: any = layers[i];
      if (!layer) continue;
      if ((layer.kind === 'image' || layer.kind === 'bgImage') && layer.imageId && layer.imageData) {
        await addAsset(String(layer.imageId), layer.imageData);
      }
      if (layer.kind === 'slot' && layer.slotIcons && typeof layer.slotIcons === 'object') {
        for (const [metric, spec] of Object.entries(layer.slotIcons as Record<string, any>)) {
          if (spec?.image) await addAsset(slotIconKey(layer, metric, String(spec.image), i), spec.image);
        }
      }
      /* FX-2630：独立数据层自选官方 PNG 图标随包（distinct 资产 id 与 designFromEditor 一致）。 */
      if (layer.iconImage) await addAsset(metricIconAssetBase(layer, i, layer.kind), layer.iconImage);
    }
  };
  await scanImages(design.layers || []);
  if (design.aod?.mode === 'custom' && Array.isArray(design.aod.layers)) await scanImages(design.aod.layers);

  onProgress?.(null, '正在生成字模…');
  const srcTemplateId = String(
    (design as Record<string, any>)?.importMeta?.templateId
      || (built.design as Record<string, any>)?.importMeta?.templateId
      || '',
  ).trim();
  const hasSourceTemplate = /^\d{1,20}$/.test(srcTemplateId);
  const fontSources = await collectSimpleFontSources(design);
  const customBattery = customBatteryFramesOfDesign(design);
  const fontPlan = await buildFontPlan(built.design, fontSources, screen, !hasSourceTemplate, customBattery);
  const configAssetsNative = await collectConfigAssetsNative(built.design as Record<string, any>, screen).catch(() => ({}));
  /* FX-2704：把全部位图字库帧（默认/开源/上传字体现栅格 + 官方归一帧 + AOD 变体）生成并随
     设计源包一起写进 assets/fonts/<id>/；发布 / 服务端预览 / 其他设备安装再重编时不再退回
     内置小字模（预览数字大、装表变小 + 上传/开源字体丢字形的根因）。 */
  const packageFontAssets = await renderFontAssetsForPackage(
    built.design as Record<string, any>,
    fontPlan as unknown as Record<string, unknown>,
    {screen},
  );
  const designWithPackageFonts = packageFontAssets.design as Record<string, any>;

  onProgress?.(null, '正在烘焙静态层…');
  const bake = await renderSimpleBake(design, screen);
  if (bake.foregroundPngBase64) {
    const fgBytes = decodeBase64(bake.foregroundPngBase64);
    if (fgBytes?.length) assets.push({id: 'fgphoto', ext: 'png', bytes: fgBytes});
  }
  const isForegroundComponent = (component: any) => component && String(component.type) === 'image'
    && String(component.binding?.layer || '') === 'foreground';
  const packagingDesign: Record<string, any> = {
    ...designWithPackageFonts,
    components: (designWithPackageFonts.components || []).filter((component: any) => !isForegroundComponent(component)),
    ...(bake.foregroundPngBase64 ? {foreground: {imageId: 'fgphoto'}} : null),
  };
  let previewPng: Uint8Array | undefined;
  try {
    const full = await buildWizardPayload(design as any, 800, {at: PUBLISH_PREVIEW_AT, values: {}});
    if (full) {
      /* 同完整编辑器：预览字模按 800 归一化 + arc 圆裁（对账与网页 makePreviewPng 一致）。
         设计用编译同款 authoring 800（built.design，已做 800→466→800 往返），
         不用 buildWizardPayload 里那份简化层直接映射的几何/字体引用。 */
      try {
        const previewPlan = await buildFontPlan(built.design, fontSources, 800, !hasSourceTemplate, customBattery);
        const previewOfficial: Record<string, {kind: string; images: string[]; w: number; h: number; normalized?: boolean; baseWidth?: number}> = {};
        for (const [key, entry] of Object.entries(previewPlan.officialFonts || {})) {
          if (!entry?.dataUrls?.length) continue;
          /* 2026-12-15（对账）：这里给引擎的是**已归一化**的字模（蒙版/上色/描边已烘进去），
           标记 normalized=true，引擎预览直接按原生格子画 —— 否则会对已上色的蒙版帧
           再走一次 maskKey（亮度再乘一层 alpha），预览变暗（official-91f144… 实测）。 */
        previewOfficial[key] = {kind: entry.kind, images: entry.dataUrls, w: entry.w, h: entry.h, normalized: true, baseWidth: 800};
        }
        if (Object.keys(previewOfficial).length) (full.payload as any).officialFonts = previewOfficial;
      } catch { /* 预览字模失败保留原始帧 */ }
      (full.payload as any).design = previewDesignWithoutSourceControlIcons(built.design);
      (full.payload as any).roundMode = 'arc';
      (full.payload as any).sourceScreen = 800;
      const rendered = await renderDesignPreview(full.payload);
      previewPng = decodeBase64(dataUrlBase64(rendered.dataUrl));
    }
  } catch {
    /* 预览图失败不拦编译，退回占位。 */
  }

  onProgress?.(null, '正在打包设计包…');
  const slotIconCollect = await collectSlotIconFonts(
    packagingDesign.components || [],
    screen,
    assetId => slotImageByKey.get(assetId),
    {extraPages: [{page: 'aod', components: packagingDesign.modeOverrides?.aod?.components || packagingDesign.aod?.components || []}]},
  );
  const slotIconFonts = slotIconCollect.fonts;
  const slotIconWarnings = slotIconCollect.issues.map(formatControlIconIssue);
  const pkg = buildProjectPackageSimple(
    packagingDesign,
    design.name || '我的表盘',
    normalizedTarget,
    assets,
    previewPng,
    mergePackageFonts(packageFontAssets.fonts, slotIconFonts),
  );
  if (!pkg.ok || !pkg.zip) throw new Error(pkg.message || '打包失败');

  const result = await compilePackage(
    pkg.zip,
    normalizedTarget,
    onProgress,
    {
      backgroundPngBase64: bake.backgroundPngBase64,
      background800PngBase64: bake.background800PngBase64,
      ...(bake.aodBackgroundPngBase64 ? {aodBackgroundPngBase64: bake.aodBackgroundPngBase64} : null),
      ...(bake.aodBackground800PngBase64 ? {aodBackground800PngBase64: bake.aodBackground800PngBase64} : null),
      ...(previewPng ? {coverPngBase64: encodeBase64(previewPng)} : null),
      fontsNativeScreen: screen,
      fontPlan,
      ...(Object.keys(configAssetsNative).length ? {configAssetsNative} : null),
      ...(hasSourceTemplate ? {srcTemplateId} : null),
      ...(options?.includeArchive === true ? {includeArchive: true} : null),
    },
  );
  result.warnings = [
    ...(result.warnings || []),
    ...packageFontAssets.warnings,
    ...packageFontAssets.missing.map(id => `字库没生成：${id}`),
    ...slotIconWarnings,
  ];
  return {
    bytes: result.bytes,
    sha256: result.sha256,
    magic: result.magic,
    warnings: result.warnings,
    packageZip: pkg.zip,
    ...(result.archiveZip?.length ? {archiveZip: result.archiveZip} : null),
  };
}

/** 简易编辑器里用户选的控件槽图片图标（dataURL）；键与 designFromEditor 的 iconAssetId 同形。 */
function simpleSlotImageMap(design: EditorDesignLike): Map<string, string> {
  const map = new Map<string, string>();
  for (let index = 0; index < (design.layers || []).length; index += 1) {
    const layer: any = (design.layers || [])[index];
    if (!layer || layer.kind !== 'slot' || !layer.slotIcons || typeof layer.slotIcons !== 'object') continue;
    const rawId = String(layer.id || index);
    const componentId = rawId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `c${index}`;
    for (const [metric, spec] of Object.entries(layer.slotIcons as Record<string, any>)) {
      if (typeof spec?.image === 'string' && spec.image.startsWith('data:image/')) {
        const hashedKey = slotIconKey(layer, metric, spec.image, index);
        map.set(hashedKey, spec.image);
        map.set(`sloticons:${rawId}:${metric}`, spec.image);
        map.set(`sloticons:${componentId}:${metric}`, spec.image);
        map.set(`${rawId}:${metric}`, spec.image);
        map.set(`${componentId}:${metric}`, spec.image);
      }
    }
  }
  return map;
}

function buildProjectPackageSimple(
  design: Record<string, any>,
  name: string,
  targetId: string,
  assets: {id: string; ext: string; bytes: Uint8Array}[],
  previewPng?: Uint8Array,
  fonts: {id: string; frames: {name: string; bytes: Uint8Array}[]}[] = [],
): {ok: boolean; zip?: Uint8Array; message?: string} {
  return buildProjectPackage(
    {design, entries: [], name},
    {targetId, name, author: '', extraAssets: assets, fonts, ...(previewPng ? {previewPng} : null)},
  ) as {ok: boolean; zip?: Uint8Array; message?: string};
}

/**
 * 2026-12-15（站长：简易编辑器控件槽图标预览有、装表后不变）：
 * 把用户自选/默认的控件槽图标画成目标屏 PNG，按固件约定放进 `assets/fonts/ctl_<指标>/00.png`。
 * 编译链（DesignCorosCompile）看到 `fonts.get('ctl_<prefix>')` 才会写
 * `control_<prefix>_icon = studio\ctl_<prefix>\00.png`；以前 App 只画在预览里，所以装表没变。
 *
 * 这是**可选能力**：任何一枚画不出来都只跳过这一枚，不拖垮整单编译。
 * 固件字体目录命名契约：fontId = `ctl_${prefix}`（由 ControlSlotIcons 生成并写入 assets/fonts/ctl_<prefix>/00.png）。
 */
async function collectSlotIconFonts(
  components: Record<string, any>[],
  screen: number,
  imageOf: (assetId: string) => string | undefined,
  options: {
    page?: string;
    extraPages?: {page: string; components: Record<string, any>[]; hasAsset?: (assetId: string) => boolean}[];
  } = {},
) {
  /* V2 10：规划/逐槽渲染/逐项错误都在 ControlSlotIcons.mjs（唯一真源）；这里只注入 App 的
     WebView 渲染器与图标库加载器。不再整组吞成空数组：单槽失败只记本槽。 */
  const pages = [{page: options.page || 'light', components: components || []}, ...(options.extraPages || [])];
  return collectControlSlotIconFonts({
    pages,
    screen,
    imageOf: imageOf as any,
    defaultGlyphOf: defaultControlIconGlyph as any,
    resolveGlyphPaint: async (glyph: string) => {
      let paint: any = getIconPaint(glyph);
      if (!paint) {
        try {
          const [loaded] = await fetchIconsByIds([glyph]);
          if (loaded?.paint) registerIconPaint(loaded.id, loaded.paint);
          paint = loaded?.paint || getIconPaint(glyph);
        } catch {
          paint = null;
        }
      }
      return paint;
    },
    renderIconPng: async (payload: any) => renderIconPng(payload),
  });
}
/* ---------------- 完整编辑器（EditorProject） ---------------- */

export type FullProject = {
  name: string;
  entries: {path: string; data: Uint8Array}[];
  design: Record<string, any>;
  manifest?: Record<string, any> | null;
  [key: string]: any;
};

const BAKE_TYPES = new Set(['text', 'image', 'shape']);

/**
 * FX-2707（站长：预览里数字巨大、装上表后所有数字缩水——货不对板）：
 * R01 设计包的官方字模帧只在 `assets/fonts/<fontId>/NN.png`（发布/简易编译时写进去），
 * `design.json` 里只留 `style.officialFont` 元数据。以前安装/详情页/创作中心重编走
 * `collectFullFontSources`，只认源包 importMeta 与外部 extra，**不读包内字库目录** ⇒
 * 所有官方字模时间/心率/步数都退回内置极小的 `studio/df_*` 模板字模。
 * 这里把包内已烘焙的官方帧按回各自 officialKey；标记 prebaked 以免再上色/描边。
 */
function collectPackageFontImages(entries: {path: string; data: Uint8Array}[]): Map<string, string[]> {
  const byDir = new Map<string, {index: number; dataUrl: string}[]>();
  for (const entry of entries || []) {
    const m = /^assets\/fonts\/([A-Za-z0-9_-]{1,80})\/(\d+)\.png$/i.exec(String(entry?.path || '').replace(/\\/g, '/'));
    if (!m || !entry?.data?.length) continue;
    const list = byDir.get(m[1]) || [];
    list.push({index: Number(m[2]), dataUrl: `data:image/png;base64,${encodeBase64(entry.data)}`});
    byDir.set(m[1], list);
  }
  const out = new Map<string, string[]>();
  for (const [dir, list] of byDir) {
    out.set(dir, list.sort((a, b) => a.index - b.index).map(item => item.dataUrl));
  }
  return out;
}

function collectPackageOfficialFontSources(design: Record<string, any>, entries: {path: string; data: Uint8Array}[]): FontSourceMap {
  const sources: FontSourceMap = {};
  const dirs = collectPackageFontImages(entries);
  const add = (key: string, kind: string, dir: string) => {
    if (!key || sources[key]) return;
    const images = dirs.get(dir);
    if (!images?.length) return;
    sources[key] = {kind: String(kind || 'digits'), images, prebaked: true};
  };
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    if (!component || typeof component !== 'object' || !component.id) continue;
    const id = String(component.id);
    const style = component.style && typeof component.style === 'object' ? component.style : {};
    const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : null;
    if (!official) continue;
    const kind = officialKindFor(component);
    const baseFontId = String(style.fontId || '').trim() || fontIdForComponent(component);
    add(id, kind, baseFontId);
    if (kind === 'digits' && style.slotFonts && typeof style.slotFonts === 'object') {
      for (const level of ['high', 'low']) {
        if (String(style.slotFonts?.[level]?.id || '').trim()) add(`${id}:${level}`, 'digits', `${baseFontId}__${level}`);
      }
    }
    const aodId = String(style.aodFontId || '').trim();
    if (/^[A-Za-z0-9_-]{1,64}$/.test(aodId)) add(`${id}:aod`, 'digits', aodId);
    const langTable = style.langFonts && typeof style.langFonts === 'object' ? style.langFonts[kind] : null;
    if (langTable && typeof langTable === 'object') {
      for (const lang of Object.keys(langTable)) {
        const langId = String(langTable[lang]?.id || '').trim();
        if (/^[A-Za-z0-9_-]{1,64}$/.test(langId)) add(`${id}:${kind}:${lang}`, kind, `${langId}__${kind}_${lang}`);
      }
    }
  }
  const baseFontIds = new Set<string>();
  const baseById = new Map<string, Record<string, any>>();
  for (const component of Array.isArray(design?.components) ? design.components : []) {
    const fid = String(component?.style?.fontId || '').trim();
    if (fid) baseFontIds.add(fid);
    if (component?.id) baseById.set(String(component.id), component);
  }
  const overrides = Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : [];
  for (const override of overrides) {
    if (!override || typeof override !== 'object' || !override.id) continue;
    const fid = String(override.style?.fontId || '').trim();
    if (!fid.startsWith('f_aod_') || baseFontIds.has(fid) || !override.style?.officialFont) continue;
    const base = baseById.get(String(override.id)) || {};
    const effective = {
      ...base,
      ...override,
      type: override.type || base.type,
      style: {...(base.style || {}), ...(override.style || {})},
      binding: {...(base.binding || {}), ...(override.binding || {})},
    };
    add(`${String(override.id)}:aod`, officialKindFor(effective), fid);
  }
  return sources;
}

function collectFullFontSources(
  design: Record<string, any>,
  project: FullProject,
  extra?: {id?: string; frames?: {dataUrl?: string; w?: number; h?: number}[]},
  nativeTemplateFonts = false,
): FontSourceMap {
  const sources: FontSourceMap = {};
  try {
    const resolved = resolveImportSourceAssets({design, entries: project.entries as any}) as {
      officialFonts?: Record<string, {kind?: string; images?: string[]; w?: number; h?: number}>;
    };
    for (const [key, entry] of Object.entries(resolved.officialFonts || {})) {
      const images = Array.isArray(entry?.images) ? entry.images.map(String).filter(Boolean) : [];
      if (!images.length) continue;
      /* FX-2708：简易编辑器预览直接用源模板原始帧像素格子（entry.w/h）；编译侧同样保留原始帧高。 */
      const nativeHeight = nativeTemplateFonts
        ? (dataUrlPngHeight(images[0]) || Number(entry?.h) || 0)
        : 0;
      sources[key] = {
        kind: String(entry?.kind || 'digits'),
        images,
        ...(nativeHeight > 0 ? {nativeHeight} : null),
      };
    }
  } catch {
    /* 没有源包素材就继续用外部字模（例如编辑器里选的官方字库）。 */
  }
  if (extra?.id && Array.isArray(extra.frames) && extra.frames.length) {
    const images = extra.frames.map(frame => String(frame?.dataUrl || '')).filter(Boolean);
    if (images.length) {
      const nativeHeight = nativeTemplateFonts
        ? (dataUrlPngHeight(images[0]) || Number(extra.frames[0]?.h) || 0)
        : 0;
      for (const component of design.components || []) {
        if (String(component?.style?.officialFont?.id || '') === String(extra.id)) {
          const id = String(component.id || '');
          if (id && !sources[id]) {
            sources[id] = {
              kind: String(component?.style?.officialFont?.kind || 'digits'),
              images,
              ...(nativeHeight > 0 ? {nativeHeight} : null),
            };
          }
        }
      }
    }
  }
  /* FX-2707：包里自带的官方字库帧（assets/fonts/<fontId>）补齐官方字模，缺的才补，不覆盖源包原帧。 */
  try {
    const packaged = collectPackageOfficialFontSources(design, project.entries || []);
    for (const [key, entry] of Object.entries(packaged)) {
      if (!sources[key]) sources[key] = entry;
    }
  } catch {
    /* 包内字库异常不影响其它来源。 */
  }
  return sources;
}

/** 动态组件里有没有要烘进背景的静态图标（与网页 face-editor.js#needsIconBake 同一判据）。 */
function needsIconBake(components: any[]): boolean {
  return components.some((c) => {
    if (!c || c.visible === false) return false;
    if (!['number', 'heartRate', 'battery'].includes(String(c.type))) return false;
    if (c.type === 'battery' && String(c.binding?.iconMode || '') !== 'static') return false;
    const defaults = (DESIGN_TYPE_DEFAULTS as Record<string, any>)[c.type] || {binding: {}};
    const binding = {...(defaults.binding || {}), ...(c.binding || {})};
    if (String(binding.metric || '') === 'complication') return false;
    /* 2026-12-16：状态类（久坐 / HRV…）走 iconSet/固件目录，不烘进背景；否则官方表盘
       （如 FOCUS）只因久坐层 showIcon=true 就被重烘背景，源背景里的图标/壁纸直接变黑底。 */
    if (String(binding.metric || '').startsWith('status_')) return false;
    if (c.style?.iconSet || c.binding?.iconSet) return false;
    return binding.showIcon === true;
  });
}

/** 时间冒号 / 单位文本（与网页 face-editor.js#needsExtrasBake 同一判据）。 */
/** 预览图用：去掉 ImportSourceAssets 给源包控件槽图标补的 `controlIcons` 条目，
 *  让源包图标走 passthrough 那一层（网页 makePreviewPng 的 doc.design 没有 controlIcons，
 *  先 renderDesign 再 drawPassthrough；App 若两处都画会叠成两枚）。用户自选图标保留。 */
function previewDesignWithoutSourceControlIcons(design: Record<string, any>): Record<string, any> {
  const components = Array.isArray(design?.components) ? design.components : [];
  let touched = false;
  const next = components.map((component: any) => {
    const icons = component?.style?.controlIcons;
    if (!icons || typeof icons !== "object") return component;
    const kept: Record<string, any> = {};
    let removed = false;
    for (const [metric, entry] of Object.entries(icons)) {
      const assetId = String((entry as any)?.iconAssetId || "");
      const glyph = String((entry as any)?.iconGlyph || "");
      if (entry && typeof entry === "object" && !glyph.trim() && assetId.startsWith("recovered/")) {
        removed = true;
        continue;
      }
      kept[metric] = entry;
    }
    if (!removed) return component;
    touched = true;
    return {...component, style: {...component.style, controlIcons: kept}};
  });
  return touched ? {...design, components: next} : design;
}

function needsExtrasBake(components: any[]): boolean {
  return components.some((c) => {
    if (!c || c.visible === false) return false;
    if (c.type === 'time') {
      const defaults = (DESIGN_TYPE_DEFAULTS as Record<string, any>).time || {binding: {}};
      const binding = {...(defaults.binding || {}), ...(c.binding || {})};
      const part = binding.part === 'hours' || binding.part === 'minutes' || binding.part === 'seconds' ? binding.part : 'hourMinute';
      return part === 'hourMinute';
    }
    if (c.type === 'number' || c.type === 'heartRate') return c.binding?.showUnit === true;
    return false;
  });
}

async function renderFullBake(
  project: FullProject,
  design: Record<string, any>,
  screen: number,
): Promise<{
  backgroundPngBase64: string;
  background800PngBase64: string;
  foregroundPngBase64?: string;
  aodBackgroundPngBase64?: string;
  aodBackground800PngBase64?: string;
}> {
  /* 与网页 bakeStaticForPublish 逐项同口径：隐藏组过滤 → 投影三层 → 分 baked/dynamic/foreground；
     有 baked / 图标烘焙 / 单位烘焙 / 控件槽自定义图时，浏览器 canvas 烘 目标 + 800 两张背景。 */
  const visibleDesign = filterHiddenGroupsForPublish(design);
  const all = withProjectedLayers(visibleDesign) as Record<string, any>;
  const withoutLayerArrays = (value: Record<string, any>) => {
    const out = {...value};
    delete out.sprites;
    delete out.backgroundElements;
    delete out.nativeData;
    return out;
  };
  const allComponents = Array.isArray(all.components) ? all.components : [];
  const isStatic = (c: any) => c && c.visible !== false && c.binding?.previewOnly !== true
    && BAKE_TYPES.has(String(c.type));
  const isForeground = (c: any) => c && String(c.type) === 'image'
    && (String(c.binding?.layer || '') === 'foreground' || c.style?.foreground === true);
  const baked: any[] = [];
  const dynamic: any[] = [];
  const foreground: any[] = [];
  for (const c of allComponents) {
    if (c?.binding?.previewOnly === true) continue;
    if (isForeground(c)) foreground.push(c);
    else if (BAKE_TYPES.has(String(c?.type))) baked.push(c);
    else dynamic.push(c);
  }
  const iconBake = needsIconBake(dynamic);
  const slotImageBake = dynamic.some((c: any) => Boolean(c?.style?.slotImage?.imageId));
  const extraBake = needsExtrasBake(dynamic);
  const out: {
    backgroundPngBase64: string;
    background800PngBase64: string;
    foregroundPngBase64?: string;
    aodBackgroundPngBase64?: string;
    aodBackground800PngBase64?: string;
  } = {backgroundPngBase64: '', background800PngBase64: ''};
  const renderTransparent = async (components: any[]): Promise<string> => {
    const fgDesign = {
      ...design,
      components,
      sprites: [],
      backgroundElements: [],
      nativeData: [],
    };
    const payload = buildRenderPayload({...project, design: fgDesign} as any, 800);
    payload.design = {
      ...payload.design,
      background: {color: '#00000000', opacity: 0, imageId: null, gradient: null},
    };
    const rendered = await renderDesignPreview(payload);
    return dataUrlBase64(rendered.dataUrl);
  };
  if (foreground.length) out.foregroundPngBase64 = await renderTransparent(foreground);
  if (baked.length || foreground.length || iconBake || extraBake || slotImageBake) {
    /* bakeDesign ?????????????????????? bakedDesign? */
    const bakedDesign = withoutLayerArrays({...all, components: baked});
    const bakeDesign = withoutLayerArrays({...all});
    const overlayDesign = withoutLayerArrays({...all, components: dynamic});
    const renderAt = async (size: number): Promise<string> => {
      const payload = buildRenderPayload({...project, design: bakeDesign} as any, size);
      payload.design = bakedDesign;
      payload.bakeMode = true;
      if (iconBake || extraBake) {
        payload.bakeOverlay = {
          drawIcons: iconBake,
          drawExtras: extraBake,
          design: overlayDesign,
          templateFonts: null,
        };
      }
      const rendered = await renderDesignPreview(payload);
      return dataUrlBase64(rendered.dataUrl);
    };
    out.backgroundPngBase64 = await renderAt(screen);
    out.background800PngBase64 = screen === 800 ? out.backgroundPngBase64 : await renderAt(800);
  }
  /* 2026-12-15（对账补齐）：息屏静态层（文字/图片/形状）也按网页 bakeAodStaticForPublish
     同一口径烘成 aodBackgroundPng —— 以前 App 不烘 AOD 背景，息屏静态文字/图片装表后消失。 */
  try {
    /* V2-14：与 aodPreviewDesign / 网页口径统一：无自有 AOD 背景强制纯黑（不能把亮屏壁纸/底色
       烘进 AODbg）、onlySelected 生效、前景图/sprites/backgroundElements 排除，再按静态层筛。
       以前直接用 applyModeOverrides ⇒ 继承亮屏背景被烘进息屏，且 onlySelected/前景排除口径分叉。 */
    const aodView = aodPreviewDesign(filterHiddenGroupsForPublish(design)) as Record<string, any>;
    const aodAll = withProjectedLayers(aodView) as Record<string, any>;
    const aodBaked = ((aodAll.components || []) as any[]).filter((c: any) => isStatic(c) && !isForeground(c));
    if (aodBaked.length) {
      const aodDesign = withoutLayerArrays({...aodAll, components: aodBaked});
      const renderAodAt = async (size: number): Promise<string> => {
        const payload = buildRenderPayload({...project, design: {...aodAll}} as any, size);
        payload.design = aodDesign;
        payload.bakeMode = true;
        const rendered = await renderDesignPreview(payload);
        return dataUrlBase64(rendered.dataUrl);
      };
      out.aodBackgroundPngBase64 = await renderAodAt(screen);
      out.aodBackground800PngBase64 = screen === 800 ? out.aodBackgroundPngBase64 : await renderAodAt(800);
    }
  } catch {
    /* AOD 烘焙失败不拦整单：退回无 AOD 静态层（与以前行为一致）。 */
  }
  return out;
}

/** 2026-12-15（对账）：配置图标替换帧 —— 与网页 buildConfigAssetNativeFrames 同口径。
    目标布局与 800 各出一份（engine canvas drawImage 默认 smoothing，编译原字节拷贝）。 */
async function collectConfigAssetsNative(
  design: Record<string, any>,
  screen: number,
): Promise<Record<string, {screen: number; width: number; height: number; dataUrl: string}>> {
  const screens = screen === 800 ? [800] : [screen, 800];
  const requests: {key: string; screen: number; width: number; height: number; dataUrl: string}[] = [];
  for (const px of screens) {
    let plan: any;
    try {
      plan = configAssetPlan(design, {screen: px});
    } catch {
      continue;
    }
    for (const item of Array.isArray(plan?.items) ? plan.items : []) {
      if (item.action !== 'replace' || !item.replacement?.dataUrl) continue;
      const width = Math.max(1, Math.round(Number(item.width) || 0));
      const height = Math.max(1, Math.round(Number(item.height) || 0));
      if (!width || !height) continue;
      requests.push({key: String(item.key || ''), screen: px, width, height, dataUrl: String(item.replacement.dataUrl)});
    }
  }
  if (!requests.length) return {};
  const urls = await renderScaledPngs(requests.map(r => ({dataUrl: r.dataUrl, width: r.width, height: r.height})));
  const out: Record<string, {screen: number; width: number; height: number; dataUrl: string}> = {};
  requests.forEach((req, index) => {
    const dataUrl = String(urls[index] || '');
    if (!req.key || !dataUrl.startsWith('data:image/png;base64,')) return;
    const entry = {screen: req.screen, width: req.width, height: req.height, dataUrl};
    if (req.screen === screen) out[req.key] = entry;
    else out[`${req.key}__${req.screen}`] = entry;
  });
  return out;
}

function fontIdOfComponent(component: any): string {
  const raw = String(component?.id || '');
  if (!raw) return '';
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 58);
  return safe ? `f_${safe}` : '';
}

function pngDimsFromDataUrl(url: string): {width: number; height: number} {
  try {
    const bytes = decodeBase64(dataUrlBase64(url));
    if (bytes.length >= 24) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return {width: view.getUint32(16), height: view.getUint32(20)};
    }
  } catch {
    /* 读不到尺寸返回 0 */
  }
  return {width: 0, height: 0};
}

type ExtraCompileAssets = {
  fonts: {id: string; frames: {name: string; bytes: Uint8Array}[]}[];
  extraFiles: {name: string; bytes: Uint8Array}[];
  batteryFontIds: Record<string, string>;
};

/**
 * 2026-12-15（对账工具查出的 3 个缺口，网页 getPublishPayload 一直有、App 没有）：
 *   ① 电量 12 帧：网页把导入源帧按 batteryFrameSizingPlan 缩到目标屏并出 `<fontId>__battery`；
 *   ② 天气 41 帧日/夜：网页 prepareIconSetsForPublish 把源包天气帧按 iconAt.size 缩到目标屏；
 *   ③ 状态图标 icons/c_stateIcon_*.png：网页 buildStateIconsForDesign 按 screen/frame.screen 缩放后随包。
 * 这里用已有引擎 normalizeOfficialFont（canvas 在 WebView 里）缩放成 PNG 帧/文件，随设计包进编译链。
 */
async function collectFullCompileExtras(
  design: Record<string, any>,
  project: FullProject,
  screen: number,
): Promise<ExtraCompileAssets> {
  const out: ExtraCompileAssets = {fonts: [], extraFiles: [], batteryFontIds: {}};
  let resolved: any;
  try {
    resolved = resolveImportSourceAssets({design, entries: project.entries as any});
  } catch {
    return out;
  }
  const scaleUnit = screen > 0 ? screen / 800 : 1;
  const addScaledFont = async (id: string, frames: string[], height: number): Promise<boolean> => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !frames.length || !(height > 0)) return false;
    if (out.fonts.some(f => f.id === id)) return true;
    try {
      const norm = await normalizeOfficialFont(frames, Math.max(1, Math.round(height)), {});
      const dataUrls = norm.dataUrls || [];
      if (!dataUrls.length) return false;
      out.fonts.push({
        id,
        frames: dataUrls.map((dataUrl, index) => ({
          name: `${String(index).padStart(2, '0')}.png`,
          bytes: decodeBase64(dataUrlBase64(dataUrl)),
        })),
      });
      return true;
    } catch {
      return false;
    }
  };

  /* ① 电量 12 帧 */
  for (const component of (design.components || []) as any[]) {
    if (!component || component.type !== 'battery') continue;
    const binding = component.binding || {};
    const style = component.style || {};
    if (String(binding.iconMode || '') === 'static') continue;
    if (binding.showIcon === false) continue;
    const baseId = fontIdOfComponent(component);
    if (!baseId) continue;
    const srcFrames: string[] = resolved.batteryFrames?.get?.(component.id) || [];
    if (!srcFrames.length) continue;
    const metas = srcFrames.map(url => pngDimsFromDataUrl(url)).filter(d => d.width > 0 && d.height > 0);
    if (!metas.length) continue;
    let height = 0;
    /* 2026-12-16：官方导入稿的电量图标原始帧高存在 style.iconAt.size（800 母版 px）。
       源包电池帧可能是一整条 800×310 的电量弧（FOCUS）/476×185（FLOWING），必须按源尺寸缩放；
       以前按数字字号 fontSize 算高度（41 → 20px），装到表上电量图标缩成小点、与 Link 不一致。 */
    const iconAtSize = Number(style.iconAt?.size) || 0;
    if (iconAtSize > 0) {
      height = Math.max(1, Math.round(iconAtSize * (screen > 0 ? screen / 800 : 1)));
    } else {
      try {
        const plan = batteryFrameSizingPlan(metas, style, screen) as {width: number; height: number}[];
        height = Math.max(1, Math.round(Number(plan?.[0]?.height) || 0));
      } catch {
        height = Math.max(1, Math.round((Number(style.fontSize) || 40) * scaleUnit * (Number(style.iconScale) || 1)));
      }
    }
    if (!height) continue;
    if (await addScaledFont(`${baseId}__battery`, srcFrames, height)) {
      out.batteryFontIds[String(component.id)] = baseId;
    }
  }

  /* ② 天气图标集（日 / 夜，41 帧） */
  const iconSetHeights = new Map<string, number>();
  for (const component of (design.components || []) as any[]) {
    const set = component?.style?.iconSet;
    if (!set || component.visible === false) continue;
    const statusKind = String(set.kind || '').startsWith('status_');
    const on = statusKind ? true
      : set.kind === 'weather' ? component.binding?.showWeatherIcon === true
        : set.kind === 'sunrise' ? component.binding?.showSunriseIcon === true
          : set.kind === 'sunset' ? component.binding?.showSunsetIcon === true : false;
    if (!on) continue;
    const iconScale = Number(component.style?.iconScale) || 1;
    const box = component.box || {};
    const declaredH = Number(component.style?.iconAt?.size) || 0;
    /* FX-2626 / FX-2627：状态帧层（久坐/睡眠 HRV/风向等）的组件盒就是源帧的整框；
       以前套用文字槽的 0.72/0.28 估算，久坐图标被缩到约 28%。算式抽到 StatusFramePlan.mjs，
       Node 测试直接调用同一份实现（不再正则读源码）。 */
    const height = statusFrameHeight({
      statusKind,
      box,
      iconScale,
      declaredH,
      scaleUnit,
    });
    const refs: any[] = [];
    if (set.kind === 'weather') {
      refs.push(set.day, set.night);
      if (set.styles && typeof set.styles === 'object') {
        for (const pair of Object.values(set.styles) as any[]) refs.push(pair?.day, pair?.night);
      }
    } else {
      refs.push(set.day, set.night, set.set);
      if (set.states && typeof set.states === 'object') refs.push(...Object.values(set.states));
    }
    for (const ref of refs) {
      const id = String(ref?.id || '').trim();
      if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && !iconSetHeights.has(id)) iconSetHeights.set(id, height);
    }
  }
  for (const [id, height] of iconSetHeights) {
    const asset = resolved.assets?.get?.(id);
    const frames = Array.isArray(asset?.frames) ? asset.frames.map(String) : [];
    if (!frames.length) continue;
    await addScaledFont(id, frames, height);
  }

  /* ③ 状态图标 icons/c_stateIcon_<id>-<on|off>.png */
  for (const component of (design.components || []) as any[]) {
    if (!component || component.type !== 'stateIcon') continue;
    const plan = stateIconPlan(component) as {on?: any; off?: any; mode?: any};
    for (const frame of [plan.on, plan.off, plan.mode]) {
      if (!frame || !frame.assetId) continue;
      const asset = resolved.assets?.get?.(frame.assetId);
      let dataUrl = String(asset?.frames?.[0] || '');
      if (!dataUrl) {
        const rel = String(frame.assetId).replace(/^watchface_\d+x\d+\//, '');
        const entry = (project.entries || []).find((e: any) => {
          const p = String(e?.path || '').replace(/\\/g, '/');
          return p === frame.assetId || p.endsWith('/' + rel) || p.endsWith('/' + rel.split('/').pop());
        });
        if (entry?.data?.length) dataUrl = `data:image/png;base64,${bytesToBase64(entry.data)}`;
      }
      if (!dataUrl) continue;
      const dim = pngDimsFromDataUrl(dataUrl);
      /* FX-2626 / FX-2627：同分辨率时原样带源 PNG 字节（不再过 canvas 重采样/上色），
         状态图标颜色/尺寸与源表一致；跨分辨率才归一化缩放。口径在 StatusFramePlan.mjs。 */
      const planned = await planStateIconFrame({
        frame,
        dataUrl,
        screen,
        dataUrlHeight: dim.height,
        dataUrlBase64: (url: string) => {
          const comma = String(url || '').indexOf(',');
          return comma >= 0 ? String(url).slice(comma + 1) : String(url || '');
        },
        decodeBase64,
        normalize: async (frames: string[], targetH: number) => {
          try {
            const norm = await normalizeOfficialFont(frames, targetH, {});
            return norm.dataUrls?.[0] || '';
          } catch {
            /* 单张缩放失败不影响其它素材 */
            return '';
          }
        },
      });
      if (planned?.bytes?.length) out.extraFiles.push({name: planned.name, bytes: planned.bytes});
    }
  }
  return out;
}

/** 打包前把 App 设计稿里与网页发布同口径的字段补齐（电量字体引用 / 扁平语言字模 id）。 */
function prepareComponentForCompile(component: any, extras: ExtraCompileAssets): any {
  if (!component || typeof component !== 'object') return component;
  let style = component.style && typeof component.style === 'object' ? {...component.style} : component.style;
  let changed = false;
  if (component.type === 'battery' && extras.batteryFontIds[String(component.id || '')]) {
    style = {...(style || {}), batteryIconFontId: extras.batteryFontIds[String(component.id || '')]};
    changed = true;
  }
  const langFonts = style && typeof style.langFonts === 'object' && !Array.isArray(style.langFonts) ? style.langFonts : null;
  if (langFonts) {
    const baseId = fontIdOfComponent(component);
    let touched = false;
    const next: Record<string, any> = {};
    for (const [role, value] of Object.entries(langFonts as Record<string, any>)) {
      if (value && typeof value === 'object' && typeof value.id === 'string') {
        next[role] = {...value, id: baseId};
        touched = true;
      } else {
        next[role] = value;
      }
    }
    if (touched) {
      style = {...(style || {}), langFonts: next};
      changed = true;
    }
  }
  return changed ? {...component, style} : component;
}

/**
 * 完整编辑器统一编译入口：与网页 getPublishPayload 同口径
 * （静态层烘焙 / 用源包底稿 / 用源包字模生成随包字模 / 发布设计包给引擎 compilePackage）。
 */
export async function compileFullProject(
  project: FullProject,
  targetId: string,
  onProgress?: (ratio: number | null, label: string) => void,
  options: {
    extraOfficialFont?: {id?: string; frames?: {dataUrl?: string; w?: number; h?: number}[]};
    publishMeta?: Record<string, any> | null;
    /** 简易稿导入官方包时，用户自选控件槽图片的 dataURL（键同 iconAssetId）。 */
    slotIconImages?: Record<string, string>;
    author?: string;
    /** FX-2322：简易稿在官方源稿上新加/换过的图片字节（壁纸 bgphoto、img-* 图层等）。 */
    extraAssets?: {id: string; ext: string; bytes: Uint8Array}[];
    /** FX-2665：简易稿图层上用户选/换的官方字模帧（组件 id → dataURL 帧）。 */
    extraFontSources?: FontSourceMap;
    /** FX-2675：简易稿自定义电量 12 帧（组件 id → 12 帧 dataURL）。 */
    customBatteryFrames?: Map<string, string[]>;
    /** FX-2707：让引擎把编译生成的 COROS 表盘 ZIP 一并回传（反馈附件用）。 */
    includeArchive?: boolean;
    /** FX-2708：简易编辑器预览按原始帧像素贴图；开启后官方字模保留原始帧高（不按 fontSize 缩放）。 */
    simpleNativeOfficialFonts?: boolean;
  } = {},
): Promise<CompileOutcome> {
  const normalizedTarget = normalizeTargetId(targetId);
  const screen = targetResolution(normalizedTarget);
  onProgress?.(null, '正在准备字模…');
  /* 与网页发布同一口径：466 编辑稿→800 exact。App 的工程设计也按同一条往返对齐，
     否则 source 800 原值会让周/月/状态位置比网页多/少 1px。 */
  const clean = toAuthoringCoords(
    toEditorCoords(normalizeDesignForPublish(project.design).design as Record<string, any>),
    {exact: true},
  ) as Record<string, any>;
  normalizeAppTemplateDefaultFonts(clean);
  /* 2026-12-18：完整编辑器的本机照片同样转真 PNG —— 设计包内图片资产统一 .png，
     避免 jpg/webp 在服务端或编译链再撞 IMAGE_ASSET_MISSING / *_UNSUPPORTED。 */
  if (clean.background && typeof clean.background === 'object' && typeof clean.background.dataUri === 'string' && clean.background.dataUri) {
    const png = await normalizeImageUriToPng(clean.background.dataUri, 800);
    if (png) clean.background = {...clean.background, dataUri: png};
  }
  if (Array.isArray(clean.components)) {
    clean.components = await Promise.all((clean.components as any[]).map(async (component: any) => {
      const localUri = component?.style?.localUri;
      if (typeof localUri !== 'string' || !localUri) return component;
      const png = await normalizeImageUriToPng(localUri, 800);
      return png && png !== localUri ? {...component, style: {...component.style, localUri: png}} : component;
    }));
  }
  /* FX-2630：extraAssets（简易稿自选图标 / 新图）也要进渲染/烘焙用的 entries，
     否则 style.iconAssetId 指向 `assets/images/<id>.png` 时 resolveImportSourceAssets 找不到，
     预览与发布烘焙会退回默认字形（选了官方 PNG 图标不生效）。 */
  const extraEntries = (options.extraAssets ?? [])
    .filter((a) => a && a.id && a.bytes?.length)
    .map((a) => ({path: `assets/images/${String(a.id)}.${String(a.ext || 'png')}`, data: a.bytes}));
  const cleanProject: FullProject = {
    ...project,
    design: clean,
    ...(extraEntries.length ? {entries: [...(project.entries || []), ...extraEntries]} : null),
  };
  /* 2026-12-15（对账）：网页端 manifest.srcTemplateId（来自导入稿 design.importMeta.templateId）
   决定两件事：① withFontIds 的 fallbackToCustom（有源模板时不要把所有动态文字改成随包自定义字，
   否则官方模板字模被默认 Archivo 顶掉）；② 编译链的 srcTemplateId（info.json 血统/底稿回退）。
   以前 App 全编辑器两样都没有（manifest 不写、fallback 恒 true、compileInput 用固定常量）。 */
  const srcTemplateId = String(
    (project.manifest as Record<string, any> | null)?.srcTemplateId
      || clean?.importMeta?.templateId
      || '',
  ).trim();
  const hasSourceTemplate = /^\d{1,20}$/.test(srcTemplateId);

  onProgress?.(null, '正在生成字模…');
  const fontSources = collectFullFontSources(clean, cleanProject, options.extraOfficialFont, options.simpleNativeOfficialFonts === true);
  /* FX-2665：简易稿图层上最新选/换的官方字模帧优先于源稿解析结果（同键覆盖），
     这样「在官方模板里给时间/星期/步数换官方字模」预览与安装用同一套帧。 */
  if (options.extraFontSources && typeof options.extraFontSources === 'object') {
    for (const [key, entry] of Object.entries(options.extraFontSources)) {
      if (!entry || !Array.isArray(entry.images) || !entry.images.length) continue;
      const nativeHeight = Number((entry as {nativeHeight?: number}).nativeHeight) || 0;
      fontSources[key] = {
        kind: String(entry.kind || 'digits'),
        images: entry.images.map(String),
        ...(nativeHeight > 0 ? {nativeHeight} : null),
      };
    }
  }
  const fontPlan = await buildFontPlan(clean, fontSources, screen, !hasSourceTemplate, options.customBatteryFrames);
  const extras = await collectFullCompileExtras(clean, cleanProject, screen);
  const configAssetsNative = await collectConfigAssetsNative(clean, screen).catch(() => ({}));
  /* 2026-12-15：官方字模在 App 侧直接进设计包（不依赖引擎页版本认不认 fontPlan）。 */
  const officialFonts = materializeOfficialFontsForPackage(clean, fontPlan.officialFonts, !hasSourceTemplate);
  const designWithFonts = officialFonts.design;
  /* FX-2704：随包位图字库必须把开源/上传/自定义电量帧也一起写进设计包；下载再编时若本机没注册
     该字体族（例如别人的上传字体），保留包里原帧，不让回退字体覆盖真字形。 */
  const existingPackageFontIds = packageFontIdsInEntries(cleanProject.entries || []);
  const packageFontAssets = await renderFontAssetsForPackage(
    designWithFonts as Record<string, any>,
    fontPlan as unknown as Record<string, unknown>,
    {screen, existingFontIds: existingPackageFontIds},
  );
  const preservedPackageFonts = packageFontsFromEntries(cleanProject.entries || [], packageFontAssets.preservedFontIds);
  const sourceExtras = collectSourcePngExtras(project.entries || []);

  onProgress?.(null, '正在烘焙静态层…');
  const bake = await renderFullBake(cleanProject, clean, screen);
  let previewPng: Uint8Array | undefined;
  try {
    /* 2026-12-15（对账）：发布预览图与网页 makePreviewPng 同一口径：
       · 固定预览时刻 PUBLISH_PREVIEW_AT（不再各取 new Date()，否则秒数不同）；
       · 官方字模在预览 800 口径先归一化（蒙版/上色/同格子）；
       · 圆形裁切走 canvas arc clip（roundMode:'arc'），与网页 round canvas 同路径。 */
    const previewPayload = buildRenderPayload(
      {...cleanProject, design: clean} as any,
      800,
      'bright',
      {at: PUBLISH_PREVIEW_AT, values: {}},
    ) as any;
    try {
      const previewPlan = await buildFontPlan(clean, fontSources, 800, !hasSourceTemplate, options.customBatteryFrames);
      const previewOfficial: Record<string, {kind: string; images: string[]; w: number; h: number; normalized?: boolean; baseWidth?: number}> = {};
      for (const [key, entry] of Object.entries(previewPlan.officialFonts || {})) {
        if (!entry?.dataUrls?.length) continue;
        /* 2026-12-15（对账）：这里给引擎的是**已归一化**的字模（蒙版/上色/描边已烘进去），
           标记 normalized=true，引擎预览直接按原生格子画 —— 否则会对已上色的蒙版帧
           再走一次 maskKey（亮度再乘一层 alpha），预览变暗（official-91f144… 实测）。 */
        previewOfficial[key] = {kind: entry.kind, images: entry.dataUrls, w: entry.w, h: entry.h, normalized: true, baseWidth: 800};
      }
      /* FX-2632：预览画布已按系统语言切了日期语言（见 buildRenderPayload → PreviewDateLanguage），
         但上面 previewPlan 的主键 `component.id` 仍是源包第一语言（英文）归一化帧。
         这里把主键换成该组件选中语言（如 chinese）的归一化帧，否则编译封面/缩略图又显示英文星期。 */
      for (const comp of Array.isArray(previewPayload.design?.components) ? previewPayload.design.components : []) {
        if (!comp || comp.type !== 'date') continue;
        const lang = String(comp.binding?.language || DEFAULT_DATE_LANGUAGE);
        if (!lang || lang === 'english') continue;
        const langEntry = previewPlan.officialFonts?.[`${String(comp.id || '')}:${previewDateRole(comp)}:${lang}`];
        if (!langEntry?.dataUrls?.length) continue;
        previewOfficial[String(comp.id || '')] = {
          kind: langEntry.kind, images: langEntry.dataUrls, w: langEntry.w, h: langEntry.h, normalized: true, baseWidth: 800,
        };
      }
      if (Object.keys(previewOfficial).length) previewPayload.officialFonts = previewOfficial;
      else delete previewPayload.officialFonts;
    } catch { /* 预览字模失败保留原始帧 */ }
    previewPayload.design = previewDesignWithoutSourceControlIcons(previewPayload.design);
    previewPayload.roundMode = 'arc';
    previewPayload.sourceScreen = 800;
    const rendered = await renderDesignPreview(previewPayload);
    previewPng = decodeBase64(dataUrlBase64(rendered.dataUrl));
  } catch {
    /* 预览图失败不拦编译，退回占位。 */
  }

  const isForegroundComponent = (component: any) => component && String(component.type) === 'image'
    && (String(component.binding?.layer || '') === 'foreground' || component.style?.foreground === true);
  const extraAssets: {id: string; ext: string; bytes: Uint8Array}[] = [];
  for (const extra of options.extraAssets ?? []) {
    const id = String(extra?.id || '').trim();
    if (!id || !extra?.bytes?.length || extraAssets.some(a => a.id === id)) continue;
    extraAssets.push({id, ext: String(extra.ext || 'png'), bytes: extra.bytes});
  }
  let foregroundPngBase64 = bake.foregroundPngBase64 || '';
  if (foregroundPngBase64) {
    const fgBytes = decodeBase64(foregroundPngBase64);
    if (fgBytes?.length && !extraAssets.some(a => a.id === 'fgphoto')) extraAssets.push({id: 'fgphoto', ext: 'png', bytes: fgBytes});
    else if (!fgBytes?.length) foregroundPngBase64 = '';
  }
  const packagingDesign: Record<string, any> = {
    ...designWithFonts,
    components: (designWithFonts.components || [])
      .filter((component: any) => !isForegroundComponent(component))
      .map((component: any) => prepareComponentForCompile(component, extras)),
    ...(foregroundPngBase64 ? {foreground: {imageId: 'fgphoto'}} : null),
  };
  /* 2026-12-15：控件槽自选图标 → assets/fonts/ctl_<指标>/00.png（与简易编辑器同一条补齐）。 */
  const resolvedForIcons = (() => {
    try {
      return resolveImportSourceAssets({design: clean, entries: cleanProject.entries}) as {
        assets?: Map<string, {frames?: string[]}>;
      };
    } catch {
      return {assets: new Map()};
    }
  })();
  const imageDataUrlOf = (assetId: string): string | undefined => {
    const id = String(assetId || '').trim();
    if (!id) return undefined;
    const fromSimple = options.slotIconImages?.[id];
    if (fromSimple && String(fromSimple).startsWith('data:image/')) return String(fromSimple);
    const candidates = [id, `assets/images/${id}.png`, `assets/images/${id}.jpg`, `assets/images/${id}.jpeg`, `assets/images/${id}.webp`];
    for (const key of candidates) {
      const frames = resolvedForIcons.assets?.get(key)?.frames;
      if (Array.isArray(frames) && frames.length && String(frames[0]).startsWith('data:image/')) return String(frames[0]);
    }
    for (const entry of cleanProject.entries || []) {
      const path = String(entry?.path || '').replace(/\\/g, '/');
      if (!path.includes(`assets/images/${id}.`)) continue;
      if (entry.data?.length) {
        const mime = mimeOfPath(path) || 'image/png';
        return `data:${mime};base64,${encodeBase64(entry.data)}`;
      }
    }
    return undefined;
  };
  const slotIconCollect = await collectSlotIconFonts(
    packagingDesign.components || [],
    screen,
    imageDataUrlOf,
    {extraPages: [{page: 'aod', components: packagingDesign.modeOverrides?.aod?.components || packagingDesign.aod?.components || []}]},
  );
  const slotIconFonts = slotIconCollect.fonts;
  const slotIconWarnings = slotIconCollect.issues.map(formatControlIconIssue);
  const fontById = new Map<string, {id: string; frames: {name: string; bytes: Uint8Array}[]}>();
  for (const font of [...officialFonts.fonts, ...slotIconFonts, ...extras.fonts, ...packageFontAssets.fonts, ...preservedPackageFonts]) {
    const id = String(font?.id || '');
    if (!id || fontById.has(id)) continue;
    fontById.set(id, font as {id: string; frames: {name: string; bytes: Uint8Array}[]});
  }
  const extraFonts = [...fontById.values()];
  const extraFileMap = new Map<string, {name: string; bytes: Uint8Array}>();
  for (const file of [...extras.extraFiles, ...sourceExtras.files]) {
    if (!file?.name || extraFileMap.has(file.name)) continue;
    extraFileMap.set(file.name, file);
  }
  const extraFiles = [...extraFileMap.values()];
  const sourceFileNames = sourceExtras.names.filter(name => extraFileMap.has(name));
  const extraFileNames = [...new Set([...extraFiles.map(f => f.name), ...sourceFileNames])];

  onProgress?.(null, '正在打包设计包…');
  const baseZipBase64 = baseZipFromEntries(project.entries || [], screen);
  const packaged = await buildPublishZip(
    {...cleanProject, design: packagingDesign},
    {
      targetId: normalizedTarget,
      name: project.name,
      author: options.author || '',
      extraAssets,
      ...(extraFonts.length ? {fonts: extraFonts} : null),
      ...(extraFiles.length ? {extraFiles} : null),
      ...(previewPng ? {previewPng} : null),
    },
  );
  if (!packaged.ok || !packaged.zip) throw new Error(packaged.message || '打包失败');

  const result = await compilePackage(
    packaged.zip,
    normalizedTarget,
    onProgress,
    {
      backgroundPngBase64: bake.backgroundPngBase64,
      background800PngBase64: bake.background800PngBase64,
      ...(previewPng ? {coverPngBase64: encodeBase64(previewPng)} : null),
      ...(bake.aodBackgroundPngBase64 ? {aodBackgroundPngBase64: bake.aodBackgroundPngBase64} : null),
      ...(bake.aodBackground800PngBase64 ? {aodBackground800PngBase64: bake.aodBackground800PngBase64} : null),
      ...(extraFileNames.length ? {extraFileNames} : null),
      ...(sourceFileNames.length ? {sourceFileNames} : null),
      ...(Object.keys(configAssetsNative).length ? {configAssetsNative} : null),
      /* 2026-12-15：没编辑过的官方导入稿按源包 config/AODconfig 原件直出（与网页/Link 一致），
         防止我们重建配置时丢语言字模/图标/对齐方式。
         注意：App 的 importMeta.sourceConfig 是源母版（800）那份配置文本；只有目标屏与源屏
         相同才可直出，否则会拿 800 坐标/尺寸去编 390 包（实测日期坐标偏到 800 位置）。 */
      ...(clean.importMeta?.verbatimConfig === true
        && Number(clean.importMeta?.sourceConfig?.screen || 0) === screen
        ? {verbatimConfig: true} : null),
      baseZipBase64: baseZipBase64 || undefined,
      fontsNativeScreen: screen,
      fontPlan,
      ...(hasSourceTemplate ? {srcTemplateId} : null),
      ...(options.includeArchive === true ? {includeArchive: true} : null),
    },
    options.publishMeta ?? (clean as Record<string, any>).publishMeta ?? null,
  );
  result.warnings = [
    ...(result.warnings || []),
    ...packageFontAssets.warnings,
    ...packageFontAssets.missing.map(id => `字库没生成：${id}`),
    ...slotIconWarnings,
  ];
  return {
    bytes: result.bytes,
    sha256: result.sha256,
    magic: result.magic,
    warnings: result.warnings,
    packageZip: packaged.zip,
    ...(result.archiveZip?.length ? {archiveZip: result.archiveZip} : null),
  };
}
