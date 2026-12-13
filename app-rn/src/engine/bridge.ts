/**
 * bridge.ts —— 本地编译桥（第二轮：真 BIN）。
 *
 * 链路（在隐藏 WebView 的引擎舱里跑，Hermes 只负责收发）：
 *   EditorDesign → 引擎 design → buildDesignPackage → retargetDesignPackage
 *   → compileDesignPackageToCoros → compileWatchface → BIN
 *
 * 硬校验：产物必须是表盘 BIN（ASCII 魔数，如 093A / 614A / 042R），长度 ≥ 10 KB；
 * ZIP（PK\x03\x04）一律拒绝。**不再有任何 ZIP 兜底**。
 */
import type {Design, EditorDesign, Layer} from '../domain/types';
import {sha256Hex} from './sha256';
import {decodeBase64, encodeBase64} from '../data/local/base64';
import {callEngine, isEngineReady} from './host/client';
import {WATCH_TARGETS} from '../domain/fixtures';
import {normalizeTargetId} from './targetId';

export {normalizeTargetId};

export type CompileResult = {
  bytes: Uint8Array;
  sha256: string;
  warnings: string[];
  /** 产物形态：只有 'bin'，ZIP 路径已删除。 */
  format: 'bin';
  model: string;
  magic: string;
  archiveBytes: number;
};

export type CompileProgress = (ratio: number | null, label: string) => void;

/** 编辑器 targetId → 引擎 model（8 个目标与 watchfaceTargets.mjs 同名）。 */
const ENGINE_MODEL: Record<string, string> = {
  'pace-pro': 'pace-pro',
  'pace-4-pro': 'pace-4-pro',
  'pace-4': 'pace-4',
  'pace-3': 'pace-3',
  nomad: 'nomad',
  'vertix-2': 'vertix-2',
  'vertix-2s': 'vertix-2s',
  'apex-4': 'apex-4',
  // 2.1 之前存下来的草稿用的是旧 id
  pace4: 'pace-4',
  pace3: 'pace-3',
  pacepro: 'pace-pro',
  vertix2: 'vertix-2',
  vertix2s: 'vertix-2s',
  apex2: 'apex-4',
  apex2pro: 'pace-4-pro',
  dura: 'nomad',
};

export function engineModelFor(targetId: string): string {
  return ENGINE_MODEL[targetId] ?? targetId;
}


const MIN_BIN_BYTES = 10 * 1024;

/**
 * 表盘 BIN 判据。
 * 真机固件用 **ASCII** 魔数（003 屏 + A/R），不是字节 0x09 0x3A：
 *   390 → "093A"、466 → "614A"、240 MIP → "042R"（`watchfaceBinTarget().magic`）。
 * 提示词里的 `0x09 0x3A` 是「093A」被当成十六进制的写法；这里两种都接受，
 * 但**绝不放行 ZIP**。
 */
export function assertWatchfaceBin(bytes: Uint8Array, expectedMagic?: string): string {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    throw new Error('编译产物是 ZIP（PK\\x03\\x04），拒绝当作表盘 BIN');
  }
  if (bytes.length < MIN_BIN_BYTES) {
    throw new Error(`编译产物太小（${bytes.length} B < 10 KB），不是表盘 BIN`);
  }
  const ascii =
    String.fromCharCode(bytes[0]) +
    String.fromCharCode(bytes[1]) +
    String.fromCharCode(bytes[2]) +
    String.fromCharCode(bytes[3]);
  const literal = bytes[0] === 0x09 && bytes[1] === 0x3a;
  const expectedOk = expectedMagic ? ascii === expectedMagic : /^[0-9]{3}[AR]$/.test(ascii);
  if (!expectedOk && !literal) {
    throw new Error(
      `编译产物不是表盘 BIN（魔数 ${ascii.replace(/[^ -~]/g, '?')}，期望 ${expectedMagic ?? '0xxxA/R'}）`,
    );
  }
  return ascii;
}

function validate(design: EditorDesign): string[] {
  const errors: string[] = [];
  const timeLayers = design.layers.filter(l => l.kind === 'time' && l.visible);
  if (!timeLayers.length) errors.push('时间必须有一份：先放一份时间再继续');
  if (timeLayers.length > 1) errors.push('时间只能有一份，删掉多余的那一个');
  for (const layer of design.layers) {
    if (layer.x < -0.2 || layer.x > 1.2 || layer.y < -0.2 || layer.y > 1.2) {
      errors.push(`「${layer.name}」跑到表盘外面了`);
    }
  }
  return errors;
}

