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
import {designJsonFromEditor, buildHybridDesignFromSource, metricIconAssetId, AOD_BG_IMAGE_ID, customBatteryFramesOfDesign, componentBelongsToLayer} from '../../../editor-core/designFromEditor.mjs';
import {componentsOfLayer} from '../../../editor-core/designFromEditor.mjs';
import {officialKindFor} from '../../../../../src/watchfaces/editor/DesignFontExport.mjs';
import {previewValues} from '../../../../../src/watchfaces/editor/PreviewSamples.mjs';
import {
  applyControlSlotPageToComponents,
  controlSlotPagesOf,
  defaultControlPageId,
  isControlSlotComponent,
} from '../../../../../src/watchfaces/editor/ControlSlotPages.mjs';
import {resolveImportSourceAssets} from '../../../../../src/watchfaces/editor/ImportSourceAssets.mjs';
import {currentPreviewLanguage, localizePreviewDateDesign} from '../../../../../src/watchfaces/editor/PreviewDateLanguage.mjs';
import {aodPreviewDesign} from '../../../../../src/watchfaces/editor/AodPreview.mjs';
import type {EditorDesign} from '../../../domain/types';
import type {RenderDesignPayload} from '../../../engine/bridge';
import {targetById} from './createDesign';
import {materializePaintedGlyphLayers} from './paintedGlyphs';
import {applyNestedOfficialFontSizesToPreview} from '../../../editor-core/officialFontSizing.mjs';
import {slotIconKey, mimeOfPath, filePathOfUri, extOfUri} from '../../../../../src/watchfaces/editor/ResourceResolver.mjs';
import {designWithLayerPart, DRAG_PART} from '../../../editor-core/DragLayerCompose.mjs';
import {buildParityScene} from '../../../../../src/watchfaces/editor/ParityScene.mjs';
import {toEditorCoords} from '../../../../../src/watchfaces/editor/EditorMaster.mjs';

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** FX-2784：预览按设备真实分辨率取整（设计稿的 targetId 决定目标屏 px）。 */
function targetScreenOf(design: {targetId?: string}, options: {targetScreen?: number} = {}): number {
  const explicit = Number(options.targetScreen);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const target = targetById(String(design?.targetId || ''));
  return Number(target?.width) || Number(target?.screen) || 0;
}

/** FX-2784：按编译端同一条 scene@目标屏（800 母版源稿直通，其余先 toEditorCoords 466）算每层设备整数盒。 */
function deviceBoxesOf(design800: any, targetScreen: number, mode: 'bright' | 'aod'): Record<string, {x: number; y: number; w: number; h: number}> | undefined {
  const s = Number(targetScreen) || 0;
  if (!(s > 0) || !design800 || !Array.isArray(design800.components)) return undefined;
  try {
    const native = Number(design800?.importMeta?.sourceConfig?.screen) === 800;
    const sceneDesign = native ? design800 : toEditorCoords(design800);
    const scene = buildParityScene(sceneDesign, {
      target: s,
      mode,
      ...(native ? {master: {width: 800, height: 800}} : {}),
    });
    const out: Record<string, {x: number; y: number; w: number; h: number}> = {};
    for (const layer of scene.layers || []) {
      if (!layer || layer.visible === false || !layer.box) continue;
      out[String(layer.id)] = {...layer.box};
    }
    return Object.keys(out).length ? out : undefined;
  } catch { return undefined; }
}

/** `file://…` → `data:image/…;base64,…`（按路径 + 文件 mtime/size 缓存；换图/冷启动不返回旧字节）。 */
const fileCache = new Map<string, string>();
const FILE_CACHE_MAX = 2048;

async function toDataUrl(uri: string): Promise<string> {
  const text = String(uri || '').trim();
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  const path = filePathOfUri(text);
  const ext = extOfUri(path, 'png');
  const mime = ext ? (MIME[ext] || mimeOfPath(path)) : mimeOfPath(path);
  if (!mime || mime === 'application/octet-stream') return '';
  /* FX-2659：materialize 写出的 pyyl-assets 文件是内容寻址（hash 文件名），内容永不变化；
     不必每次预览都 RNFS.stat 一次（340 个条目在 JS 线程串行 stat 也是“卡一下”的来源）。
     其它路径（用户换的草稿封面等）仍带 mtime/size 校验。 */
  if (/[\\/]pyyl-assets[\\/][^\\/]+$/i.test(path)) {
    const immutableKey = `${text}|${mime}`;
    const hit = fileCache.get(immutableKey);
    if (hit !== undefined) return hit;
    try {
      const b64 = await RNFS.readFile(path, 'base64');
      if (!b64) return '';
      const url = `data:${mime};base64,${b64}`;
      if (fileCache.size > FILE_CACHE_MAX) {
        const oldest = fileCache.keys().next().value;
        if (oldest != null) fileCache.delete(oldest);
      }
      fileCache.set(immutableKey, url);
      return url;
    } catch {
      return '';
    }
  }
  let cacheKey = `${text}|${mime}`;
  try {
    const stat = await RNFS.stat(path);
    cacheKey = `${cacheKey}|${Number(stat?.mtime) || 0}|${Number(stat?.size) || 0}`;
  } catch {
    cacheKey = `${cacheKey}|nostat`;
  }
  const cached = fileCache.get(cacheKey);
  if (cached !== undefined) return cached;
  try {
    const b64 = await RNFS.readFile(path, 'base64');
    if (!b64) return '';
    const url = `data:${mime};base64,${b64}`;
    if (fileCache.size > FILE_CACHE_MAX) {
      const oldest = fileCache.keys().next().value;
      if (oldest != null) fileCache.delete(oldest);
    }
    fileCache.set(cacheKey, url);
    return url;
  } catch {
    return '';
  }
}

/* FX-2659（Link 口径：素材按需读、缓存住、别每个条目串行打 RNFS 桥）：
   sourceEntries 里的源包素材文件在一次编辑生命周期内不会被改写；按数组身份缓存每条的
   data URL Promise，首次并发预取（最多 8 个并发），后续步骤/编辑都直接命中。
   旧实现每次预览都顺序 await 332 个文件（stat+exists+readFile 约 996 次桥调用），
   且 fileCache 上限 120 < 332，缓存反复被清空 → 进编辑器要卡、后续每次改也卡。 */
const SOURCE_ENTRY_CONCURRENCY = 8;
const sourceEntryCache = new WeakMap<object, Map<string, Promise<string>>>();

function sourceEntryCacheOf(files: object): Map<string, Promise<string>> {
  let cache = sourceEntryCache.get(files);
  if (!cache) {
    cache = new Map();
    sourceEntryCache.set(files, cache);
  }
  return cache;
}

function readSourceEntryDataUrl(file: {name?: string; path?: string; dataUrl?: string; mime?: string}): Promise<string> {
  const uri = String(file?.dataUrl || '').trim();
  if (!uri) return Promise.resolve('');
  if (uri.startsWith('data:')) return Promise.resolve(uri);
  const path = filePathOfUri(uri);
  const declared = String(file?.mime || '').trim().toLowerCase();
  const ext = extOfUri(path, 'png');
  const mime = (declared && declared !== 'application/octet-stream' ? declared : '')
    || (ext ? (MIME[ext] || mimeOfPath(path)) : mimeOfPath(path));
  if (!mime || mime === 'application/octet-stream') return Promise.resolve('');
  return RNFS.readFile(path, 'base64')
    .then(b64 => (b64 ? `data:${mime};base64,${b64}` : ''))
    .catch(() => '');
}

