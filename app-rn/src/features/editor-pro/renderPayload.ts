/**
 * FX-2184 / FX-2185：把 EditorProject 转成引擎 DesignRender 需要的 payload。
 *
 * 目标：App 编辑画布不再用 ProCanvas 重画，而是让引擎里的网页同源
 * `renderDesignToCanvas` 出像素（与 Link / 网页编辑器一致）。
 *
 * 素材解析全部走 `src/watchfaces/editor/ImportSourceAssets.mjs`（与
 * `tools/engine-render-parity.mjs` 同一份实现），App 这边只负责把
 * `project.entries` 交给它 —— 不再另写一套 id/路径规则。
 */
import RNFS from 'react-native-fs';
import {encodeBase64} from '../../data/local/base64';
import {
  resolveImportSourceAssets,
  dataUrlOfEntry,
} from '../../../../src/watchfaces/editor/ImportSourceAssets.mjs';
import {filePathOfUri, mimeOfPath, stableHash} from '../../../../src/watchfaces/editor/ResourceResolver.mjs';
import {describeLinkTemplate} from '../../../../src/watchfaces/editor/LinkStudioDetails.mjs';
import {aodPreviewDesign} from '../../../../src/watchfaces/editor/AodPreview.mjs';
import {currentPreviewLanguage, localizePreviewDateDesign} from '../../../../src/watchfaces/editor/PreviewDateLanguage.mjs';
import {previewValues} from '../../../../src/watchfaces/editor/PreviewSamples.mjs';
import {applyNestedOfficialFontSizesToPreview} from '../../editor-core/officialFontSizing.mjs';
import type {EditorProject} from '../../editor-core';
import type {LinkRenderPayload, RenderDesignPayload} from '../../engine/bridge';

const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const FILE_DATA_CACHE = new Map<string, string>();

/**
 * FX-2630：完整编辑器预览的黑图根因之一 —— 导入素材被 `materializeDesignAssets` 落成 `file://` 后，
 * 引擎页（WebView）读不到本地文件，`background.dataUri` / `aod background.dataUri` 之类被当成缺素材，
 * 亮屏与息屏预览都只剩纯黑。渲染前把设计里的 `file://` 图片路径读回 data URL（按路径缓存），
 * 不改工程本身；极小概率读不到时保持原值、仍走原有兜底。
 */
export async function hydrateProjectFileUris(project: EditorProject): Promise<EditorProject> {
  const design = project?.design as unknown;
  if (!design || typeof design !== 'object') return project;
  const cache = FILE_DATA_CACHE;
  const toData = async (uri: string): Promise<string> => {
    /* mtime/size 参与缓存键：替换槽图后不返回旧 data URL；冷启动模块缓存也重新校验。 */
    const path = filePathOfUri(uri);
    const mime = mimeOfPath(path);
    let key = `${uri}|${mime}`;
    try {
      const stat = await RNFS.stat(path);
      key = `${key}|${Number(stat?.mtime) || 0}|${Number(stat?.size) || 0}`;
    } catch {
      key = `${key}|nostat`;
    }
    const hit = cache.get(key);
    if (hit) return hit;
    try {
      const b64 = await RNFS.readFile(path, 'base64');
      if (!b64) return uri;
      const url = `data:${mime && mime !== 'application/octet-stream' ? mime : 'image/png'};base64,${b64}`;
      if (cache.size > 80) cache.clear();
      cache.set(key, url);
      return url;
    } catch {
      return uri;
    }
  };
  let changed = false;
  const walk = async (value: unknown, depth = 0): Promise<unknown> => {
    if (depth > 12 || value == null) return value;
    if (typeof value === 'string') {
      if (!value.startsWith('file://') || !IMAGE_RE.test(value)) return value;
      const next = await toData(value);
      if (next !== value) changed = true;
      return next;
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) out.push(await walk(item, depth + 1));
      return out;
    }
    if (typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return value;
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        out[key] = await walk(item, depth + 1);
      }
      return out;
    }
    return value;
  };
  try {
    const nextDesign = await walk(design) as Record<string, unknown>;
    return changed ? ({...project, design: nextDesign} as EditorProject) : project;
  } catch {
    return project;
  }
}