export function validationErrors(design: EditorDesign): string[] {
  return validate(design);
}

/** 引擎舱是否已就绪（UI 用它决定「暂不可安装」还是「登录后安装」）。 */
export function canCompile(): boolean {
  return isEngineReady();
}

/** 主入口：编译一份编辑器设计，返回真 BIN 字节。 */
export async function compile(
  design: EditorDesign,
  targetId: string,
  onProgress?: CompileProgress,
): Promise<CompileResult> {
  targetId = normalizeTargetId(targetId);
  const errors = validate(design);
  if (errors.length) throw new Error(errors.join('\n'));

  onProgress?.(null, '发送到本地引擎');
  const model = engineModelFor(targetId);
  if (!WATCH_TARGETS.some(t => t.id === targetId)) {
    throw new Error(`未知机型：${targetId}`);
  }

  const res = await callEngine('compile', {
    model,
    name: design.name,
    palette: design.palette,
    photoBase64: design.backgroundImage ? design.backgroundImage.split(',').pop() ?? '' : '',
    photoZoom: design.backgroundZoom ?? 1,
    photoX: design.backgroundX ?? 0,
    photoY: design.backgroundY ?? 0,
    backgroundGradient: design.backgroundGradient ?? null,
    watchThemeColor: design.watchThemeColor,
    seed: 20260102,
    layers: design.layers.map(l => ({
      kind: l.kind,
      name: l.name,
      x: l.x,
      y: l.y,
      fontSize: l.fontSize,
      color: l.color,
      align: l.align,
      visible: l.visible,
      text: l.text,
      w: l.w,
      h: l.h,
      rotation: l.rotation,
      opacity: l.opacity,
      imageId: l.imageId,
      imageData: l.imageData,
      imageLayer: l.imageLayer,
      fontFamily: l.fontFamily,
      fontFile: l.fontFile,
      fontSource: l.fontSource,
      fontWeight: l.fontWeight,
      strokeWidth: l.strokeWidth,
      strokeColor: l.strokeColor,
      letterSpacing: l.letterSpacing,
      shadowBlur: l.shadowBlur,
      shadowColor: l.shadowColor,
      shadowAlpha: l.shadowAlpha,
      glow: l.glow,
      glowColor: l.glowColor,
      glowAlpha: l.glowAlpha,
      shape: l.shape,
      radius: l.radius,
      fillColor: l.fillColor,
      shapeStrokeWidth: l.shapeStrokeWidth,
      shapeStrokeColor: l.shapeStrokeColor,
      iconColor: l.iconColor,
      iconScale: l.iconScale,
      iconOffsetX: l.iconOffsetX,
      iconOffsetY: l.iconOffsetY,
      textGradient: l.textGradient,
      iconGradient: l.iconGradient,
      shapeGradient: l.shapeGradient,
      skewX: l.skewX,
      skewY: l.skewY,
      italicAngle: l.italicAngle,
      slotMetrics: l.slotMetrics,
      slotPreview: l.slotPreview,
      slotShowIcon: l.slotShowIcon,
      slotIcons: l.slotIcons,
      timeFormat: l.timeFormat,
      timeGrouped: l.timeGrouped,
      dateFormat: l.dateFormat,
      showWeekday: l.showWeekday,
    })),
  });

  const base64 = String(res.base64 ?? '');
  if (!base64) throw new Error('引擎没有返回字节');
  const bytes = decodeBase64(base64);
  const magic = assertWatchfaceBin(bytes, String(res.magic ?? '') || undefined);
  onProgress?.(1, '完成');
  return {
    bytes,
    sha256: sha256Hex(bytes),
    warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
    format: 'bin',
    model,
    magic,
    archiveBytes: Number(res.archiveBytes) || 0,
  };
}

export type PackageCompileResult = Omit<CompileResult, 'warnings'> & {
  warnings: string[];
  skipped: string[];
};

/**
 * 服务器设计包（ZIP）→ 按连上的手表机型重编 → 真 BIN。
 * 「点安装 → 取对应链接 → 转成 BIN」的主路径。
 */
export type CompileBake = {
  /** 静态层由引擎同一渲染器烘好的 PNG（目标分辨率）。 */
  backgroundPngBase64?: string;
  /** 同一张图的 800 版本（编译链两档都要）。 */
  background800PngBase64?: string;
  /** 源模板 ID（来自工程自己的底包，缺省由引擎决定）。 */
  srcTemplateId?: string;
  /** 工程自带底包（starter.dat），编译时优先用它。 */
  baseZipBase64?: string;
};

