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
import {buildProjectPackage} from '../../editor-core/package.mjs';
import {componentOfLayer, designJsonFromEditor} from '../../editor-core/designFromEditor.mjs';
import {normalizeDesignForPublish} from '../../../../src/watchfaces/editor/DesignRepair.mjs';
import {buildZipStored} from '../../../../src/watchfaces/editor/DesignPackage.mjs';
import {resolveImportSourceAssets} from '../../../../src/watchfaces/editor/ImportSourceAssets.mjs';
import {batteryFrameSizingPlan} from '../../../../src/watchfaces/editor/BatteryIconSizing.mjs';
import {stateIconPlan} from '../../../../src/watchfaces/editor/StateIcons.mjs';
import {applyModeOverrides} from '../../../../src/watchfaces/editor/DesignModes.mjs';
import {withProjectedLayers} from '../../../../src/watchfaces/editor/DesignLayerModel.mjs';
import {filterHiddenGroupsForPublish} from '../../../../src/watchfaces/editor/EditorGroups.mjs';
import {fontIdForComponent, officialKindFor, withFontIds} from '../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {getIconPaint, registerIconPaint} from '../../../../src/watchfaces/editor/FaceIconCatalog.mjs';
import {defaultControlIconGlyph} from '../../../../src/watchfaces/editor/DesignRenderIcons.mjs';
import {DESIGN_CONTROL_METRICS, DESIGN_TYPE_DEFAULTS} from '../../../../src/watchfaces/editor/DesignComponentDefaults.mjs';
import {configAssetPlan} from '../../../../src/watchfaces/editor/ConfigAssets.mjs';
import {metricIconSlot} from '../../../../src/watchfaces/editor/IconSlot.mjs';
import {toAuthoringCoords, toEditorCoords} from '../../../../src/watchfaces/editor/EditorMaster.mjs';
import {fetchIconsByIds} from '../../data/remote/iconLibrary';
import {compilePackage, normalizeOfficialFont, normalizeTargetId, renderDesignPreview, renderIconPng, renderScaledPngs} from '../../engine/bridge';
import {buildWizardPayload} from '../editor/wizard/wizardPreview';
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
};

type FontSourceMap = Record<string, {kind: string; images: string[]}>;

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const uriCache = new Map<string, string>();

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
    if (!(await RNFS.exists(path))) return '';
    const b64 = await RNFS.readFile(path, 'base64');
    const url = `data:${mime};base64,${b64}`;
    if (uriCache.size > 160) uriCache.clear();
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
    const path = text.replace(/^file:\/\//, '');
    if (!(await RNFS.exists(path))) return null;
    const b64 = await RNFS.readFile(path, 'base64');
    return decodeBase64(b64);
  } catch {
    return null;
  }
}

function targetResolution(targetId: string): number {
  const normalized = normalizeTargetId(targetId);
  const hit = PUBLISH_MODELS.find(item => item.targetId === normalized);
  return hit?.resolution || 390;
}