/** FX-2187：`entries` → dataURL 的缓存（WeakMap 跟数组身份走，工程换包才失效）。 */
const dataUrlCache = new WeakMap<object, Array<{path: string; data: Uint8Array; dataUrl?: string}>>();

function withDataUrls(project: EditorProject) {
  /* FX-2187：拖一下就会重渲一次；252 张 PNG 的 base64 不该每次重算。
     按 `entries` 数组身份缓存（工程编辑不会换数组，换包才会）。 */
  const cached = dataUrlCache.get(project.entries);
  if (cached) return cached;
  const list = project.entries.map(entry => ({
    path: entry.path,
    data: entry.data,
    dataUrl: IMAGE_RE.test(entry.path)
      ? dataUrlOfEntry({path: entry.path, data: entry.data})
      : undefined,
  }));
  dataUrlCache.set(project.entries, list);
  return list;
}

function collectFonts(project: EditorProject, design: Record<string, any>) {
  const fonts: NonNullable<RenderDesignPayload['fonts']> = {};
  const fontEntries = project.entries.filter(entry => /\.(woff2?|ttf|otf)$/i.test(entry.path));
  const norm = (p: string) => String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
  for (const component of design.components || []) {
    const style = component?.style || {};
    const family = String(style.fontFamily || '').trim();
    const file = String(style.fontFile || '').trim();
    if (!family || !file || fonts[family]) continue;
    const key = norm(file);
    const entry = fontEntries.find(item => {
      const path = norm(item.path);
      return path === key || path.endsWith(`/${key}`) || path.split('/').pop() === key.split('/').pop();
    });
    if (entry) fonts[family] = {dataUrl: `data:font/woff2;base64,${encodeBase64(entry.data)}`};
  }
  return Object.keys(fonts).length ? fonts : undefined;
}

/**
 * FX-2237bo：估算一次渲染要发给引擎的素材体积（KB）。
 *
 * 用途只有一个：万一「导入的官方模板画布空白」，诊断页能看出是不是 payload 太大
 * （WebView 的 postMessage 有大小上限，超了就静默失败）。
 */
export function payloadKb(payload: RenderDesignPayload): number {
  let chars = 0;
  const add = (value: unknown) => {
    if (typeof value === 'string') {
      chars += value.length;
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) add(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value as Record<string, unknown>)) add(item);
    }
  };
  add(payload.assets);
  add(payload.fonts);
  add(payload.officialFonts);
  add(payload.iconFrames);
  add(payload.batteryFrames);
  add(payload.passthrough);
  return Math.round(chars / 1024);
}