/**
 * FX-2665：简易图层上选的官方字模帧 → 引擎预览/编译共用的 componentId 键表。
 * 日期层在 designFromEditor 里会拆成 <id>-month / -day / -weekday / 文字，官方字模必须按
 * 每个实际组件登记，并且只落到用途匹配的组件（星期字模→weekday，数字字模→月/日）。
 * 种类不匹配的组件记进 mismatched：预览要清掉源稿按旧 sourceDir 解析出来的帧，
 * 与编译端「无效官方字模按默认字随包栅格」保持同一结果，绝不让预览正常、表上退回小字模。
 */
async function layerOfficialFontEntries(
  layers: any[],
  toUrl: (uri: string) => Promise<string>,
  skipOverride?: (layer: any, built: any, id: string) => boolean,
): Promise<{
  entries: Record<string, {kind: string; images: string[]; w?: number; h?: number}>;
  mismatched: Set<string>;
}> {
  const entries: Record<string, {kind: string; images: string[]; w?: number; h?: number}> = {};
  const mismatched = new Set<string>();
  for (let i = 0; i < (Array.isArray(layers) ? layers.length : 0); i += 1) {
    const layer = layers[i];
    if (!layer || layer.visible === false) continue;
    const font = layer.officialFont;
    if (!font || !Array.isArray(font.frames) || !font.frames.length) continue;
    const images: string[] = [];
    for (const frame of font.frames) {
      const url = await toUrl(String(frame?.dataUrl || ''));
      if (url) images.push(url);
    }
    if (!images.length) continue;
    const builtList = componentsOfLayer(layer, i);
    for (const built of builtList) {
      if (!built) continue;
      /* 键必须与 `designFromEditor` 里组件的 id 规则一致（它会过滤非法字符并截断）。 */
      const id = String((built as any).id || '')
        .replace(/[^A-Za-z0-9._-]/g, '-')
        .slice(0, 80);
      const need = officialKindFor(built);
      if (!id || !need) continue;
      const kind = String(font.kind || 'digits');
      if (kind !== need) {
        mismatched.add(id);
        continue;
      }
      if (skipOverride && skipOverride(layer, built, id)) continue;
      entries[id] = {
        kind,
        images,
        w: Number(font.frames[0]?.w) || 0,
        h: Number(font.frames[0]?.h) || 0,
      };
    }
  }
  return {entries, mismatched};
}