export async function compilePackage(
  packageBytes: Uint8Array,
  targetId: string,
  onProgress?: CompileProgress,
  bake?: CompileBake,
  publishMeta?: Record<string, any> | null,
): Promise<PackageCompileResult> {
  if (!packageBytes.length) throw new Error('设计包为空');
  targetId = normalizeTargetId(targetId);
  const model = engineModelFor(targetId);
  if (!WATCH_TARGETS.some(t => t.id === targetId)) throw new Error(`未知机型：${targetId}`);
  onProgress?.(null, '发送设计包到本地引擎');
  const res = await callEngine('compilePackage', {model, zipBase64: encodeBase64(packageBytes), ...(bake || {}), ...(publishMeta ? {publishMeta} : {})}, 120000);
  const base64 = String(res.base64 ?? '');
  if (!base64) throw new Error('引擎没有返回字节');
  const bytes = decodeBase64(base64);
  const magic = assertWatchfaceBin(bytes, String(res.magic ?? '') || undefined);
  onProgress?.(1, '完成');
  return {
    bytes,
    sha256: sha256Hex(bytes),
    warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
    skipped: Array.isArray(res.skipped) ? res.skipped.map(String) : [],
    format: 'bin',
    model,
    magic,
    archiveBytes: Number(res.archiveBytes) || 0,
  };
}

/** 作品封面（PNG/JPEG 字节）→ 烘焙成背景 → 真 BIN。没有设计包时的真实可装路径。 */
export async function compileCover(
  coverBytes: Uint8Array,
  targetId: string,
  name: string,
  onProgress?: CompileProgress,
): Promise<PackageCompileResult> {
  if (!coverBytes.length) throw new Error('封面为空');
  targetId = normalizeTargetId(targetId);
  const model = engineModelFor(targetId);
  if (!WATCH_TARGETS.some(t => t.id === targetId)) throw new Error(`未知机型：${targetId}`);
  onProgress?.(null, '发送封面到本地引擎');
  const res = await callEngine(
    'compileCover',
    {model, name, coverBase64: encodeBase64(coverBytes)},
    90000,
  );
  const base64 = String(res.base64 ?? '');
  if (!base64) throw new Error('引擎没有返回字节');
  const bytes = decodeBase64(base64);
  const magic = assertWatchfaceBin(bytes, String(res.magic ?? '') || undefined);
  onProgress?.(1, '完成');
  return {
    bytes,
    sha256: sha256Hex(bytes),
    warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
    skipped: [],
    format: 'bin',
    model,
    magic,
    archiveBytes: Number(res.archiveBytes) || 0,
  };
}

/** SystemBind 的 17 字节 profile（ble-account.buildBindProfile，在引擎舱里算）。 */export async function bindProfile(deviceName: string): Promise<Uint8Array> {
  const res = await callEngine('bindProfile', {deviceName}, 15000);
  const base64 = String(res.base64 ?? '');
  if (!base64) throw new Error('引擎没有返回认证 profile');
  return decodeBase64(base64);
}

/** FX-2169：官方字模归一化（引擎 canvas）：按整族最大宽度铺平，再缩放到目标高度。 */
export async function normalizeOfficialFont(
  frames: string[],
  height: number,
): Promise<{w: number; h: number; dataUrls: string[]}> {
  const res = await callEngine('normalizeFont', {frames, height}, 45000);
  if (res.ok === false) throw new Error(String(res.message || '字模归一化失败'));
  const dataUrls = Array.isArray(res.dataUrls) ? res.dataUrls.map(String) : [];
  if (!dataUrls.length) throw new Error('字模归一化没有输出');
  return {w: Number(res.w) || 0, h: Number(res.h) || 0, dataUrls};
}

/** FX-2184：用引擎里的网页同源 DesignRender 渲染编辑画布（像素与 Link/网页一致）。 */
export type RenderDesignPayload = {
  design: Record<string, unknown>;
  screen: number;
  /** 亮屏 / 息屏（AOD 用同一套 DesignRender，只换背景与控件矩形）。 */
  mode?: 'bright' | 'aod';
  /** 源机型屏幕边长（字模帧 ↔ 母版 800 的换算基准）。 */
  sourceScreen?: number;
  master?: {width: number; height: number};
  assets?: Record<string, string[]>;
  fonts?: Record<string, {dataUrl: string}>;
  batteryFrames?: Record<string, string[]>;
  officialFonts?: Record<string, {kind: string; images: string[]; w?: number; h?: number; baseWidth?: number}>;
  iconFrames?: Record<string, string | string[]>;
  passthrough?: Array<{assetId: string; x: number; y: number; width: number; height: number; masterScale?: number; configKey?: string}>;
  values?: Record<string, number>;
  at?: string;
};