export function buildRenderPayload(
  project: EditorProject,
  screen: number,
  mode: 'bright' | 'aod' = 'bright',
  sample?: {at?: string; values?: Record<string, number>},
): RenderDesignPayload & {warnings?: string[]} {
  const resolved = resolveImportSourceAssets({
    design: project.design as Record<string, any>,
    entries: withDataUrls(project),
  });
  /* FX-2632：预览日期语言跟系统语言（中文表看中文星期字模），只动预览副本；编译仍写全部语言。 */
  const localizedResolved = localizePreviewDateDesign(resolved.design, resolved.officialFonts, currentPreviewLanguage()) as {
    design: Record<string, any>;
    officialFonts: typeof resolved.officialFonts;
  };
  const resolvedDesign = localizedResolved.design;
  const resolvedOfficialFonts = localizedResolved.officialFonts || resolved.officialFonts;
  /* FX-2237l：息屏走编译链同一份 AOD 视图（专属背景 / 丢烘焙层），
     不再让「亮屏渲染图 + 自绘压暗」装成息屏。 */
  const design = (mode === 'aod' ? aodPreviewDesign(resolvedDesign) : resolvedDesign) as Record<string, any>;
  /* FX-2726：完整编辑器预览也补上源包嵌套字模（langFonts / slotFonts / aodFont）的字号换算——
     与简易编辑器 wizardPreview、编译端 buildFontPlan 同一份 officialFontSizing 口径。 */
  const sourceScreenForFonts = Number(design?.importMeta?.sourceConfig?.screen) || 0;
  const sizedOfficialFonts = applyNestedOfficialFontSizesToPreview(
    design,
    resolvedOfficialFonts,
    sourceScreenForFonts || 800,
  ) || resolvedOfficialFonts;

  const assets: Record<string, string[]> = {};
  for (const [key, value] of resolved.assets) assets[key] = value.frames;
  /* FX-2237bv：只把**设计里真的引用到**的素材发给引擎。
     导入包动辄上百张 PNG，整包 postMessage 会超限/超时，画布就只剩背景（看起来像空白）。 */
  const designText = JSON.stringify(design);
  const referenced = (key: string) => designText.includes(`"${key}"`) || designText.includes(`/${key}"`) || designText.includes(key);
  const slim: Record<string, string[]> = {};
  for (const [key, frames] of Object.entries(assets)) {
    if (referenced(key)) slim[key] = frames;
  }
  /* 2026-12-15（对账）：透传图标（control_*_icon 等）的 assetId 是 `pt:<path>`，
     不在 design JSON 文本里 ⇒ 上面的 referenced() 会把它筛掉，App 预览少画源包图标。
     透传计划里列出的 assetId 必须全部随 payload 带上。 */
  for (const plan of Array.isArray(resolved.passthrough) ? resolved.passthrough : []) {
    const id = String((plan as {assetId?: string})?.assetId || "");
    if (id && assets[id]) slim[id] = assets[id];
  }
  const assetsOut = Object.keys(slim).length ? slim : assets;
  const batteryFrames: Record<string, string[]> = {};
  for (const [key, value] of resolved.batteryFrames) batteryFrames[key] = value;

  return {
    design,
    screen,
    mode,
    /* FX-2237bw（站长：「拖动时时间变了、松手又回来」）：
       引擎图与矢量叠加层必须用**同一份样例**（同一个时间/读数），否则拖动时显示的是另一个时间。
       `sourceScreen` 只影响「原生像素 → 母版」的换算，导入包本来就带自己的 sourceConfig，
       没带的（自绘稿）固定按 466 算，避免因为放大输出而改变字号。 */
    sourceScreen: Number(design?.importMeta?.sourceConfig?.screen) || 466,
    master: {width: 800, height: 800},
    assets: assetsOut,
    fonts: collectFonts(project, design),
    batteryFrames: Object.keys(batteryFrames).length ? batteryFrames : undefined,
    officialFonts: Object.keys(sizedOfficialFonts).length ? sizedOfficialFonts : undefined,
    iconFrames: Object.keys(resolved.iconFrames).length ? resolved.iconFrames : undefined,
    passthrough: resolved.passthrough.length ? resolved.passthrough : undefined,
    values: sample?.values ?? previewValues(),
    ...(sample?.at ? {at: String(sample.at)} : null),
    /* FX-2237bo：把素材解析的告警带出来（导入稿「画布空白」时，这一条直接说明缺了什么）。 */
    ...(Array.isArray((resolved as {warnings?: string[]}).warnings) && (resolved as {warnings?: string[]}).warnings!.length
      ? {warnings: (resolved as {warnings: string[]}).warnings}
      : null),
  };
}

/**
 * FX-2186：模板（官方包）走 **CorosLink 自己的 Studio 渲染器**。
 *
 * 只要工程来自一个真实源包（`importMeta.sourceConfig` 存在），就按 Link 的
 * `describeCorosWatchfaceTemplate()` 建模型 + 把源包 PNG 全部按路径交给它，
 * 画布由 Link 的原函数出像素 —— 与「用 Link 打开同一个包」逐像素一致。
 *
 * FX-2187：`mode` 支持亮屏 / 息屏（AOD 用 Link 的 `detailsForPreviewMode(...,"aod")`）。
 * 返回 null 表示这不是模板工程（自己新建的表盘），调用方继续用我们的 DesignRender。
 */