function sanitizeComponentId(raw: unknown, index = 0): string {
  return String(raw || `c${index}`).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || `c${index}`;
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
): Promise<{
  screen: number;
  fallbackToCustom: boolean;
  officialFonts: Record<string, {kind: string; dataUrls: string[]; w: number; h: number}>;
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
  for (const override of aodComponents) {
    const id = String(override?.id || '');
    if (!id || byId.has(id) || typeof override?.type !== 'string') continue;
    byId.set(id, override);
  }
  const officialFonts: Record<string, {kind: string; dataUrls: string[]; w: number; h: number}> = {};
  const k = targetScreen > 0 ? targetScreen / 800 : 1;
  for (const key of Object.keys(sources)) {
    const src = sources[key];
    if (!src || !Array.isArray(src.images) || !src.images.length) continue;
    const keyParts = String(key).split(':');
    const baseId = keyParts[0];
    const component = byId.get(baseId) || byId.get(String(key));
    const style = component?.style || {};
    const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : null;
    /* 2026-12-15（农历1 中文版）：按语言的星期/月份字模在源稿里带自己的 fontSize
       （如中文星期整幅竖排 691px，英文 66px）；以前统一按组件 66 缩成 7×32，中文字模全糊/看不见。
       槽位/AOD/语言字模都按各自条目里的 fontSize 归一化，与源 config 的 rect 高宽对得上。 */
    let fontSize = Number(style.fontSize) || 40;
    if (keyParts.length >= 2 && baseId === String(component?.id || '')) {
      const role = keyParts[1];
      if ((role === 'high' || role === 'low') && style.slotFonts?.[role]?.fontSize) {
        fontSize = Number(style.slotFonts[role].fontSize) || fontSize;
      } else if (role === 'aod' && style.aodFont?.fontSize) {
        fontSize = Number(style.aodFont.fontSize) || fontSize;
      } else if (style.langFonts?.[role] && typeof style.langFonts[role] === 'object') {
        const table = style.langFonts[role] as Record<string, any>;
        const rest = keyParts.slice(2).join(':');
        const info = table[rest] || (keyParts[2] !== undefined ? table[keyParts[2]] : null);
        if (info && Number(info.fontSize) > 0) fontSize = Number(info.fontSize);
      }
    }
    const height = Math.max(8, Math.round(fontSize * k));
    /* 2026-12-15（对账工具 tools/watchface-recon.mjs 实测）：App 以前的 normalizeFont 只做
       「每帧各自拉高到 height」，跟网页 ensureOfficialFonts 差了三件事：
         · 导入官方稿的 mask 字模（officialFont.mask=true）没有按亮度当 alpha 并染成组件颜色
           ⇒ 表上是一块白/黑方块；
         · 描边 / 阴影 / 发光 / 倾斜（style 上已选）没有烘进字模帧；
         · 整族格子没有按源字形盒等比缩放（宽窄/字距和网页不一样）。
       现在这些参数逐项交给引擎，与网页 normalizeOfficialFont 同一条算式。 */
    const importedFont = String(official?.source || '') === 'zip-import';
    const colorOk = /^#[0-9a-f]{6}$/i.test(String(style.color || ''));
    const wantsRecolor = official?.recolor === true || (importedFont && official?.mask === true);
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
    const hasFx = effectValues.strokeWidth > 0
      || (effectValues.shadowBlur > 0 && effectValues.shadowAlpha > 0)
      || (effectValues.glow > 0 && effectValues.glowAlpha > 0)
      || Math.abs(effectValues.italicAngle) > 0.01;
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
  return {screen: targetScreen, fallbackToCustom, officialFonts};
}

/**
 * 2026-12-15（站长：农历1装到表上字体巨大/发糊完全错乱）：
 * 把官方字模在 App 侧就整理成最终设计包的 `assets/fonts/<fontId>/` 逐帧 PNG + 带 fontId 的 design。
 * 这条与网页 renderDesignFontAssets / 引擎 fontPlan 同一套 id 规则（f_<组件id>、__week/__month、
 * __high/__low、__aod、<语言字库id>__<role>_<语言>），但**不依赖引擎页版本** ——
 * 之前 App 的引擎页若还是旧版（不认 fontPlan），字模没进包、fontId 被 dropMissingFontRefs 清空，
 * 固件就退回底稿里 800 母版的 recovered 字模（96×207）铺在 390 屏上 ⇒ 巨大/重叠/糊成一团。
 */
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
    fonts.push({id: fid, frames});
    fontIds.add(fid);
  };
  const baseComponents = Array.isArray(withIds.components) ? withIds.components : [];
  const baseIds = new Set(baseComponents.map((c: any) => String(c?.id || '')));
  const aodOnly = (Array.isArray(withIds.modeOverrides?.aod?.components) ? withIds.modeOverrides.aod.components : [])
    .filter((item: any) => item && typeof item.type === 'string' && !baseIds.has(String(item.id || '')));
  for (const component of [...baseComponents, ...aodOnly] as any[]) {
    const style = component?.style && typeof component.style === 'object' ? component.style : {};
    const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : null;
    const officialId = String(official?.id || '').trim();
    if (!officialId) continue;
    const needKind = officialKindFor(component);
    if (!needKind || String(official.kind || '') !== needKind) continue;
    const entry = officialFonts[String(component.id || '')];
    if (!entry?.dataUrls?.length) continue;
    const baseId = String(style.fontId || fontIdForComponent(component) || '').trim();
    if (!baseId) continue;
    pushFont(baseId, entry.dataUrls);
    const roleId = needKind === 'week' ? `${baseId}__week` : needKind === 'month' ? `${baseId}__month` : baseId;
    if (roleId !== baseId) pushFont(roleId, entry.dataUrls);
    const slotTable = style.slotFonts && typeof style.slotFonts === 'object' ? style.slotFonts : null;
    if (slotTable && needKind === 'digits') {
      for (const level of ['high', 'low']) {
        const slotEntry = officialFonts[`${component.id}:${level}`];
        if (slotEntry?.dataUrls?.length) pushFont(`${baseId}__${level}`, slotEntry.dataUrls);
      }
    }
    const aodId = String(style.aodFontId || '').trim();
    const aodEntry = officialFonts[`${component.id}:aod`];
    if (/^[A-Za-z0-9_-]{1,64}$/.test(aodId) && aodEntry?.dataUrls?.length) pushFont(aodId, aodEntry.dataUrls);
    const langTable = style.langFonts && typeof style.langFonts === 'object' ? style.langFonts : null;
    const langFonts = langTable && langTable[needKind] && typeof langTable[needKind] === 'object' ? langTable[needKind] : null;
    if (langFonts) {
      for (const lang of Object.keys(langFonts)) {
        const langInfo = (langFonts as Record<string, any>)[lang];
        const langId = String(langInfo?.id || '').trim();
        const langEntry = officialFonts[`${component.id}:${needKind}:${lang}`];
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
      const key = sanitizeComponentId(layer.id, i);
      /* 亮屏和息屏同 id 的字模可能是不同字体；引擎按组件 id 取，同 id 用亮屏优先。 */
      if (scope === 'light' || !sources[key]) {
        sources[key] = {kind: String(font.kind || 'digits'), images};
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
  if (foreground.length) out.foregroundPngBase64 = await renderAt(foreground, 800, true);
  out.backgroundPngBase64 = await renderAt(baked, screen);
  out.background800PngBase64 = screen === 800 ? out.backgroundPngBase64 : await renderAt(baked, 800);
  return out;
}

/** 官方导入稿的简易编辑器：把简化图层改动叠加回源稿（未建模组件/多语言字模/槽位字模保留）。 */
function buildHybridDesignFromSource(design: EditorDesignLike): Record<string, any> | null {
  const src = (design as Record<string, any>).sourceDesign;
  if (!src || typeof src !== 'object' || !Array.isArray(src.components)) return null;
  const hybrid = JSON.parse(JSON.stringify(src)) as Record<string, any>;
  const modeled = new Set(((design as any).sourceModeledIds || []).map(String));
  const layers = Array.isArray(design.layers) ? design.layers : [];
  const layerById = new Map<string, any>();
  for (const layer of layers) if (layer && layer.id && layer.visible !== false) layerById.set(String(layer.id), layer);
  const raw = Array.isArray((design as any).rawComponents) ? (design as any).rawComponents : [];
  const rawIds = new Set(raw.map((c: any) => String(c?.id || '')));
  const sourceIds = new Set((hybrid.components || []).map((c: any) => String(c?.id || '')));
  const styleKeys = [
    'color', 'fontSize', 'align', 'alignV', 'fontWeight', 'fontFamily', 'fontFile', 'letterSpacing',
    'strokeWidth', 'strokeColor', 'shadowBlur', 'shadowAlpha', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY',
    'glow', 'glowAlpha', 'glowColor', 'italicAngle', 'skewX', 'skewY', 'iconColor', 'iconScale',
    'iconOffsetX', 'iconOffsetY', 'gradient', 'iconGradient', 'fontSource', 'fontId',
  ];
  const out: any[] = [];
  for (const comp of hybrid.components as any[]) {
    const id = String(comp?.id ?? '');
    const layer = layerById.get(id);
    if (layer) {
      const simp: any = componentOfLayer(layer, out.length) || {};
      const merged: any = {...comp};
      if (simp.box) merged.box = {...(comp.box || {}), ...simp.box};
      if (simp.style && typeof simp.style === 'object') {
        merged.style = {...(comp.style || {})};
        for (const key of styleKeys) if (key in simp.style) merged.style[key] = simp.style[key];
        if (simp.style.officialFont) {
          merged.style.officialFont = {...(comp.style?.officialFont || {}), ...simp.style.officialFont};
          if (comp.style?.officialFont?.sourceDir && String(comp.style?.officialFont?.id || '') === String(simp.style.officialFont.id || '')) {
            merged.style.officialFont.sourceDir = comp.style.officialFont.sourceDir;
          }
        }
        /* 2026-12-15：简易编辑器换的控件槽图标（style.controlIcons）也要叠加回源稿；
           否则导入稿的源包图标会继续盖住用户刚选的图标。 */
        if (simp.style.controlIcons && typeof simp.style.controlIcons === 'object') {
          merged.style.controlIcons = {
            ...(comp.style?.controlIcons && typeof comp.style.controlIcons === 'object' ? comp.style.controlIcons : {}),
            ...simp.style.controlIcons,
          };
        }
      }
      if (simp.binding && typeof simp.binding === 'object') {
        merged.binding = {...(comp.binding || {})};
        for (const key of ['showSeconds', 'timeFormat', 'dateFormat', 'showWeekday', 'showIcon', 'controlMetrics', 'controlPreview', 'controlIcons', 'part', 'monthFormat', 'language']) {
          if (!(key in simp.binding)) continue;
          if (key in simp.binding) merged.binding[key] = simp.binding[key];
        }
        /* 用户显式换过图标的指标：去掉源包 control_*_icon，改走我们生成的 ctl_<prefix> 帧。 */
        if (Array.isArray(merged.binding?.controlSlots)) {
          const chosenIcons = merged.style?.controlIcons && typeof merged.style.controlIcons === 'object'
            ? merged.style.controlIcons : {};
          for (const slot of merged.binding.controlSlots) {
            const chosen = slot && chosenIcons[String(slot.id || '')];
            if (chosen && (chosen.iconGlyph || chosen.iconAssetId)) delete slot.icon;
          }
        }
      }
      merged.visible = comp.visible !== false && layer.visible !== false;
      if (layer.opacity !== undefined) merged.opacity = layer.opacity;
      if (layer.rotation !== undefined) merged.rotation = layer.rotation;
      out.push(merged);
    } else if (!modeled.has(id) || rawIds.has(id)) {
      out.push(comp);
    }
  }
  for (const layer of layers) {
    const id = String(layer?.id || '');
    if (!id || sourceIds.has(id) || layer.visible === false) continue;
    const built = componentOfLayer(layer, out.length);
    if (built) out.push(built);
  }
  hybrid.components = out;
  /* 息屏：保留源包 AOD 覆盖（官方 AOD 字模/字段），把简易编辑器对 AOD 层的改动叠回去。 */
  const srcAodEarly = hybrid.modeOverrides?.aod || {};
  if (design.aod && Array.isArray(design.aod.layers)
    && (design.aod.layers.length > 0
      || (Array.isArray(srcAodEarly.components) && srcAodEarly.components.length > 0)
      || srcAodEarly.background)) {
    const srcAod = srcAodEarly;
    const srcAodComps: any[] = Array.isArray(srcAod.components) ? srcAod.components : [];
    const aodById = new Map<string, any>(srcAodComps.map((c: any) => [String(c?.id || ''), c]));
    const aodLayerById = new Map<string, any>();
    for (const layer of design.aod.layers) {
      if (layer && layer.id && layer.visible !== false) aodLayerById.set(String(layer.id), layer);
    }
    const initialAod = new Set(((design as any).sourceAodIds || []).map(String));
    const nextAod: any[] = [];
    for (const [id, ov] of aodById) {
      const layer = aodLayerById.get(id);
      if (layer) {
        const simp: any = componentOfLayer(layer, nextAod.length) || {};
        const merged: any = {...ov};
        merged.box = {...(ov.box || {}), ...(simp.box || {})};
        merged.style = {...(ov.style || {})};
        for (const key of styleKeys) if (simp.style && key in simp.style) merged.style[key] = simp.style[key];
        if (simp.style?.officialFont) {
          merged.style.officialFont = {...(ov.style?.officialFont || {}), ...simp.style.officialFont};
          if (ov.style?.aodFont) merged.style.aodFont = ov.style.aodFont;
          if (ov.style?.aodFontId) merged.style.aodFontId = ov.style.aodFontId;
          if (ov.style?.officialFont?.sourceDir) merged.style.officialFont.sourceDir = ov.style.officialFont.sourceDir;
        }
        merged.visible = layer.visible !== false;
        if (layer.opacity !== undefined) merged.opacity = layer.opacity;
        nextAod.push(merged);
      } else if (initialAod.has(id)) {
        nextAod.push({...ov, visible: false});
      } else {
        nextAod.push(ov);
      }
    }
    for (const layer of design.aod.layers) {
      const id = String(layer?.id || '');
      if (!id || aodById.has(id) || layer.visible === false) continue;
      const built = componentOfLayer(layer, nextAod.length);
      if (built) nextAod.push(built);
    }
    hybrid.modeOverrides = {
      ...(hybrid.modeOverrides || {}),
      aod: {
        ...srcAod,
        /* 源稿本来没有 AOD 背景覆盖（没有 AODbg / background_icon）时不要凭空补一条
           modeOverrides.aod.background —— 否则 App 会把息屏背景从「纯黑」改成圆裁黑图
           （小样对账实测 web 1357B vs App 6734B）。 */
        ...(srcAod.background
          ? {background: {
              ...srcAod.background,
              color: String(design.aod.backgroundColor || srcAod.background?.color || '#000000'),
            }}
          : null),
        components: nextAod,
      },
    };
  }
  if (design.backgroundImage) {
    hybrid.background = {...(hybrid.background || {}), dataUri: String(design.backgroundImage)};
  }
  if (hybrid.importMeta && typeof hybrid.importMeta === 'object') {
    hybrid.importMeta = {
      ...hybrid.importMeta,
      verbatimConfig: (design as any).importMeta?.verbatimConfig === true,
    };
  }
  return hybrid;
}

/** 从简易稿里保存的官方源文件清单重建原始底包（供原件直出/底稿素材/未建模键透传）。 */
async function simpleSourceEntries(design: EditorDesignLike, screen: number): Promise<{path: string; data: Uint8Array}[]> {
  const files = Array.isArray((design as any).sourceEntries) ? (design as any).sourceEntries : [];
  const sourceDir = String((design as any).importMeta?.sourceDir || (design as any).importMeta?.sourceConfig?.dir || `watchface_${screen}x${screen}`).replace(/\/+$/, '');
  const dir = sourceDir || `watchface_${screen}x${screen}`;
  const entries: {path: string; data: Uint8Array}[] = [];
  for (const file of files) {
    const url = await uriToDataUrl(String(file?.dataUrl || ''));
    const comma = url.indexOf(',');
    if (comma < 0) continue;
    const bytes = decodeBase64(url.slice(comma + 1));
    const rel = String(file?.name || '').replace(/^watchface_\d+x\d+\//, '').replace(/^\/+/, '');
    if (!rel || !bytes?.length) continue;
    entries.push({path: `${dir}/${rel}`, data: bytes});
  }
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
): Promise<CompileOutcome> {
  const normalizedTarget = normalizeTargetId(targetId || design.targetId || 'pace-4');
  const screen = targetResolution(normalizedTarget);
  onProgress?.(null, '正在准备设计稿…');
  const built = designJsonFromEditor(design as any, {
    targetId: normalizedTarget,
    name: design.name,
  } as any) as {ok?: boolean; design?: Record<string, any>; backgroundAsset?: boolean; imageIds?: string[]; message?: string};
  if (!built?.ok || !built.design) throw new Error(built?.message || '这一版没有任何可发布的元素');
  /* 2026-12-15（对账：±1px 几何差）：网页发布前会把 466 编辑稿 `toAuthoringCoords(exact)`
     放大到 800；App 直接拿 800 源值，两者在取整上差 1px。这里补同一条 800→466→800 往返，
     与网页发布载荷同一口径（只动几何，不动数据量）。 */
  built.design = toAuthoringCoords(toEditorCoords(built.design as any), {exact: true}) as Record<string, any>;

  /* 2026-12-15（站长：官方模板/官方表盘导入后字体、字模、很多元素丢失）：
     带源稿快照的导入稿走完整编译链：在官方原稿上叠加简单图层改动 + 原始源文件底包，
     不再用简化模型重造整张表；没编辑过时与原表盘（Link/库 ZIP）同一条原件直出路径。 */
  const hybridDesign = buildHybridDesignFromSource(design);
  const slotImageByKey = simpleSlotImageMap(design);
  if (hybridDesign) {
    const sourceEntries = await simpleSourceEntries(design, screen);
    if (sourceEntries.length) {
      const hybridProject = {
        name: design.name || '我的表盘',
        entries: sourceEntries,
        design: hybridDesign,
        manifest: (design as any).manifest || null,
      };
      return compileFullProject(hybridProject as any, normalizedTarget, onProgress, {
        publishMeta: (hybridDesign as any).publishMeta || null,
        slotIconImages: Object.fromEntries(slotImageByKey),
      });
    }
  }

  const assets: {id: string; ext: string; bytes: Uint8Array}[] = [];
  const addAsset = async (id: string, uri: unknown) => {
    if (!id || assets.some(a => a.id === id)) return;
    const bytes = await bytesOfUri(String(uri || ''));
    if (bytes && bytes.length) assets.push({id, ext: extOfUri(String(uri || '')), bytes});
  };
  if (built.backgroundAsset && design.backgroundImage) await addAsset('bgphoto', design.backgroundImage);
  const scanImages = async (layers: any[]) => {
    for (let i = 0; i < layers.length; i += 1) {
      const layer: any = layers[i];
      if (!layer) continue;
      if ((layer.kind === 'image' || layer.kind === 'bgImage') && layer.imageId && layer.imageData) {
        await addAsset(String(layer.imageId), layer.imageData);
      }
      if (layer.kind === 'slot' && layer.slotIcons && typeof layer.slotIcons === 'object') {
        const layerKey = sanitizeComponentId(layer.id, i);
        for (const [metric, spec] of Object.entries(layer.slotIcons as Record<string, any>)) {
          if (spec?.image) await addAsset(`sloticons:${layerKey}:${metric}`, spec.image);
        }
      }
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
  const fontPlan = await buildFontPlan(built.design, fontSources, screen, !hasSourceTemplate);
  const configAssetsNative = await collectConfigAssetsNative(built.design as Record<string, any>, screen).catch(() => ({}));

  onProgress?.(null, '正在烘焙静态层…');
  const bake = await renderSimpleBake(design, screen);
  if (bake.foregroundPngBase64) {
    const fgBytes = decodeBase64(bake.foregroundPngBase64);
    if (fgBytes?.length) assets.push({id: 'fgphoto', ext: 'png', bytes: fgBytes});
  }
  const isForegroundComponent = (component: any) => component && String(component.type) === 'image'
    && String(component.binding?.layer || '') === 'foreground';
  const packagingDesign: Record<string, any> = {
    ...built.design,
    components: (built.design.components || []).filter((component: any) => !isForegroundComponent(component)),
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
        const previewPlan = await buildFontPlan(built.design, fontSources, 800, !hasSourceTemplate);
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
  const slotIconFonts = await collectSlotIconFonts(
    packagingDesign.components || [],
    screen,
    assetId => slotImageByKey.get(assetId),
  ).catch(() => []);
  const pkg = buildProjectPackageSimple(packagingDesign, design.name || '我的表盘', normalizedTarget, assets, previewPng, slotIconFonts);
  if (!pkg.ok || !pkg.zip) throw new Error(pkg.message || '打包失败');

  const result = await compilePackage(
    pkg.zip,
    normalizedTarget,
    onProgress,
    {
      backgroundPngBase64: bake.backgroundPngBase64,
      background800PngBase64: bake.background800PngBase64,
      ...(previewPng ? {coverPngBase64: encodeBase64(previewPng)} : null),
      fontsNativeScreen: screen,
      fontPlan,
      ...(Object.keys(configAssetsNative).length ? {configAssetsNative} : null),
      ...(hasSourceTemplate ? {srcTemplateId} : null),
    },
  );
  return {bytes: result.bytes, sha256: result.sha256, magic: result.magic, warnings: result.warnings, packageZip: pkg.zip};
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
 */
async function collectSlotIconFonts(
  components: Record<string, any>[],
  screen: number,
  imageOf: (assetId: string) => string | undefined,
): Promise<{id: string; frames: {name: string; bytes: Uint8Array}[]}[]> {
  const out = new Map<string, {id: string; frames: {name: string; bytes: Uint8Array}[]}>();
  for (const component of components || []) {
    const binding = component?.binding && typeof component.binding === 'object' ? component.binding : {};
    const style = component?.style && typeof component.style === 'object' ? component.style : {};
    if (String(binding.metric || '') !== 'complication' && String(component?.type || '') !== 'complication') continue;
    if (binding.showIcon === false) continue;
    const selected: string[] = (Array.isArray(binding.controlMetrics) ? binding.controlMetrics : [])
      .map(String)
      .filter(Boolean);
    if (!selected.length) continue;
    const previewMetric = String(binding.controlPreview || selected[0] || '');
    const perMetric = style.controlIcons && typeof style.controlIcons === 'object'
      ? style.controlIcons as Record<string, Record<string, any>>
      : {};
    for (const metric of selected) {
      const def = DESIGN_CONTROL_METRICS.find((item: any) => String(item.id) === metric);
      /* 日期 / 日出 / 日落走编译链自己的 6 键/两段分支，不吃 ctl_ 目录。 */
      if (!def || def.date || metric === 'sunrise' || metric === 'sunset') continue;
      const prefix = String(def.iconPrefix || def.prefix || '');
      if (!prefix) continue;
      const fontId = `ctl_${prefix}`;
      if (out.has(fontId)) continue;
      const chosen = (perMetric[metric] && typeof perMetric[metric] === 'object')
        ? perMetric[metric]
        : (metric === previewMetric ? style : {});
      const glyph = String(chosen.iconGlyph || '').trim();
      const assetId = String(chosen.iconAssetId || '').trim();
      const imageDataUrl = assetId ? imageOf(assetId) : '';
      if (!glyph && !imageDataUrl) {
        const fallback = String(defaultControlIconGlyph(metric) || '');
        if (!fallback) continue;
        let paint: any = getIconPaint(fallback);
        if (!paint) {
          try {
            const [loaded] = await fetchIconsByIds([fallback]);
            if (loaded?.paint) registerIconPaint(loaded.id, loaded.paint);
            paint = loaded?.paint || getIconPaint(fallback);
          } catch {
            paint = null;
          }
        }
        if (!paint) continue;
        const size800 = metricIconSlot(component.box || {}, {iconScale: style.iconScale}).size;
        const size = Math.max(4, Math.round(size800 * screen / 800));
        const bytes = await renderIconPng({paint, color: String(chosen.color || style.iconColor || style.color || '#FFFFFF'), size});
        if (bytes?.length) out.set(fontId, {id: fontId, frames: [{name: '00.png', bytes}]});
        continue;
      }
      const size800 = metricIconSlot(component.box || {}, {iconScale: style.iconScale}).size;
      const size = Math.max(4, Math.round(size800 * screen / 800));
      if (imageDataUrl) {
        const bytes = await renderIconPng({imageDataUrl, size});
        if (bytes?.length) out.set(fontId, {id: fontId, frames: [{name: '00.png', bytes}]});
        continue;
      }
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
      if (!paint) continue;
      const bytes = await renderIconPng({paint, color: String(chosen.color || style.iconColor || style.color || '#FFFFFF'), size});
      if (bytes?.length) out.set(fontId, {id: fontId, frames: [{name: '00.png', bytes}]});
    }
  }
  return [...out.values()];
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

function collectFullFontSources(
  design: Record<string, any>,
  project: FullProject,
  extra?: {id?: string; frames?: {dataUrl?: string; w?: number; h?: number}[]},
): FontSourceMap {
  const sources: FontSourceMap = {};
  try {
    const resolved = resolveImportSourceAssets({design, entries: project.entries as any}) as {
      officialFonts?: Record<string, {kind?: string; images?: string[]}>;
    };
    for (const [key, entry] of Object.entries(resolved.officialFonts || {})) {
      const images = Array.isArray(entry?.images) ? entry.images.map(String).filter(Boolean) : [];
      if (!images.length) continue;
      sources[key] = {kind: String(entry?.kind || 'digits'), images};
    }
  } catch {
    /* 没有源包素材就继续用外部字模（例如编辑器里选的官方字库）。 */
  }
  if (extra?.id && Array.isArray(extra.frames) && extra.frames.length) {
    const images = extra.frames.map(frame => String(frame?.dataUrl || '')).filter(Boolean);
    if (images.length) {
      for (const component of design.components || []) {
        if (String(component?.style?.officialFont?.id || '') === String(extra.id)) {
          const id = String(component.id || '');
          if (id && !sources[id]) sources[id] = {kind: String(component?.style?.officialFont?.kind || 'digits'), images};
        }
      }
    }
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
    const aodBase = applyModeOverrides(filterHiddenGroupsForPublish(design), 'aod');
    const aodAll = withProjectedLayers(aodBase) as Record<string, any>;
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
    try {
      const plan = batteryFrameSizingPlan(metas, style, screen) as {width: number; height: number}[];
      height = Math.max(1, Math.round(Number(plan?.[0]?.height) || 0));
    } catch {
      height = Math.max(1, Math.round((Number(style.fontSize) || 40) * scaleUnit * (Number(style.iconScale) || 1)));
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
    const masterH = Math.min((Number(box.h) || 0) * 0.72, (Number(box.w) || 0) * 0.28) * iconScale;
    const declaredH = Number(component.style?.iconAt?.size) || 0;
    const height = Math.max(8, Math.round((declaredH > 0 ? declaredH : masterH) * scaleUnit));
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
    const plan = stateIconPlan(component) as {on?: any; off?: any};
    for (const frame of [plan.on, plan.off]) {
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
      const native = Number(frame.screen) || 0;
      const ratio = native > 0 && screen > 0 ? screen / native : 1;
      const ih = Number(frame.height) || dim.height || 1;
      const targetH = Math.max(1, Math.round(ih * ratio));
      try {
        const norm = await normalizeOfficialFont([dataUrl], targetH, {});
        const scaled = norm.dataUrls?.[0];
        if (scaled) out.extraFiles.push({name: String(frame.file), bytes: decodeBase64(dataUrlBase64(scaled))});
      } catch {
        /* 单张缩放失败不影响其它素材 */
      }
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
  } = {},
): Promise<CompileOutcome> {
  const normalizedTarget = normalizeTargetId(targetId);
  const screen = targetResolution(normalizedTarget);
  /* 与网页发布同一口径：466 编辑稿→800 exact。App 的工程设计也按同一条往返对齐，
     否则 source 800 原值会让周/月/状态位置比网页多/少 1px。 */
  const clean = toAuthoringCoords(
    toEditorCoords(normalizeDesignForPublish(project.design).design as Record<string, any>),
    {exact: true},
  ) as Record<string, any>;
  const cleanProject: FullProject = {...project, design: clean};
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

  onProgress?.(null, '正在准备字模…');
  const fontSources = collectFullFontSources(clean, cleanProject, options.extraOfficialFont);
  const fontPlan = await buildFontPlan(clean, fontSources, screen, !hasSourceTemplate);
  const extras = await collectFullCompileExtras(clean, cleanProject, screen);
  const configAssetsNative = await collectConfigAssetsNative(clean, screen).catch(() => ({}));
  /* 2026-12-15：官方字模在 App 侧直接进设计包（不依赖引擎页版本认不认 fontPlan）。 */
  const officialFonts = materializeOfficialFontsForPackage(clean, fontPlan.officialFonts, !hasSourceTemplate);
  const designWithFonts = officialFonts.design;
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
      const previewPlan = await buildFontPlan(clean, fontSources, 800, !hasSourceTemplate);
      const previewOfficial: Record<string, {kind: string; images: string[]; w: number; h: number; normalized?: boolean; baseWidth?: number}> = {};
      for (const [key, entry] of Object.entries(previewPlan.officialFonts || {})) {
        if (!entry?.dataUrls?.length) continue;
        /* 2026-12-15（对账）：这里给引擎的是**已归一化**的字模（蒙版/上色/描边已烘进去），
           标记 normalized=true，引擎预览直接按原生格子画 —— 否则会对已上色的蒙版帧
           再走一次 maskKey（亮度再乘一层 alpha），预览变暗（official-91f144… 实测）。 */
        previewOfficial[key] = {kind: entry.kind, images: entry.dataUrls, w: entry.w, h: entry.h, normalized: true, baseWidth: 800};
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
  let foregroundPngBase64 = bake.foregroundPngBase64 || '';
  if (foregroundPngBase64) {
    const fgBytes = decodeBase64(foregroundPngBase64);
    if (fgBytes?.length) extraAssets.push({id: 'fgphoto', ext: 'png', bytes: fgBytes});
    else foregroundPngBase64 = '';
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
      if (entry.data?.length) return `data:image/png;base64,${encodeBase64(entry.data)}`;
    }
    return undefined;
  };
  const slotIconFonts = await collectSlotIconFonts(
    packagingDesign.components || [],
    screen,
    imageDataUrlOf,
  ).catch(() => []);
  const fontById = new Map<string, {id: string; frames: {name: string; bytes: Uint8Array}[]}>();
  for (const font of [...officialFonts.fonts, ...slotIconFonts, ...extras.fonts]) {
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
    },
    options.publishMeta ?? (clean as Record<string, any>).publishMeta ?? null,
  );
  return {bytes: result.bytes, sha256: result.sha256, magic: result.magic, warnings: result.warnings, packageZip: packaged.zip};
}