export async function renderDesignPreview(payload: RenderDesignPayload): Promise<{dataUrl: string; warnings: string[]}> {
  const res = await callEngine('renderDesign', payload, 45000);
  if (res.ok === false) throw new Error(String(res.message || '画布渲染失败'));
  const dataUrl = String(res.dataUrl || '');
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('画布没有生成 PNG');
  return {dataUrl, warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : []};
}

/** FX-2186：CorosLink Studio 模型（`describeCorosWatchfaceTemplate` 同形）。 */
export type LinkStudioDetails = {
  resolutions: Array<{
    directory: string;
    width: number;
    height: number;
    config: Record<string, string>;
    aodConfig: Record<string, string>;
    spriteFolders: Array<{folder: string; kind: string; aod: boolean; files: Array<{path: string; width: number; height: number}>}>;
    icons: Array<{path: string; width: number; height: number}>;
  }>;
};

export type LinkRenderPayload = {
  details: LinkStudioDetails;
  assets: Record<string, string>;
  screen: number;
  mode?: 'bright' | 'aod';
  at?: string;
  model?: string;
};

/** FX-2186：直接跑 Link 的 Studio 渲染器（像素与 Link 打开同一个包一致）。 */
export async function renderLinkStudio(payload: LinkRenderPayload): Promise<{dataUrl: string}> {
  const res = await callEngine('linkRender', payload, 60000);
  if (res.ok === false) throw new Error(String(res.message || '表盘预览渲染失败'));
  const dataUrl = String(res.dataUrl || '');
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('表盘预览渲染没有生成 PNG');
  return {dataUrl};
}

/** 把网页字体库的 WOFF2 注册进引擎舱（文字层烘焙时用它画字）。 */
export async function registerFont(
  family: string,
  weight: number,
  bytes: Uint8Array,
): Promise<void> {
  if (!family.trim()) throw new Error('字体名为空');
  if (!bytes.length) throw new Error('字体字节为空');
  await callEngine(
    'registerFont',
    {family: family.trim(), weight: weight || 400, base64: encodeBase64(bytes)},
    60000,
  );
}

/** 解析设计包（manifest.json + design.json）。 */
export async function parseDesignPackage(
  bytes: Uint8Array,
): Promise<{manifest: Record<string, unknown>; design: Record<string, unknown>}> {
  const res = await callEngine('parsePackage', {zipBase64: encodeBase64(bytes)}, 30000);
  return {
    manifest: (res.manifest as Record<string, unknown>) ?? {},
    design: (res.design as Record<string, unknown>) ?? {},
  };
}

