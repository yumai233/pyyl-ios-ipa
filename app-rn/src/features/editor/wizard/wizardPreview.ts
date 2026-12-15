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
    /**
     * 2026-12-15（站长）：编辑元素 / 样式时，引擎只出**背景**，所有元素交给矢量叠加层画。
     * 否则未选中的元素只能以引擎图里的像素存在（看起来「被烘焙」、点不到、跟选中的矢量层分辨率不一致）。
     */
    backgroundOnly?: boolean;
    /** 透明底（只烘焙前景图层用）：背景不画像素，产出一张透明背景 PNG。 */
    transparentBackground?: boolean;
  } = {},
): Promise<WizardPreviewPayload | null> {
  const warnings: string[] = [];
  const backgroundOnly = options.backgroundOnly === true;
  const layers = backgroundOnly
    ? []
    : (design.layers ?? []).filter(
        layer => layer && (options.aod || layer.id !== options.excludeLayerId),
      );
  /**
   * 2026-12-15（站长）：「第 5 步只该显示息屏壁纸；息屏有元素才显示元素。」
   *
   * 引擎的 AOD 视图 = 亮屏组件 + `modeOverrides.aod`。所以「只显示息屏自己的元素」
   * 必须把不在息屏里的亮屏组件**显式隐藏**（不能靠少给覆盖：那等于全部跟随亮屏）。
   *   · 息屏有的 id（含拖动时被排除的那块）→ 覆盖 / 隐藏；
   *   · 息屏没有的亮屏 id → visible:false；
   *   · 第 5 步（aodWallpaperOnly）→ 全部隐藏，只剩息屏底色。
   */
  const aodPreviewLayers =
    !backgroundOnly && !options.aodWallpaperOnly && design.aod?.mode === 'custom' ? design.aod.layers ?? [] : [];
  const visibleAod = aodPreviewLayers.filter(layer => layer && layer.id !== options.excludeLayerId);
  const aodIds = new Set(visibleAod.map(layer => layer.id));
  const hiddenBase = options.aod && !backgroundOnly
    ? (design.layers ?? [])
        .filter(layer => layer && !aodIds.has(layer.id))
        .map(layer => ({...layer, visible: false}))
    : [];
  const aodSource = backgroundOnly
    ? {...design.aod, mode: 'custom' as const, layers: []}
    : options.aod
      ? {...design.aod, mode: 'custom' as const, layers: [...visibleAod, ...hiddenBase]}
      : design.aod;
  const source = {
    ...design,
    layers,
    ...(aodSource ? {aod: aodSource} : null),
    ...(options.dropBackground ? {backgroundImage: undefined} : null),
  };
  const built = designJsonFromEditor(source as Record<string, any>, {
    targetId: design.targetId,
    allowEmptyComponents: backgroundOnly,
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
  const assetLayers = backgroundOnly
    ? []
    : options.aod
      ? [...layers, ...aodLayers]
      : [...layers];

  const assets: Record<string, string[]> = {};
  if (source.backgroundImage) {
    const url = await toDataUrl(String(source.backgroundImage));
    if (url) assets.bgphoto = [url];
    else warnings.push('BG_MISSING');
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
    /* 控件槽官方图标（id 与 `designFromEditor` 的约定一致）。 */
    const icons = (layer as {slotIcons?: Record<string, {image?: string}>}).slotIcons ?? {};
    for (const [metric, spec] of Object.entries(icons)) {
      if (!spec?.image) continue;
      const url = await toDataUrl(String(spec.image));
      if (url) assets[`sloticons:${String((layer as {id?: string}).id || '')}:${metric}`] = [url];
    }
  }

  /* 开源 / 上传字体：引擎 WebView 里没有这些字体文件，必须按 family 交 dataUrl，
     否则第 8 步的预览会退回系统字体（看起来「两套字体」、字母/数字都不对）。 */
  const fonts: Record<string, {dataUrl: string}> = {};
  if (!backgroundOnly) {
    for (const layer of assetLayers) {
      const family = String((layer as {fontFamily?: string}).fontFamily || '').trim();
      const file = String((layer as {fontFile?: string}).fontFile || '').trim();
      if (!family || !file || fonts[family] || (layer as {officialFont?: unknown}).officialFont) continue;
      const path = file.replace(/^file:\/\//, '');
      if (!path.startsWith('/')) continue;
      try {
        if (!(await RNFS.exists(path))) {
          warnings.push(`FONT_FILE_MISSING:${family}`);
          continue;
        }
        const b64 = await RNFS.readFile(path, 'base64');
        const ext = (path.split('.').pop() || 'ttf').toLowerCase();
        const mime = ext === 'woff2' ? 'font/woff2' : ext === 'woff' ? 'font/woff' : ext === 'otf' ? 'font/otf' : 'font/ttf';
        fonts[family] = {dataUrl: `data:${mime};base64,${b64}`};
      } catch {
        warnings.push(`FONT_FILE_MISSING:${family}`);
      }
    }
  }

  /* 官方字模：整帧交给引擎（键 = 组件 id，与网页同一个约定）。 */
  const officialFonts: Record<string, {kind: string; images: string[]; w?: number; h?: number}> = {};
  for (const layer of assetLayers) {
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
    /* 键必须与 `designFromEditor` 里组件的 id 规则一致（它会过滤非法字符并截断）。 */
    const layerKey = String((layer as {id?: string}).id || '')
      .replace(/[^A-Za-z0-9._-]/g, '-')
      .slice(0, 80);
    officialFonts[layerKey] = {
      kind: String(font.kind || 'digits'),
      images,
      w: Number(font.frames[0]?.w) || 0,
      h: Number(font.frames[0]?.h) || 0,
    };
  }

  const renderDesign = options.transparentBackground
    ? {
        ...built.design,
        background: {color: '#00000000', opacity: 0, imageId: null, gradient: null},
        modeOverrides: undefined,
      }
    : built.design;
  /* 2026-12-15（站长：导入 SLENDER 进简易编辑器时间/日期完全错位铺开）：
     officialFonts 的帧尺寸是按源稿母版（importMeta.sourceConfig.screen，官方模板通常是 800）
     来的；以前这里写死 466，引擎把每帧又乘 800/466≈1.716 倍，字模大一圈互相压住。
     源稿有写屏幕尺寸就用它，没有（纯新建/旧稿）才退回 466 口径。 */
  const sourceScreen = Number((design as Record<string, any>).importMeta?.sourceConfig?.screen)
    || Number((design as Record<string, any>).importMeta?.sourceScreen)
    || 466;
  const payload: RenderDesignPayload = {
    design: renderDesign,
    screen,
    mode: options.transparentBackground ? 'bright' : (options.aod ? 'aod' : 'bright'),
    /* FX-2237bw：引擎图按 2× 出（调用方把 screen 放大），显示时缩小 ⇒ 不再模糊。 */
    sourceScreen,
    master: {width: 800, height: 800},
    ...(Object.keys(assets).length ? {assets} : null),
    ...(Object.keys(officialFonts).length ? {officialFonts} : null),
    ...(Object.keys(fonts).length ? {fonts} : null),
    ...(options.at ? {at: options.at} : null),
    values: options.values ? {...previewValues(), ...options.values} : previewValues(),
  };
  return {payload, warnings};
}

/** 缓存版本号：改这里可以让所有草稿强制重出一次图。 */
export const WIZARD_PREVIEW_VERSION = 1;