async function sourceEntryDataUrl(cache: Map<string, Promise<string>>, file: {name?: string; path?: string; dataUrl?: string; mime?: string}): Promise<string> {
  const uri = String(file?.dataUrl || '').trim();
  if (!uri) return '';
  const key = `${String(file?.name || file?.path || '')}|${uri}|${String(file?.mime || '')}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = readSourceEntryDataUrl(file);
    cache.set(key, pending);
  }
  return pending;
}

async function preloadSourceEntryUrls(files: {name?: string; path?: string; dataUrl?: string; mime?: string}[], cache: Map<string, Promise<string>>): Promise<void> {
  if (!files.length) return;
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      const file = files[cursor];
      cursor += 1;
      await sourceEntryDataUrl(cache, file);
    }
  };
  await Promise.all(Array.from({length: Math.min(SOURCE_ENTRY_CONCURRENCY, files.length)}, worker));
}

export type WizardPreviewPayload = {
  payload: RenderDesignPayload;
  /** 素材缺失/路径读不到时的说明（诊断页能看到）。 */
  warnings: string[];
};

type SourceWizardOptions = {
  excludeLayerId?: string | null;
  dropBackground?: boolean;
  aod?: boolean;
  at?: string;
  values?: Record<string, number>;
  aodWallpaperOnly?: boolean;
  dropAodBackground?: boolean;
  backgroundOnly?: boolean;
  transparentBackground?: boolean;
  /** 只渲染这一个组件（拖动时出真实切片用）；背景同时透明。 */
  onlyLayerId?: string | null;
  /** 控件槽当前预览页（`slot:<metric>` / `group:<key>`）；一次只画这一页，不叠别的页。 */
  controlPage?: string;
  /** FX-2784：设备真实分辨率（不传按 design.targetId 推导）。 */
  targetScreen?: number;
};

/** 只保留指定 id 的组件（含 AOD 投影后的扁平组件列表），背景/模式覆盖字段交给调用方处理。 */
function isolateDesignLayer(designObj: Record<string, any>, layerId: string): Record<string, any> {
  const id = String(layerId || '').trim();
  if (!id) return designObj;
  /* FX-2751：不 filter 组件/数组 —— 过滤会改变数组索引（componentOfLayer 的 z 与默认 id 都按索引），
     导致切片里的派生日期/文本重新走第一项布局。统一只切 visible，长度/顺序/z 全部保留。 */
  return designWithLayerPart(designObj, id, DRAG_PART.ONLY, {transparent: false});
}

const TRANSPARENT_BG = {color: '#00000000', opacity: 0, imageId: null, gradient: null};

/** 官方导入稿（带 sourceDesign/sourceEntries）：预览必须走与编译同一份混合稿 + 源素材，
 *  否则简化图层会把背景里已有的图标再画一套、电量/天气/槽位图标错位（Link 不会）。 */
function isSourceBackedDesign(design: EditorDesign): boolean {
  const d = design as Record<string, any>;
  return Boolean(d && d.sourceDesign && Array.isArray(d.sourceEntries) && d.sourceEntries.length);
}

type SourceBackedBase = {
  d: Record<string, any>;
  warnings: string[];
  hybrid: Record<string, any>;
  resolved: Record<string, any>;
  resolvedDesign: Record<string, any>;
  previewOfficialFonts: Record<string, any> | undefined;
  sourceScreen: number;
  pageInfo: any;
  controlOptions: {masterWidth: number; sourceScreen: number; baseStyles: Record<string, any>};
  activeControlPage: any;
};

/* FX-2678（站长：官方模板导入后拖动/改样式很卡）：同一份设计对象的混合稿/源素材解析
   只算一次 —— 拖动底图、透明切片、主预览三次调用以前各自重克隆 sourceDesign 并重扫
   300+ 源条目（resolveImportSourceAssets），JS 线程被占满。按 design 对象身份缓存，
   每次编辑产生新 design 对象自然失效。 */
const sourceBaseCache = new WeakMap<object, Map<string, Promise<SourceBackedBase>>>();

function sourceBaseKeyOf(screen: number, options: SourceWizardOptions): string {
  return [
    screen,
    options.controlPage || '',
    options.dropBackground ? '1' : '0',
    options.dropAodBackground ? '1' : '0',
    options.backgroundOnly ? '1' : '0',
    options.aodWallpaperOnly ? '1' : '0',
  ].join('|');
}

type CachedSourceResolution = {
  resolved: Record<string, any>;
  hybridDesign: Record<string, any>;
  sourceComponents: any[];
  sourceBackground: any;
};

/* FX-PERF（26.12.25）：官方源包预览曾经每改一次尺寸/位置都完整重跑 resolveImportSourceAssets
   —— 重扫 300+ 源条目、字模目录、透传图标，滑杆/拖动直接卡死。
   这里按「素材解析真正依赖的引用/字模/状态帧」做签名缓存；几何/颜色等不影响素材解析的改动命中缓存，
   再把解析器对组件的补丁（状态帧 / 控件图标 / 电量%）按差异叠回新混合稿。 */
const sourceResolutionCache = new WeakMap<object, Map<string, CachedSourceResolution>>();

function isRecord(value: any): boolean {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function resolutionSignatureOf(hybrid: Record<string, any>): string {
  const comps = Array.isArray(hybrid.components) ? hybrid.components : [];
  const parts: any[] = [
    hybrid.background || null,
    hybrid.modeOverrides?.aod?.background || null,
    hybrid.stateFrameFills || null,
  ];
  for (const comp of comps) {
    const style = comp?.style || {};
    const binding = comp?.binding || {};
    parts.push([
      comp?.id,
      comp?.type,
      comp?.visible !== false,
      binding.metric,
      binding.controlPreview,
      Array.isArray(binding.controlMetrics) ? binding.controlMetrics : null,
      Array.isArray(binding.controlSlots)
        ? binding.controlSlots.map((slot: any) => [slot?.id, slot?.icon, slot?.icon?.file, slot?.icon?.assetId])
        : null,
      binding.frames || null,
      style.iconAssetId,
      style.percentIconAssetId,
      style.slotImage || null,
      style.chartPage || null,
      style.iconSet || null,
      style.iconGlyph,
      style.iconColor,
      style.officialFont || null,
      style.slotFonts || null,
      style.aodFont || null,
      style.langFonts || null,
    ]);
  }
  try {
    return JSON.stringify(parts);
  } catch {
    return '';
  }
}

function applyResolverDiff(base: any, patched: any, target: any): any {
  if (patched === base) return target;
  if (!isRecord(patched) || !isRecord(base) || !isRecord(target)) return patched;
  let out: any = target;
  let changed = false;
  for (const key of Object.keys(patched)) {
    const pv = patched[key];
    const bv = base[key];
    const tv = target[key];
    if (pv === bv) continue;
    let nv: any;
    if (isRecord(pv) && isRecord(bv) && isRecord(tv)) nv = applyResolverDiff(bv, pv, tv);
    else nv = pv;
    if (nv !== tv) {
      if (!changed) {
        out = {...target};
        changed = true;
      }
      out[key] = nv;
    }
  }
  return changed ? out : target;
}

function reapplyResolvedDesign(cached: CachedSourceResolution, hybrid: Record<string, any>): Record<string, any> {
  const patched = cached.resolved.design || {};
  if (patched === cached.hybridDesign) return hybrid;
  const base = {
    background: cached.sourceBackground,
    components: cached.sourceComponents,
  };
  let out: Record<string, any> = hybrid;
  if (patched.background !== base.background) {
    out = {
      ...out,
      background: applyResolverDiff(base.background || {}, patched.background || {}, hybrid.background || {}),
    };
  }
  if (patched.components !== base.components
    && Array.isArray(patched.components)
    && Array.isArray(hybrid.components)
    && patched.components.length === hybrid.components.length) {
    let changed = false;
    const next = hybrid.components.map((comp: any, index: number) => {
      const bc = base.components[index];
      const pc = patched.components[index];
      if (!bc || !pc || String(bc.id || '') !== String(pc.id || '')) return comp;
      const merged = applyResolverDiff(bc, pc, comp);
      if (merged !== comp) changed = true;
      return merged;
    });
    if (changed) out = {...out, components: next};
  }
  return out;
}

async function buildSourceBackedBase(
  design: EditorDesign,
  screen: number,
  options: SourceWizardOptions,
): Promise<SourceBackedBase> {
  const warnings: string[] = [];
  const d = design as Record<string, any>;
  const bgDataUrl = d.backgroundImage ? await toDataUrl(String(d.backgroundImage)) : '';
  const aodBgDataUrl = d.sourceAodBackgroundDataUrl ? await toDataUrl(String(d.sourceAodBackgroundDataUrl)) : '';
  /* FX-2657：用户确认烧屏风险后自选的息屏壁纸（aod.backgroundImage）随 hybrid 背景带进去。 */
  const aodWallpaperDataUrl = d.aod?.backgroundImage ? await toDataUrl(String(d.aod.backgroundImage)) : '';
  let hybrid = buildHybridDesignFromSource({
    ...d,
    ...(bgDataUrl ? {backgroundImage: bgDataUrl} : null),
    ...(aodWallpaperDataUrl ? {aod: {...(d.aod || {}), backgroundImage: aodWallpaperDataUrl}} : null),
    ...(aodBgDataUrl ? {sourceAodBackgroundDataUrl: aodBgDataUrl} : null),
  } as any) as Record<string, any> | null;
  if (!hybrid) {
    warnings.push('HYBRID_SOURCE_MISSING');
    return {
      d, warnings, hybrid: {}, resolved: {}, resolvedDesign: {}, previewOfficialFonts: undefined,
      sourceScreen: 466, pageInfo: {pages: []}, controlOptions: {masterWidth: 800, sourceScreen: 466, baseStyles: {}},
      activeControlPage: null,
    };
  }
  hybrid = {...hybrid};
  /* FX-2658：息屏壁纸步骤由 RN 叠加照片手势层（与第 2 步亮屏壁纸同一交互），
     引擎底只出黑底，否则静止/拖动时会叠出两张壁纸。 */
  if (options.dropAodBackground && hybrid.modeOverrides?.aod) {
    hybrid.modeOverrides = {
      ...hybrid.modeOverrides,
      aod: {
        ...hybrid.modeOverrides.aod,
        background: {color: '#000000', opacity: 1, imageId: null},
      },
    };
  }
  /* FX-2656：控件槽一次只画一页。`complication` 与同族 `keyFamily:"control"` 组件
     （控件槽日期/电量等）都是同一个槽的可选项 —— 以前整族一起画，数值/图标/日期
     全叠在一块儿。现在按 `controlPage`（默认当前 controlPreview）只留这一页，
     并按该指标自己的 rect/fontSize/align/color 定位。 */
  const sourceScreen = Number(d.importMeta?.sourceConfig?.screen) || Number(d.importMeta?.sourceScreen) || 466;
  /* FX-2658：记下源稿默认 style —— 控件槽分页预览只在用户没改过该字段时套源默认值。 */
  const sourceBaseStyles: Record<string, any> = {};
  const srcComps = Array.isArray(d.sourceDesign?.components) ? d.sourceDesign.components : [];
  const srcAodOverrides = Array.isArray(d.sourceDesign?.modeOverrides?.aod?.components) ? d.sourceDesign.modeOverrides.aod.components : [];
  for (const comp of srcComps) {
    const id = String(comp?.id || '');
    if (!id) continue;
    const ov = srcAodOverrides.find((item: any) => String(item?.id || '') === id);
    sourceBaseStyles[id] = {...(comp?.style || {}), ...(ov?.style || {})};
  }
  const controlOptions = {masterWidth: 800, sourceScreen, baseStyles: sourceBaseStyles};
  const pageInfo = controlSlotPagesOf(hybrid.components || []);
  const complicationForPage = (Array.isArray(hybrid.components) ? hybrid.components : []).find((c: any) => isControlSlotComponent(c)) || null;
  const activeControlPage = pageInfo.pages.find((p: any) => p.id === options.controlPage)
    || pageInfo.pages.find((p: any) => p.id === defaultControlPageId(pageInfo.pages, complicationForPage))
    || pageInfo.pages[0]
    || null;
  if (pageInfo.pages.length) {
    hybrid.components = applyControlSlotPageToComponents(hybrid.components || [], options.controlPage, controlOptions);
  }
  /* 背景步骤：引擎只出底（不含照片），照片由 RN 层单独拖动显示（与简化稿同一交互）。 */
  if (options.dropBackground) {
    hybrid.background = {...(hybrid.background || {}), color: '#000000', opacity: 1, imageId: null, dataUri: undefined, zoom: 1, offsetX: 0, offsetY: 0};
  }
  /* FX-2751：透明底只改最终 view，不改共享的源解析底稿，保证整帧/底图/切片共用同一份快照。 */
  if (options.backgroundOnly) {
    hybrid.components = [];
    if (hybrid.modeOverrides?.aod) hybrid.modeOverrides = {...hybrid.modeOverrides, aod: {...hybrid.modeOverrides.aod, components: []}};
  }
  if (options.aodWallpaperOnly) {
    hybrid.components = [];
    if (hybrid.modeOverrides?.aod) hybrid.modeOverrides = {...hybrid.modeOverrides, aod: {...hybrid.modeOverrides.aod, components: []}};
  }
  const dir = String(d.importMeta?.sourceDir || d.importMeta?.sourceConfig?.dir || 'watchface_800x800').replace(/\/+$/, '');
  const sourceFiles = Array.isArray(d.sourceEntries) ? d.sourceEntries : [];
  /* FX-2819（换色/改样式卡顿）：解析缓存命中时不再重扫 300+ 源条目构造 entries
     （以前每次换色都要 await 全部源文件 dataUrl + 重建 entries，哪怕命中缓存）。 */
  const resolutionKey = resolutionSignatureOf(hybrid);
  let perSource = sourceResolutionCache.get(sourceFiles as object);
  if (!perSource) {
    perSource = new Map();
    sourceResolutionCache.set(sourceFiles as object, perSource);
  }
  const cachedResolution = resolutionKey ? perSource.get(resolutionKey) : undefined;
  let resolved: Record<string, any>;
  if (cachedResolution) {
    resolved = {
      ...cachedResolution.resolved,
      design: reapplyResolvedDesign(cachedResolution, hybrid),
    };
  } else {
    const entries: {path: string; dataUrl: string; width: number; height: number; mime?: string}[] = [];
    const seenPaths = new Set<string>();
    const entryUrlCache = sourceEntryCacheOf(sourceFiles);
    await preloadSourceEntryUrls(sourceFiles, entryUrlCache);
    for (const file of sourceFiles) {
      const name = String(file?.name || '').replace(/^\/+/, '');
      const dataUrl = await sourceEntryDataUrl(entryUrlCache, file);
      if (!name || !dataUrl) continue;
      /* 严格 V2 07：源路径已带分辨率目录时保持原样（两尺寸同名异图不覆盖）；旧稿不带则补 dir。 */
      const path = /^watchface_\d+x\d+\//.test(name) ? name : `${dir}/${name}`;
      if (seenPaths.has(path)) continue;
      seenPaths.add(path);
      entries.push({path, dataUrl, width: Number(file?.width) || 0, height: Number(file?.height) || 0, mime: String(file?.mime || '') || mimeOfPath(path)});
    }
    if (bgDataUrl && !entries.some((e) => e.path === `${dir}/background.png`)) {
      entries.push({path: `${dir}/background.png`, dataUrl: bgDataUrl, width: 0, height: 0});
    }
    if (aodBgDataUrl) {
      if (!entries.some((e) => e.path === 'assets/images/aod_bg_import.png')) {
        entries.push({path: 'assets/images/aod_bg_import.png', dataUrl: aodBgDataUrl, width: 0, height: 0});
      }
      if (!entries.some((e) => e.path === `${dir}/AODbg.png`)) {
        entries.push({path: `${dir}/AODbg.png`, dataUrl: aodBgDataUrl, width: 0, height: 0});
      }
    }
    resolved = resolveImportSourceAssets({design: hybrid, entries}) as Record<string, any>;
    if (resolutionKey) {
      perSource.set(resolutionKey, {
        resolved,
        hybridDesign: hybrid,
        sourceComponents: Array.isArray(hybrid.components) ? hybrid.components : [],
        sourceBackground: hybrid.background,
      });
      if (perSource.size > 24) {
        const oldest = perSource.keys().next().value;
        if (oldest != null) perSource.delete(oldest);
      }
    }
  }
  /* FX-2665：简易图层上新选/换的官方字模帧合并进预览（优先于源稿旧 sourceDir 解析结果）；
     无效/种类不匹配的官方引用清掉，与编译端一样回退默认字，避免预览字号正常但表上退回小字模。 */
  {
    const srcOfficialById = new Map<string, string>();
    for (const comp of [...(Array.isArray(d.sourceDesign?.components) ? d.sourceDesign.components : []),
      ...(Array.isArray(d.sourceDesign?.modeOverrides?.aod?.components) ? d.sourceDesign.modeOverrides.aod.components : [])]) {
      const cid = String((comp as any)?.id || '');
      const fid = String((comp as any)?.style?.officialFont?.id || '');
      if (cid && fid && !srcOfficialById.has(cid)) srcOfficialById.set(cid, fid);
    }
    const baseOfficial = resolved.officialFonts && typeof resolved.officialFonts === 'object' ? resolved.officialFonts : {};
    const layerFonts = await layerOfficialFontEntries(d.layers || [], toDataUrl, (layer, _built, id) => {
      if (!layer?.sourceRef) return false;
      const original = srcOfficialById.get(id);
      if (!original) return false;
      return original === String(layer?.officialFont?.id || '') && Boolean(baseOfficial[id]);
    });
    const mergedOfficial: Record<string, any> = {...baseOfficial};
    for (const id of layerFonts.mismatched) delete mergedOfficial[id];
    for (const [id, entry] of Object.entries(layerFonts.entries)) mergedOfficial[id] = entry;
    if (Object.keys(mergedOfficial).length) resolved.officialFonts = mergedOfficial;
    else delete resolved.officialFonts;
  }
  /* FX-2662：同族组页（电量 / 日期）与槽指标页都不显示源包 `control_*` 透传：
     槽指标页当前图标由组件 `paintIcon` 按该指标自己的绝对坐标画（与编译同一份），
     源包 `control_hr_icon` 等旧透传再贴一层会压在数值/同族日期上（FOCUS 实测）。 */
  if (activeControlPage && (activeControlPage.kind === 'group' || activeControlPage.kind === 'slot') && Array.isArray(resolved.passthrough)) {
    resolved.passthrough = resolved.passthrough.filter((plan: any) => !/^control_/.test(String(plan?.configKey || '')));
  }
  /* FX-2632：预览日期语言跟系统语言（中文表看中文星期字库），只动预览副本；编译仍写源包全部语言。 */
  const localizedPreview = localizePreviewDateDesign(resolved.design || hybrid, resolved.officialFonts, currentPreviewLanguage()) as {
    design: Record<string, any>;
    officialFonts?: Record<string, {kind: string; images: string[]; w?: number; h?: number}>;
  };
  const resolvedDesign = localizedPreview.design;
  const previewOfficialFonts = localizedPreview.officialFonts || resolved.officialFonts;
  return {d, warnings, hybrid, resolved, resolvedDesign, previewOfficialFonts, sourceScreen, pageInfo, controlOptions, activeControlPage};
}

async function buildSourceBackedWizardPayload(
  design: EditorDesign,
  screen: number,
  options: SourceWizardOptions,
): Promise<WizardPreviewPayload | null> {
  const cacheKey = sourceBaseKeyOf(screen, options);
  let perDesign = sourceBaseCache.get(design as object);
  if (!perDesign) {
    perDesign = new Map();
    sourceBaseCache.set(design as object, perDesign);
  }
  let pending = perDesign.get(cacheKey);
  if (!pending) {
    pending = buildSourceBackedBase(design, screen, options).catch(error => {
      perDesign!.delete(cacheKey);
      throw error;
    });
    perDesign.set(cacheKey, pending);
  }
  const base = await pending;
  if (!base.hybrid || !Object.keys(base.hybrid).length) return null;
  const {d, warnings, hybrid, resolved, previewOfficialFonts, sourceScreen, pageInfo, controlOptions} = base;
  let resolvedDesign = base.resolvedDesign;
  const excludeId = options.excludeLayerId ? String(options.excludeLayerId) : '';
  if (excludeId) {
    /* FX-2691/FX-2751：派生组件（日期拆分等）也属于该层；只切 visible 不删数组项，保持索引、z 与布局基准。 */
    resolvedDesign = designWithLayerPart(resolvedDesign, excludeId, DRAG_PART.EXCLUDE, {transparent: false});
  }
  /* 2026-12-19：AOD 拖动切片也必须走 AOD 视图；transparent 只在 AOD 投影之后再清底/模式覆盖。 */
  let view: Record<string, any> = options.aod ? aodPreviewDesign(resolvedDesign) : resolvedDesign;
  if (options.transparentBackground) {
    view = {...view, background: {...TRANSPARENT_BG}, modeOverrides: undefined};
  }
  /* AOD 投影/本地化可能把隐藏项再展开一次 —— 这里再套一次同页过滤（幂等）。 */
  if (pageInfo.pages.length && Array.isArray(view.components)) {
    view = {...view, components: applyControlSlotPageToComponents(view.components, options.controlPage, controlOptions)};
  }
  if (options.onlyLayerId) view = designWithLayerPart(view, String(options.onlyLayerId), DRAG_PART.ONLY, {transparent: false});
  const onlyId = options.onlyLayerId ? String(options.onlyLayerId) : '';
  /* FX-2751：同一快照的整帧/底图/切片共用全量素材与字体，不再按选中层裁剪 assetLayers/fonts，
     否则底图和切片可能因缺字体/图标而退化成另一套排版。 */
  const pickLayer = (_layer: any) => true;
  const designObj = view as Record<string, any>;
  const designText = JSON.stringify(designObj);
  const allAssets: Record<string, string[]> = {};
  for (const [key, value] of resolved.assets || []) allAssets[String(key)] = value.frames;
  const assets: Record<string, string[]> = {};
  const referenced = (key: string) => designText.includes(`"${key}"`) || designText.includes(`/${key}"`) || designText.includes(key);
  for (const [key, frames] of Object.entries(allAssets)) if (referenced(key)) assets[key] = frames;
  for (const plan of Array.isArray(resolved.passthrough) ? resolved.passthrough : []) {
    const id = String((plan as {assetId?: string})?.assetId || '');
    if (id && allAssets[id]) assets[id] = allAssets[id];
  }
  const batteryFrames: Record<string, string[]> = {};
  for (const [key, value] of resolved.batteryFrames || []) batteryFrames[String(key)] = value;
  /* FX-2675：简易稿里自定义的电量 12 帧（单图生成 / 12 张序列帧）优先带进预览。 */
  for (const [key, value] of customBatteryFramesOfDesign(d)) batteryFrames[String(key)] = value;
  /* FX-2630：独立数据层自选官方 PNG 图标 —— 按 designFromEditor 的同一素材 id 带给引擎。 */
  for (let i = 0; i < (Array.isArray(d.layers) ? d.layers.length : 0); i += 1) {
    const layer: any = d.layers[i];
    if (!pickLayer(layer)) continue;
    const url = String(layer?.iconImage || '');
    if (!url) continue;
    const assetId = metricIconAssetId(layer, i, layer.kind);
    const dataUrl = await toDataUrl(url);
    if (dataUrl) assets[assetId] = [dataUrl];
  }
  for (let i = 0; i < (Array.isArray(d.aod?.layers) ? d.aod.layers.length : 0); i += 1) {
    const layer: any = d.aod.layers[i];
    if (!pickLayer(layer)) continue;
    const url = String(layer?.iconImage || '');
    if (!url) continue;
    const assetId = metricIconAssetId(layer, i, layer.kind);
    const dataUrl = await toDataUrl(url);
    if (dataUrl) assets[assetId] = [dataUrl];
  }
  /* 严格 V2 07：源稿预览补齐新增图片层与控件槽图标（旧路径只补了 iconImage，漏槽图/前景）。 */
  for (const layer of [...(Array.isArray(d.layers) ? d.layers : []), ...(Array.isArray(d.aod?.layers) ? d.aod.layers : [])].filter(pickLayer)) {
    if (!layer) continue;
    const imageId = String(layer.imageId || '');
    const imageData = String(layer.imageData || '');
    if (imageId && imageData) {
      const url = await toDataUrl(imageData);
      if (url) assets[imageId] = [url];
    }
    if (layer.kind === 'slot') {
      /* 独立图标层 slotIcons 为空时沿用同屏数据层的图标（否则切片退回默认大号字形）。 */
      let iconSpecs: Record<string, any> =
        layer.slotIcons && typeof layer.slotIcons === 'object' ? (layer.slotIcons as Record<string, any>) : {};
      if (!Object.keys(iconSpecs).length && layer.iconOnly === true) {
        const aodLayers = Array.isArray((d as any).aod?.layers) ? ((d as any).aod.layers as any[]) : [];
        const list = aodLayers.includes(layer) ? aodLayers : d.layers;
        const data = (Array.isArray(list) ? list : []).find(
          (l: any) => l && l.kind === 'slot' && l.iconOnly !== true && l.visible !== false
            && l.slotIcons && Object.keys(l.slotIcons).length,
        );
        if (data?.slotIcons) iconSpecs = data.slotIcons as Record<string, any>;
      }
      for (const [metric, spec] of Object.entries(iconSpecs)) {
        const img = String(spec?.image || '');
        if (!img) continue;
        const url = await toDataUrl(img);
        if (url) {
          assets[slotIconKey(layer, metric, img)] = [url];
          assets[slotIconKey(layer, metric, String(spec.image))] = [url];
        }
      }
    }
  }
  /* 开源 / 上传字体：与简化稿同一条读取规则（官方稿换了字体时也生效）。 */
  const fonts: Record<string, {dataUrl: string}> = {};
  if (!options.backgroundOnly) {
    /* 亮屏 + 息屏层的开源/上传字体都带进 payload（否则 AOD/第 8 步会退回系统字体，出现两套字形）。 */
    const fontLayers = [
      ...(Array.isArray(d.layers) ? d.layers : []),
      ...(Array.isArray(d.aod?.layers) ? d.aod.layers : []),
    ].filter(pickLayer);
    for (const layer of fontLayers) {
      const family = String(layer?.fontFamily || '').trim();
      const file = String(layer?.fontFile || '').trim();
      if (!family || !file || fonts[family] || layer?.officialFont) continue;
      const candidates: string[] = [];
      if (/^(file:|\/|[A-Za-z]:[\\/])/.test(file)) candidates.push(file.replace(/^file:\/\//, ''));
      else candidates.push(`${RNFS.DocumentDirectoryPath}/fonts/${file.replace(/[^a-zA-Z0-9._-]/g, '__')}`);
      for (const path of candidates) {
        try {
          if (!(await RNFS.exists(path))) continue;
          const b64 = await RNFS.readFile(path, 'base64');
          if (!b64) continue;
          const ext = ((path.split('.').pop() || file.split('.').pop()) || 'ttf').toLowerCase();
          const mime = ext === 'woff2' ? 'font/woff2' : ext === 'woff' ? 'font/woff' : ext === 'otf' ? 'font/otf' : 'font/ttf';
          fonts[family] = {dataUrl: `data:${mime};base64,${b64}`};
          break;
        } catch { /* 尝试下一个候选路径 */ }
      }
      if (!fonts[family]) warnings.push(`FONT_FILE_MISSING:${family}`);
    }
  }
  /* FX-2704：源稿导入的自建息屏（custom AOD）里换了官方字模/换成开源字体时，
     预览官方字模也要用息屏层这份，不能继续用亮屏源稿解析出的字模。 */
  let finalOfficialFonts = previewOfficialFonts;
  if (options.aod && d.aod && d.aod.mode === 'custom' && Array.isArray(d.aod.layers)) {
    const aodLayerFonts = await layerOfficialFontEntries(
      d.aod.layers.filter((layer: any) => layer && layer.visible !== false),
      toDataUrl,
    );
    const affectedIds = new Set<string>();
    for (let i = 0; i < d.aod.layers.length; i += 1) {
      const layer = d.aod.layers[i];
      if (!layer || layer.visible === false) continue;
      for (const built of componentsOfLayer(layer, i)) {
        const id = String((built as any)?.id || '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
        if (id) affectedIds.add(id);
      }
    }
    const mergedOfficial: Record<string, any> = {...(previewOfficialFonts || {})};
    for (const id of affectedIds) delete mergedOfficial[id];
    for (const id of aodLayerFonts.mismatched) delete mergedOfficial[id];
    for (const [id, entry] of Object.entries(aodLayerFonts.entries)) mergedOfficial[id] = entry;
    finalOfficialFonts = Object.keys(mergedOfficial).length ? mergedOfficial : undefined;
  }
  const payloadSourceScreen = Number(d.importMeta?.sourceConfig?.screen) || Number(d.importMeta?.sourceScreen) || 466;
  /* FX-2713：源包嵌套语言/槽位/AOD 字模按源机型 px 记录 fontSize；预览按 800 母版高度交给引擎。 */
  const sizedOfficialFonts = applyNestedOfficialFontSizesToPreview(
    designObj,
    finalOfficialFonts as Record<string, {kind: string; images: string[]; w?: number; h?: number}> | undefined,
    payloadSourceScreen,
  );
  const payload: RenderDesignPayload = {
    design: designObj,
    screen,
    mode: options.transparentBackground ? 'bright' : (options.aod ? 'aod' : 'bright'),
    roundMode: 'arc',
    sourceScreen: payloadSourceScreen,
    ...(targetScreenOf(d as any, options) > 0 ? {targetScreen: targetScreenOf(d as any, options)} : null),
    ...(() => {
      const boxes = deviceBoxesOf(designObj, targetScreenOf(d as any, options), options.transparentBackground ? 'bright' : (options.aod ? 'aod' : 'bright'));
      return boxes ? {deviceBoxes: boxes} : null;
    })(),
    master: {width: 800, height: 800},
    ...(Object.keys(assets).length ? {assets} : null),
    ...((sizedOfficialFonts && Object.keys(sizedOfficialFonts).length) ? {officialFonts: sizedOfficialFonts} : null),
    ...(Object.keys(batteryFrames).length ? {batteryFrames} : null),
    ...(Object.keys(resolved.iconFrames || {}).length ? {iconFrames: resolved.iconFrames} : null),
    /* 透传图标属于未建模的源层，不属于被选中的拖动切片；带进切片会让每个拖动元素都拖着一堆图标。 */
    ...(!onlyId && Array.isArray(resolved.passthrough) && resolved.passthrough.length ? {passthrough: resolved.passthrough} : null),
    ...(Object.keys(fonts).length ? {fonts} : null),
    ...(options.at ? {at: options.at} : null),
    values: options.values ? {...previewValues(), ...options.values} : previewValues(),
  };
  return {payload, warnings};
}

/**
 * @param excludeLayerId 出一张「不含这一层」的底图（拖动时用，避免重影）
 * @param dropBackground 背景步骤拖动照片时，底图不要带照片
 */
export async function buildWizardPayload(
  design: EditorDesign,
  screen: number,
  options: {
    excludeLayerId?: string | null;
    dropBackground?: boolean;
    aod?: boolean;
    /** 预览时刻（ISO）。引擎里按 UTC 取值 ⇒ 调用方传「本地时间平移到 UTC」的串。 */
    at?: string;
    /** 模拟读数（步数 / 心率 / 电量…）。 */
    values?: Record<string, number>;
    /** 只预览息屏壁纸（第 5 步）：不要任何亮屏 / 息屏元素。 */
    aodWallpaperOnly?: boolean;
    /** FX-2658：息屏壁纸步骤由 RN 照片层拖动，引擎底去掉 AOD 壁纸（避免叠两层）。 */
    dropAodBackground?: boolean;
    /**
     * 2026-12-15（站长）：编辑元素 / 样式时，引擎只出**背景**，所有元素交给矢量叠加层画。
     * 否则未选中的元素只能以引擎图里的像素存在（看起来「被烘焙」、点不到、跟选中的矢量层分辨率不一致）。
     */
    backgroundOnly?: boolean;
    /** 透明底（只烘焙前景图层用）：背景不画像素，产出一张透明背景 PNG。 */
    transparentBackground?: boolean;
    /** 只渲染这一个组件 id（拖动切片）；背景同时透明。 */
    onlyLayerId?: string | null;
    /** FX-2656：控件槽当前预览页（`slot:<metric>` / `group:<key>`）；一次只画这一页。 */
    controlPage?: string;
    /** FX-2784：覆盖设备真实分辨率（不传则按 design.targetId 推导）。 */
    targetScreen?: number;
  } = {},
): Promise<WizardPreviewPayload | null> {
  /* FX-2631：远程开源图标（不在引擎内置字表）先栅格成 PNG，预览/烘焙才与编辑器所选一致。 */
  design = await materializePaintedGlyphLayers(design, screen);
  if (isSourceBackedDesign(design)) return buildSourceBackedWizardPayload(design, screen, options);
  const warnings: string[] = [];
  const backgroundOnly = options.backgroundOnly === true;
  const excludedId = options.excludeLayerId ? String(options.excludeLayerId) : '';
  /* FX-2691：跟随亮屏（AOD follow）也要真的排除正在拖的那一层 —— 以前只有 custom AOD 走
     hiddenBase，follow 分支把 excludeLayerId 放过了，底图里旧元素留在原位。 */
  const layers = backgroundOnly
    ? []
    : (design.layers ?? []).filter(layer => layer);
  /**
   * 2026-12-15（站长）：「第 5 步只该显示息屏壁纸；息屏有元素才显示元素。」
   *
   * 引擎的 AOD 视图 = 亮屏组件 + `modeOverrides.aod`。所以「只显示息屏自己的元素」
   * 必须把不在息屏里的亮屏组件**显式隐藏**（不能靠少给覆盖：那等于全部跟随亮屏）。
   *   · 息屏有的 id（含拖动时被排除的那块）→ 覆盖 / 隐藏；
   *   · 息屏没有的亮屏 id → visible:false；
   *   · 第 5 步（aodWallpaperOnly）→ 全部隐藏，只剩息屏底色。
   */
  const customAod = design.aod?.mode === 'custom';
  const aodPreviewLayers =
    !backgroundOnly && !options.aodWallpaperOnly && customAod ? design.aod?.layers ?? [] : [];
  const visibleAod = aodPreviewLayers.filter(layer => layer);
  const aodIds = new Set(visibleAod.map(layer => layer.id));
  /* V2-14：只有 mode==='custom' 才是「独立息屏布局」；mode==='follow'（继承亮屏）不能把
     全部亮屏层标成 visible:false 当成自定义稿，否则「继承」预览变成空黑屏，和编译（无覆盖=继承）分叉。 */
  const hiddenBase = options.aod && !backgroundOnly && customAod
    ? (design.layers ?? [])
        .filter(layer => layer && !aodIds.has(layer.id))
        .map(layer => ({...layer, visible: false}))
    : [];
  const aodSource = backgroundOnly
    ? {...design.aod, mode: 'custom' as const, layers: []}
    : options.aod
      ? (customAod
          ? {...design.aod, mode: 'custom' as const, layers: [...visibleAod, ...hiddenBase]}
          : design.aod)
      : design.aod;
  const source = {
    ...design,
    layers,
    ...(aodSource ? {aod: aodSource} : null),
    ...(options.dropBackground ? {backgroundImage: undefined} : null),
  };
  const built = designJsonFromEditor(source as Record<string, any>, {
    targetId: design.targetId,
    /* 空白稿 / 只有息屏元素的稿也要能出预览帧（默认黑底），否则会永远卡在加载转圈。 */
    allowEmptyComponents: true,
  }) as {
    ok?: boolean;
    design?: Record<string, any>;
    message?: string;
  };
  if (!built?.ok || !built.design) return null;

  /* 息屏的元素来自 `design.aod.layers`：图片 / 官方字模也要按这些 id 交一份，
     否则息屏预览会退回系统字体（看起来「突然变大」）。 */
  const aodLayers = options.aodWallpaperOnly || backgroundOnly ? [] : aodPreviewLayers;
  /* 2026-12-15：亮屏预览不要混入 AOD 字模帧（同 id 的 AOD 层会把亮屏官方字模覆盖成息屏那套）；
     只有确实在预览息屏（options.aod）或烘焙透明前景时才带 AOD 层素材。 */
  const onlyId = options.onlyLayerId ? String(options.onlyLayerId) : '';
  const assetLayersAll = backgroundOnly
    ? []
    : options.aod
      ? [...layers, ...aodLayers]
      : [...layers];
  /* FX-2751：底图/切片/整帧共用同一套素材与字模（不因 onlyId 裁掉其它层资源）。 */
  const assetLayers = assetLayersAll;
  /* FX-2704：预览息屏的官方字模/字体样式取「息屏自己的层」。
     以前 custom AOD 把亮屏层也一起送进 layerOfficialFontEntries，同 id 时亮屏的官方字模
     会留在表里 → 息屏换字模/换字体预览不生效；这里按当前模式只取真正参与绘制的层。 */
  const fontSourceLayers = options.aod && customAod
    ? aodLayers.filter(layer => layer)
    : assetLayers;

  const assets: Record<string, string[]> = {};
  if (source.backgroundImage) {
    const url = await toDataUrl(String(source.backgroundImage));
    if (url) assets.bgphoto = [url];
    else warnings.push('BG_MISSING');
  }
  /* FX-2657：息屏壁纸（默认没有 = 纯黑）素材随 payload 交给引擎。 */
  const aodWallpaperUri = (options.aod || options.aodWallpaperOnly) && !options.dropAodBackground
    ? String((source.aod as {backgroundImage?: string} | undefined)?.backgroundImage || '')
    : '';
  if (aodWallpaperUri) {
    const url = await toDataUrl(aodWallpaperUri);
    if (url) assets[AOD_BG_IMAGE_ID] = [url];
    else warnings.push('AOD_BG_MISSING');
  }
  for (const layer of assetLayers) {
    if (!layer) continue;
    const imageId = String((layer as {imageId?: string}).imageId || '');
    const imageData = String((layer as {imageData?: string}).imageData || '');
    if (imageId && imageData) {
      const url = await toDataUrl(imageData);
      if (url) assets[imageId] = [url];
      else warnings.push(`IMG_MISSING:${imageId}`);
    }
    /* 控件槽官方图标（key 形如 sloticons:…，与 designFromEditor 的共享 slotIconKey 一致）。
       2026-12-26：独立图标层 slotIcons 为空时沿用同屏数据层的图标（否则切片里退回默认实心图标）。 */
    let icons = (layer as {slotIcons?: Record<string, {image?: string}>}).slotIcons ?? {};
    if (!Object.keys(icons).length && (layer as any).kind === 'slot' && (layer as any).iconOnly === true) {
      const sibling = assetLayers.find((l: any) => l && l.kind === 'slot' && l.iconOnly !== true && l.slotIcons && Object.keys(l.slotIcons).length);
      if (sibling) icons = (sibling as any).slotIcons;
    }
    for (const [metric, spec] of Object.entries(icons)) {
      if (!spec?.image) continue;
      const url = await toDataUrl(String(spec.image));
      if (url) assets[slotIconKey(layer, metric, String(spec.image))] = [url];
    }
    /* FX-2630：独立数据层自选官方 PNG 图标（步数/心率/卡路里）。 */
    const ownIconImage = String((layer as {iconImage?: string}).iconImage || '');
    if (ownIconImage) {
      const url = await toDataUrl(ownIconImage);
      const idx = assetLayers.indexOf(layer as typeof assetLayers[number]);
      if (url) assets[metricIconAssetId(layer, Math.max(0, idx), (layer as {kind?: string}).kind)] = [url];
    }
  }

  /* 开源 / 上传字体：引擎 WebView 里没有这些字体文件，必须按 family 交 dataUrl，
     否则第 8 步的预览会退回系统字体（看起来「两套字体」、字母/数字都不对）。 */
  const fonts: Record<string, {dataUrl: string}> = {};
  if (!backgroundOnly) {
    for (const layer of fontSourceLayers) {
      const family = String((layer as {fontFamily?: string}).fontFamily || '').trim();
      const file = String((layer as {fontFile?: string}).fontFile || '').trim();
      if (!family || !file || fonts[family] || (layer as {officialFont?: unknown}).officialFont) continue;
      /* 2026-12-16（站长：第 8 步换成另一套字体）：开源字体选中的 layer.fontFile 是
         `open/xxx.woff2` 这类字体库相对路径（真实字节缓存在 App 的 fonts 目录，和
         data/local/fonts.ts 的 cachePath 同一命名）；以前只认绝对 file:// 路径，第 8 步
         WebView 引擎拿不到字体，只能退回系统字体。上传字体仍是绝对路径，照旧读本地文件。 */
      const candidates: string[] = [];
      if (/^(file:|\/|[A-Za-z]:[\\/])/.test(file)) {
        candidates.push(file.replace(/^file:\/\//, ''));
      } else {
        candidates.push(`${RNFS.DocumentDirectoryPath}/fonts/${file.replace(/[^a-zA-Z0-9._-]/g, '__')}`);
      }
      for (const path of candidates) {
        try {
          if (!(await RNFS.exists(path))) continue;
          const b64 = await RNFS.readFile(path, 'base64');
          if (!b64) continue;
          const ext = ((path.split('.').pop() || file.split('.').pop()) || 'ttf').toLowerCase();
          const mime = ext === 'woff2' ? 'font/woff2' : ext === 'woff' ? 'font/woff' : ext === 'otf' ? 'font/otf' : 'font/ttf';
          fonts[family] = {dataUrl: `data:${mime};base64,${b64}`};
          break;
        } catch {
          /* 尝试下一个候选路径；都读不到时下面统一记 warning */
        }
      }
      if (!fonts[family]) warnings.push(`FONT_FILE_MISSING:${family}`);
    }
  }

  /* 官方字模：整帧交给引擎（键 = 实际组件 id，日期拆分后的月/日/星期各自匹配）。 */
  const layerFonts = await layerOfficialFontEntries(assetLayers, toDataUrl);
  const activeLayerFonts = fontSourceLayers === assetLayers
    ? layerFonts
    : await layerOfficialFontEntries(fontSourceLayers, toDataUrl);
  for (const layer of fontSourceLayers) {
    const font = (layer as {officialFont?: {id?: string; frames?: unknown[]}}).officialFont;
    if (!font?.frames?.length) continue;
    for (const built of componentsOfLayer(layer, 0)) {
      const id = String((built as any)?.id || '');
      if (!id || activeLayerFonts.mismatched.has(id)) continue;
      if (!activeLayerFonts.entries[id] && !warnings.some(w => w.includes(`FONT_MISSING:${String(font.id || '')}`))) {
        warnings.push(`FONT_MISSING:${String(font.id || '')}`);
      }
    }
  }
  const officialFonts = activeLayerFonts.entries;

  /* FX-2633：自建稿的息屏预览也必须真正切到 AOD 视图（以前只交了带 modeOverrides 的亮屏
     design，引擎不会替我们 applyModeOverrides ⇒ 点息屏预览画面完全不变/仍显示亮屏元素）。
     2026-12-19：透明切片（transparentBackground）也要先做 AOD 投影再清底，且只保留选中层，
     这样拖动的真实切片与整帧用同一份设计/时间/读数。 */
  let builtDesignForView = built.design as Record<string, any>;
  if (options.dropAodBackground) {
    const aodPrev = builtDesignForView.modeOverrides?.aod;
    builtDesignForView = {
      ...builtDesignForView,
      modeOverrides: {
        ...(builtDesignForView.modeOverrides || {}),
        aod: {
          ...(aodPrev || {}),
          background: {color: '#000000', opacity: 1, imageId: null},
        },
      },
    };
  }
  const viewDesign: Record<string, any> = options.aod
    ? aodPreviewDesign(builtDesignForView) as Record<string, any>
    : builtDesignForView;
  let renderDesign: Record<string, any> = options.transparentBackground
    ? {...viewDesign, background: {...TRANSPARENT_BG}, modeOverrides: undefined}
    : viewDesign;
  /* FX-2656：自建稿的控件槽同样一次只画当前页（隐藏同族叠层；按槽位几何覆盖）。 */
  if (Array.isArray(renderDesign.components) && renderDesign.components.some((c: any) => isControlSlotComponent(c))) {
    renderDesign = {
      ...renderDesign,
      components: applyControlSlotPageToComponents(renderDesign.components, options.controlPage, {masterWidth: 800, sourceScreen: 466}),
    };
  }
  if (excludedId) renderDesign = designWithLayerPart(renderDesign, excludedId, DRAG_PART.EXCLUDE, {transparent: false});
  if (options.onlyLayerId) renderDesign = designWithLayerPart(renderDesign, String(options.onlyLayerId), DRAG_PART.ONLY, {transparent: false});
  /* 2026-12-15（站长：导入 SLENDER 进简易编辑器时间/日期完全错位铺开）：
     officialFonts 的帧尺寸是按源稿母版（importMeta.sourceConfig.screen，官方模板通常是 800）
     来的；以前这里写死 466，引擎把每帧又乘 800/466≈1.716 倍，字模大一圈互相压住。
     源稿有写屏幕尺寸就用它，没有（纯新建/旧稿）才退回 466 口径。 */
  const sourceScreen = Number((design as Record<string, any>).importMeta?.sourceConfig?.screen)
    || Number((design as Record<string, any>).importMeta?.sourceScreen)
    || 466;
  const simpleBatteryFrames: Record<string, string[]> = {};
  for (const [key, value] of customBatteryFramesOfDesign(design)) simpleBatteryFrames[String(key)] = value;
  const payload: RenderDesignPayload = {
    design: renderDesign,
    screen,
    mode: options.transparentBackground ? 'bright' : (options.aod ? 'aod' : 'bright'),
    /* FX-2322：所有预览/烘焙都按圆形画布裁切（超出圆的部分透明），
       不再依赖外层 View 的 borderRadius 去遮（安卓某些机型上会露方角）。 */
    roundMode: 'arc',
    /* FX-2237bw：引擎图按 2× 出（调用方把 screen 放大），显示时缩小 ⇒ 不再模糊。 */
    sourceScreen,
    ...(targetScreenOf(design, options) > 0 ? {targetScreen: targetScreenOf(design, options)} : null),
    ...(() => {
      const boxes = deviceBoxesOf(renderDesign, targetScreenOf(design, options), options.transparentBackground ? 'bright' : (options.aod ? 'aod' : 'bright'));
      return boxes ? {deviceBoxes: boxes} : null;
    })(),
    master: {width: 800, height: 800},
    ...(Object.keys(assets).length ? {assets} : null),
    ...(Object.keys(officialFonts).length ? {officialFonts} : null),
    ...(Object.keys(fonts).length ? {fonts} : null),
    ...(Object.keys(simpleBatteryFrames).length ? {batteryFrames: simpleBatteryFrames} : null),
    ...(options.at ? {at: options.at} : null),
    values: options.values ? {...previewValues(), ...options.values} : previewValues(),
  };
  return {payload, warnings};
}

/** 缓存版本号：改这里可以让所有草稿强制重出一次图。 */
export const WIZARD_PREVIEW_VERSION = 1;