/** 把网页设计包的 design.json 转成 App 编辑器模型（只做能映射的组件）。 */
export function editorDesignFromPackage(
  manifest: Record<string, unknown>,
  design: Record<string, unknown>,
  targetId: string,
  entries?: {name?: string; path?: string; dataUrl?: string; data?: Uint8Array; width?: number; height?: number}[],
): EditorDesign {
  const components = Array.isArray(design.components) ? (design.components as Record<string, unknown>[]) : [];
  /* FX-2237u：简单编辑器导入官方包时，尽量把官方字模和背景图带过去。
     源包 entries 是 `<sourceDir>/<officialFont.sourceDir>/00.png`。
     以前只转 components ⇒ 简易模式里官方字体全变默认、背景也丢。 */
  const sourceDir = String((design.importMeta as Record<string, any> | undefined)?.sourceDir || '').replace(/\/+$/, '');
  const normPath = (value: unknown) => String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const allEntries = Array.isArray(entries) ? entries : [];
  const fontFramesFor = (dirValue: unknown) => {
    const rel = normPath(dirValue).replace(/\/+$/, '');
    if (!rel) return [];
    const png = (entry: {name?: string; path?: string}) => {
      const path = normPath(entry.name || entry.path);
      return /\.png$/i.test(path) ? path : '';
    };
    const pick = (prefix: string) => allEntries.filter(entry => {
      const path = png(entry);
      return Boolean(path) && path.startsWith(prefix);
    });
    /* 源包目录（importMeta.sourceDir）优先；缺了它时退回「路径里含 <官方字模目录>/」，
       老草稿 / 其它导入入口也能找到帧。 */
    const primary = sourceDir ? pick(`${sourceDir}/${rel}/`) : [];
    const matched = primary.length
      ? primary
      : allEntries.filter(entry => {
          const path = png(entry);
          return Boolean(path) && path.includes(`/${rel}/`);
        });
    return matched
      .sort((a, b) => normPath(a.name || a.path).localeCompare(normPath(b.name || b.path), undefined, {numeric: true}))
      .map(entry => ({
        dataUrl: String(entry.dataUrl || `data:image/png;base64,${encodeBase64(entry.data || new Uint8Array())}`),
        w: Number(entry.width) || 0,
        h: Number(entry.height) || 0,
      }));
  };
  /* FX-2237am：控件槽的**源包图标**（`control_<metric>_icon`）。
     官方 Link 的表上是「一枚原图 + 读数」，图标尺寸就是帧图本身。
     简易编辑器以前只能用一个通用字形（还比原图小），于是看起来「两个图标 / 少图标 / 特别小」——
     这里按 metric 把原图（dataUrl）+ 原尺寸 / 原位置一起带过去，画布直接贴原图。 */
  const pngSizeCache = new Map<string, {w: number; h: number}>();
  const entryDataUrl = (entry: {dataUrl?: string; data?: Uint8Array}) =>
    String(entry.dataUrl || `data:image/png;base64,${encodeBase64(entry.data || new Uint8Array())}`);
  const findAssetEntry = (assetId: unknown) => {
    const rel = normPath(assetId);
    if (!rel) return null;
    let best: (typeof allEntries)[number] | null = null;
    let bestLen = Infinity;
    for (const entry of allEntries) {
      const path = normPath(entry.name || entry.path);
      if (!path) continue;
      if (path === rel || path.endsWith(`/${rel}`) || path.includes(`/${rel}`)) {
        if (path.length < bestLen) {
          best = entry;
          bestLen = path.length;
        }
      }
    }
    return best;
  };
  const assetSize = (entry: {width?: number; height?: number; dataUrl?: string} | null) => {
    if (!entry) return {w: 0, h: 0};
    let size = {w: Number(entry.width) || 0, h: Number(entry.height) || 0};
    if (size.w && size.h) return size;
    const key = String(entry.dataUrl || '');
    if (key && pngSizeCache.has(key)) return pngSizeCache.get(key)!;
    /* entries 一般带 width/height；没有就按 dataUrl 里 PNG 头（IHDR）读一次。 */
    const m = key.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (m) {
      try {
        const head = decodeBase64(m[1]).slice(0, 24);
        const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
        if (head.length >= 24) size = {w: view.getUint32(16), h: view.getUint32(20)};
      } catch {
        /* 读不到就当没有尺寸，退回字号 */
      }
    }
    if (key) pngSizeCache.set(key, size);
    return size;
  };
  /**
   * FX-2237bp（站长：「导入官方模板到简易编辑器会错位，整个表盘跟实际尺寸不符合」）：
   *
   * 设计包的坐标母版**不一定**是 800：官方生成器给的是源机型分辨率（390 / 466 / …），
   * 我们的导入器（ImportCorosPackage）会把它换算到 800，但服务端/其它来源不一定做过这一步。
   * 以前这里**写死 800**：遇到 466 母版的包，所有坐标与字号都乘了 466/800 ⇒ 整张表盘缩成 0.58 倍、
   * 还整体往左上偏。
   *
   * 现在按「几何落在画布里」的越界程度给候选母版打分，自动选最合理的那个（800 优先）。
   */
  const sourceScreen = Number((design.importMeta as Record<string, any> | undefined)?.sourceConfig?.screen) || 0;
  const candidateMasters = Array.from(new Set([800, sourceScreen, 466, 390].filter(v => Number.isFinite(v) && v >= 200)));
  const geometryPenalty = (candidate: number): number => {
    const k = 1 / candidate;
    let penalty = 0;
    let used = 0;
    for (const c of components) {
      const b = (c.box as Record<string, unknown>) ?? {};
      const w = Number(b.w ?? 0);
      const h = Number(b.h ?? 0);
      const x = (Number(b.x ?? 0) + w / 2) * k;
      const y = (Number(b.y ?? 0) + h / 2) * k;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      used += 1;
      /* 中心越界 / 宽度超过整块表盘，都算「母版选错了」。 */
      if (x < -0.03 || x > 1.03) penalty += Math.min(1, Math.abs(x - 0.5));
      if (y < -0.03 || y > 1.03) penalty += Math.min(1, Math.abs(y - 0.5));
      if (w * k > 1.03) penalty += Math.min(1, w * k - 1);
    }
    return used ? penalty / Math.sqrt(used) : Number.POSITIVE_INFINITY;
  };
  let master = 800;
  let bestPenalty = geometryPenalty(800);
  for (const candidate of candidateMasters) {
    if (candidate === 800) continue;
    const penalty = geometryPenalty(candidate);
    /* 只有明显更好（< 0.75×）才换，避免 800 母版被噪声挤掉。 */
    if (penalty + 0.0001 < bestPenalty * 0.75) {
      bestPenalty = penalty;
      master = candidate;
    }
  }
  const geomScale = 466 / master;
  const background = (design.background as Record<string, unknown>) ?? {};
  const bgColor = typeof background.color === 'string' ? background.color : '#FBF8F2';
  const layers: Layer[] = [];
  /* FX-2237bv（站长：「analog 指针在简易编辑器里没建模」）：
     指针这类我们还没建模的组件**原样带着走**（`rawComponents`），
     引擎渲染与发布都还能画出来，只是暂时不能在简易编辑器里拖/改。 */
  const rawComponents: Record<string, any>[] = [];
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    const type = String(c.type ?? '');
    const box = (c.box as Record<string, unknown>) ?? {};
    const style = (c.style as Record<string, unknown>) ?? {};
    const binding = (c.binding as Record<string, unknown>) ?? {};
    const officialStyle = style.officialFont && typeof style.officialFont === 'object'
      ? style.officialFont as Record<string, any>
      : null;
    const officialFrames = officialStyle?.sourceDir ? fontFramesFor(officialStyle.sourceDir) : [];
    let kind: Layer['kind'] | null = null;
    /* FX-2237am：状态层（蓝牙 / 勿扰 / HRV / 久坐）与状态图标帧 —— 源包里是 PNG 帧，
       简易编辑器以前整类丢掉（`if (!kind) continue`），所以「HRV / 久坐图标不见了」。
       这里把它们当图片层带进来：状态图标用 on 帧，久坐 / HRV 用 stateFrameFills 的第一帧。 */
    const stateFrames = binding.frames && typeof binding.frames === 'object'
      ? binding.frames as Record<string, {assetId?: string} | undefined>
      : null;
    const stateFrame = stateFrames?.on || stateFrames?.off || null;
    const stateIconEntry = stateFrame?.assetId ? findAssetEntry(stateFrame.assetId) : null;
    const statusFill = (() => {
      const metric = String(binding.metric || '');
      if (!metric.startsWith('status_')) return null;
      const fills = (design.stateFrameFills as Record<string, unknown> | undefined)?.[metric.replace(/^status_/, '')];
      return Array.isArray(fills) && fills.length ? String(fills[0] || '') : '';
    })();
    if (type === 'time') {
      const part = String(binding.part ?? 'hourMinute');
      kind = part === 'hours' ? 'hours' : part === 'minutes' ? 'minutes' : 'time';
    } else if (type === 'date') kind = binding.part === 'weekday' ? 'weekday' : 'date';
    else if (type === 'number') {
      /* 状态类（久坐 / 睡眠 HRV）是**图形**，不是数字：有原图就按图片层带进来。 */
      const metric = String(binding.metric || '');
      kind = metric === 'complication'
        ? 'slot'
        : metric.startsWith('status_')
          ? (statusFill ? 'image' : null)
          : metric === 'calories' ? 'calories' : 'steps';
    }
    else if (type === 'stateIcon') kind = stateIconEntry ? 'image' : null;
    else if (type === 'heartRate') kind = 'heart';
    else if (type === 'battery') kind = 'battery';
    else if (type === 'progress') kind = 'progress';
    else if (type === 'text') kind = 'text';
    else if (type === 'shape') kind = 'shape';
    else if (type === 'image') kind = 'image';
    if (!kind) {
      /* 指针（analog）这类暂未建模的组件：原样保留，别在简易编辑器里凭空消失。 */
      if (type === 'analog') rawComponents.push(JSON.parse(JSON.stringify(c)));
      continue;
    }
    const w = Number(box.w ?? 200) / master;
    const h = Number(box.h ?? 80) / master;
    const x = (Number(box.x ?? 0) + Number(box.w ?? 200) / 2) / master;
    const y = (Number(box.y ?? 0) + Number(box.h ?? 80) / 2) / master;
    layers.push({
      id: `imp-${i}`,
      kind,
      name: String(c.name ?? kind),
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      scale: 1,
      rotation: Number(c.rotation ?? 0),
      opacity: Number(c.opacity ?? 1),
      visible: c.visible !== false,
      fontSize: Number(style.fontSize ?? 32) * geomScale,
      color: String(style.color ?? '#1A1A1A'),
      align: (style.align === 'left' || style.align === 'right' ? style.align : 'center') as Layer['align'],
      strokeWidth: (Number(style.strokeWidth ?? 0) || 0) * geomScale,
      strokeColor: typeof style.strokeColor === 'string' ? style.strokeColor : undefined,
      fontWeight: Number(style.fontWeight ?? 0) || undefined,
      letterSpacing: (Number(style.letterSpacing ?? 0) || 0) * geomScale || undefined,
      shadowBlur: (Number(style.shadowBlur ?? 0) || 0) * geomScale || undefined,
      shadowColor: typeof style.shadowColor === 'string' ? style.shadowColor : undefined,
      shadowAlpha: Number(style.shadowAlpha ?? 0) || undefined,
      glow: (Number(style.glow ?? 0) || 0) * geomScale || undefined,
      glowColor: typeof style.glowColor === 'string' ? style.glowColor : undefined,
      glowAlpha: Number(style.glowAlpha ?? 0) || undefined,
      iconColor: typeof style.iconColor === 'string' ? style.iconColor : undefined,
      iconScale: Number(style.iconScale ?? 1) || 1,
      iconOffsetX: (Number(style.iconOffsetX ?? 0) || 0) * geomScale,
      iconOffsetY: (Number(style.iconOffsetY ?? 0) || 0) * geomScale,
      italicAngle: Number(style.italicAngle ?? 0) || 0,
      skewX: Number(style.skewX ?? 0) || 0,
      skewY: Number(style.skewY ?? 0) || 0,
      fontSource: (style.fontSource === 'official' || style.fontSource === 'upload' || style.fontSource === 'template'
        ? style.fontSource
        : 'open') as Layer['fontSource'],
      ...(officialStyle && officialFrames.length
        ? {
            officialFont: {
              id: String(officialStyle.id || `zipfont-${i}`),
              kind: String(officialStyle.kind || 'digits'),
              name: String(officialStyle.name || officialStyle.id || '官方字模'),
              w: officialFrames[0]?.w || 0,
              h: officialFrames[0]?.h || 0,
              frames: officialFrames,
            },
          }
        : null),
      text: typeof binding.content === 'string' ? binding.content : undefined,
      w,
      h,
      showSeconds: binding.showSeconds === true ? true : undefined,
      timeFormat: binding.timeFormat === '12' ? '12' : '24',
      dateFormat: typeof binding.dateFormat === 'string' ? binding.dateFormat : undefined,
      showWeekday: binding.showWeekday === true ? true : undefined,
      ...(kind === 'slot'
        ? (() => {
            /* 图标按 metric 合并：显式选择（binding.controlIcons）> 样式里的源包图标（style.controlIcons）
               > 无（画布用一个通用字形兜底）。源包图标把原图 / 原尺寸 / 原位置一起带上。 */
            const explicit = binding.controlIcons && typeof binding.controlIcons === 'object'
              ? binding.controlIcons as Record<string, Record<string, any>>
              : {};
            const styleIcons = style.controlIcons && typeof style.controlIcons === 'object'
              ? style.controlIcons as Record<string, Record<string, any>>
              : {};
            const slotIcons: Record<string, {icon?: string; color?: string; image?: string; size?: number; x?: number; y?: number}> = {};
            const metrics = new Set([...Object.keys(styleIcons), ...Object.keys(explicit)]);
            for (const metric of metrics) {
              const merged = {...(styleIcons[metric] || {}), ...(explicit[metric] || {})};
              const assetId = String(merged.iconAssetId || '').trim();
              const entry = assetId ? findAssetEntry(assetId) : null;
              const image = entry ? entryDataUrl(entry) : '';
              const at = merged.iconAt && typeof merged.iconAt === 'object' ? merged.iconAt : null;
              const frame = assetSize(entry);
              const atSize = Number(at?.size) > 0 ? Number(at.size) * geomScale : Math.max(frame.w, frame.h) * geomScale;
              slotIcons[metric] = {
                ...(typeof merged.icon === 'string' && merged.icon ? {icon: merged.icon} : null),
                ...(typeof merged.color === 'string' && merged.color ? {color: merged.color} : null),
                ...(image ? {image} : null),
                ...(atSize > 0 ? {size: Math.max(6, Math.round(atSize))} : null),
                ...(at && Number.isFinite(Number(at.x)) && Number.isFinite(Number(at.y))
                  ? {x: Number(at.x) * geomScale, y: Number(at.y) * geomScale}
                  : null),
              };
            }
            return {
              slotMetrics: Array.isArray(binding.controlMetrics) ? binding.controlMetrics.map(String) : ['steps', 'heartRate', 'calories'],
              slotPreview: String(binding.controlPreview || 'steps'),
              slotShowIcon: binding.showIcon !== false,
              slotIcons,
              /* 原样发布时把源包逐项的 rect / icon 一起写回（与 Link 的 control_* 键一一对应）；
                 用户挪过盒子就丢弃，改按新盒子算。 */
              ...(Array.isArray(binding.controlSlots) && binding.controlSlots.length
                ? {
                    slotSource: {
                      slots: JSON.parse(JSON.stringify(binding.controlSlots)),
                      showIcon: binding.showIcon !== false,
                      box: {x: Number(box.x) || 0, y: Number(box.y) || 0, w: Number(box.w) || 0, h: Number(box.h) || 0},
                    },
                  }
                : null),
            };
          })()
        : null),
      ...(kind === 'image'
        ? {
            imageId: String(binding.imageId ?? `imp-img-${i}`),
            ...(stateIconEntry ? {imageData: entryDataUrl(stateIconEntry)} : statusFill ? {imageData: statusFill} : null),
            imageLayer: binding.layer === 'foreground' ? 'foreground' : 'background',
          }
        : null),
      ...(style.gradient && typeof style.gradient === 'object' ? {textGradient: style.gradient as Layer['textGradient']} : null),
      ...(style.iconGradient && typeof style.iconGradient === 'object' ? {iconGradient: style.iconGradient as Layer['iconGradient']} : null),
      ...(binding.gradient && typeof binding.gradient === 'object' ? {shapeGradient: binding.gradient as Layer['shapeGradient']} : null),
    });
  }
  return {
    id: `draft-${Date.now()}`,
    name: String(manifest.name ?? design.name ?? '导入的表盘'),
    targetId,
    palette: [bgColor, bgColor],
    layers: layers.length ? layers : [],
    ...(typeof background.dataUri === 'string' && /^(data:|file:)/.test(background.dataUri)
      ? {backgroundImage: background.dataUri}
      : null),
    aod: {mode: 'follow', backgroundColor: '#000000', layers: []},
    ...(rawComponents.length ? {rawComponents} : null),
    updatedAt: new Date().toISOString(),
  };
}