/** 同一份工程只建一次模型/素材（252 个 PNG 的 dataURL 不该每次重算）。 */
let cachedEntries: unknown = null;
let cachedSourceId: string | null = null;
let cachedDetails: LinkRenderPayload['details'] | null = null;
let cachedAssets: Record<string, string> | null = null;

function cacheKeyOf(project: EditorProject): string {
  const design = project.design as Record<string, any>;
  const meta = design?.importMeta?.sourceConfig || {};
  /* 条目内容指纹纳入缓存键：同数组身份里替换某张图后不命中旧缓存，冷启动重新计算。 */
  const entriesFingerprint = project.entries
    .map(entry => `${entry.path}:${String(entry.data?.length || 0)}:${stableHash(entry.data || new Uint8Array())}`)
    .join(';');
  return [
    project.entries.length,
    project.entries[0]?.path || '',
    String(meta.text || '').length,
    String(meta.screen || ''),
    String(design?.importMeta?.firmwareType || ''),
    entriesFingerprint,
  ].join('|');
}

export function buildLinkRenderPayload(
  project: EditorProject,
  screen: number,
  mode: 'bright' | 'aod' = 'bright',
): LinkRenderPayload | null {
  const design = project.design as Record<string, any>;
  const sourceConfig = design?.importMeta?.sourceConfig;
  if (!sourceConfig || !sourceConfig.text) return null;

  const key = cacheKeyOf(project);
  if (cachedDetails && cachedAssets && cachedSourceId === key) {
    return {
      details: cachedDetails,
      assets: cachedAssets,
      screen,
      mode,
      model: String(design?.importMeta?.firmwareType || '') || undefined,
    };
  }

  const entries = withDataUrls(project);
  const details = describeLinkTemplate(entries) as LinkRenderPayload['details'];
  if (!details.resolutions.length) return null;

  const assets: Record<string, string> = {};
  /* FX-2237h：只把 Link 渲染真正会用的 PNG 发给引擎（面包屑：details 里出现的路径 +
     background/AODbg/preview/thumbnail）。以前把源包 200+ 张 PNG 全塞进 payload，
     WebView 消息过大/超时 ⇒ 初始预览直接失败，看起来就是「没有数字」。 */
  const needed = new Set<string>();
  const collectPaths = (value: unknown) => {
    if (typeof value === 'string') {
      if (/\.png$/i.test(value)) needed.add(value.replace(/\\/g, '/'));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectPaths(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value as Record<string, unknown>)) collectPaths(item);
    }
  };
  collectPaths(details.resolutions);
  const neededBase = new Set([...needed].map(p => p.split('/').pop() || ''));
  const BACKGROUND_RE = /^(background|watchface_customize|aodbg|preview|thumbnail|thumb|cover)\.png$/i;
  for (const entry of entries) {
    if (!/\.png$/i.test(entry.path)) continue;
    const normalized = entry.path.replace(/\\/g, '/');
    const base = normalized.split('/').pop() || '';
    if (!needed.has(normalized) && !neededBase.has(base) && !BACKGROUND_RE.test(base)) continue;
    const url = entry.dataUrl || dataUrlOfEntry(entry);
    assets[entry.path] = url;
    assets[normalized] = url;
    assets[normalized.replace(/\//g, '\\')] = url;
  }
  /* 源包缺 `background.png` 时，App 导入的封面/背景 dataUri 补成 Link 认的那一条路径。 */
  const fallbackBackground = String(design?.background?.dataUri || '');
  if (fallbackBackground.startsWith('data:')) {
    for (const resolution of details.resolutions) {
      const key = `${resolution.directory}/background.png`;
      if (!assets[key]) assets[key] = fallbackBackground;
    }
  }

  cachedEntries = project.entries;
  cachedSourceId = key;
  cachedDetails = details;
  cachedAssets = assets;

  return {
    details,
    assets,
    screen,
    mode,
    model: String(design?.importMeta?.firmwareType || '') || undefined,
  };
}