export function designIdForListing(design: Design, targetId: string): EditorDesign {
  const target = WATCH_TARGETS.find(t => t.id === targetId) ?? WATCH_TARGETS[0];
  const now = new Date().toISOString();
  return {
    id: `draft-${design.id}-${Date.now()}`,
    name: `${design.name} 副本`,
    targetId,
    palette: design.palette ?? ['#F7F2E9', '#EFE8DA'],
    layers: [
      {
        id: 'time-1',
        kind: 'time',
        name: '时间',
        x: 0.5,
        y: 0.44,
        scale: 1,
        rotation: 0,
        opacity: 1,
        visible: true,
        fontSize: 72,
        color: '#1A1A1A',
        align: 'center',
        strokeWidth: 0,
        text: 'HH:mm',
      },
      {
        id: 'date-1',
        kind: 'date',
        name: '日期',
        x: 0.5,
        y: 0.6,
        scale: 1,
        rotation: 0,
        opacity: 1,
        visible: true,
        fontSize: 18,
        color: '#6E675C',
        align: 'center',
        strokeWidth: 0,
        text: 'MM月DD日',
      },
    ],
    aod: {mode: 'follow', backgroundColor: '#000000', layers: []},
    updatedAt: now,
    sourceDesignId: design.id,
  };
}

export const TARGET_COUNT = WATCH_TARGETS.length;
