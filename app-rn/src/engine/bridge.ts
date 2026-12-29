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
import {bakedDigitTrackingPx} from '../../../src/watchfaces/editor/GlyphEngine.mjs';
import {sha256Hex} from './sha256';
import {decodeBase64, encodeBase64} from '../data/local/base64';
import {callEngine, getEngineEpoch, isEngineReady} from './host/client';
import {componentOfLayer} from '../editor-core/designFromEditor.mjs';
import {hashText, resourceDigestOf} from '../editor-core/CanvasFramePlan.mjs';
import {applyNestedOfficialFontSizesToPreview, officialFontFrameHeight} from '../editor-core/officialFontSizing.mjs';
import {SOURCE_EDIT_MODEL_VERSION, makeSourceRef, uiSourceId} from '../editor-core/SourceEditModel.mjs';
import {WATCH_TARGETS} from '../domain/fixtures';
import {normalizeTargetId} from './targetId';
import {
  resolveResourceEntry,
  entryDataUrl as resourceEntryDataUrl,
  imageSizeOfEntry,
  mimeOfEntry,
} from '../../../src/watchfaces/editor/ResourceResolver.mjs';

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
  const visible = design.layers.filter(l => l.visible);
  /**
   * 2026-12-16（站长）：「哪怕用户没有添加时间，它仍然可以安装表盘」——
   * **不再要求必须有一份时间**（官方模板/表盘导入的元素形态各异，用户自己做的纯日期/数据表盘也应能装）。
   * 只保留「重复/互相冲突的时间层」这类真正会让表盘出错的检查。
   */
  const wholeTime = visible.filter(l => l.kind === 'time');
  const hours = visible.filter(l => l.kind === 'hours');
  const minutes = visible.filter(l => l.kind === 'minutes');
  if (wholeTime.length > 1) errors.push('时间只能有一份，删掉多余的那一个');
  if (wholeTime.length && (hours.length || minutes.length)) {
    errors.push('整段时间和「时 / 分」只能留一种：删掉其中一套');
  }
  if (hours.length > 1 || minutes.length > 1) errors.push('时 / 分各只能有一块，删掉多余的');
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
      showAmPmIcon: l.showAmPmIcon,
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
  /** FX-2707：includeArchive 时引擎同时产出的 COROS 表盘 ZIP（高驰能读懂、能编译的成品包）。 */
  archiveZip?: Uint8Array;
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
  /** 息屏烘焙背景（目标 / 800）。 */
  aodBackgroundPngBase64?: string;
  aodBackground800PngBase64?: string;
  /** 发布预览图（与网页发布口 coverPng 同一个入口；服务端按它生成封面/缩略图）。 */
  coverPngBase64?: string;
  /** 源模板 ID（来自工程自己的底包，缺省由引擎决定）。 */
  srcTemplateId?: string;
  /** 工程自带底包（starter.dat），编译时优先用它。 */
  baseZipBase64?: string;
  /** 字模原生分辨率（字模帧是按哪一档屏栅格化的）。 */
  fontsNativeScreen?: number;
  /** 字模扩边表（fonts[].pad）。 */
  fontPad?: Record<string, number>;
  /** 未建模键引用的额外 PNG 名。 */
  extraFileNames?: string[];
  sourceFileNames?: string[];
  configAssetsNative?: Record<string, unknown>;
  verbatimConfig?: boolean;
  /** FX-2707：让引擎把编译生成的 COROS 表盘 ZIP 一并回传（反馈包用）。 */
  includeArchive?: boolean;
  /**
   * 在引擎 WebView（有 canvas/document）里生成随包位图字库。
   * RN JS 线程没有 document，不能调 renderDesignFontAssets。
   */
  fontPlan?: {
    screen: number;
    fallbackToCustom?: boolean;
    officialFonts: Record<string, {kind: string; dataUrls: string[]; w?: number; h?: number}>;
    /** FX-2675：自定义电量 12 帧（组件 id → 已按目标屏归一化的 PNG dataURL）。 */
    batteryFrames?: Record<string, string[]>;
  };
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
    ...(bake?.includeArchive && res.archiveBase64
      ? { archiveZip: decodeBase64(String(res.archiveBase64)) }
      : null),
  };
}

/**
 * R4（INK-031247）：市场安装唯一入口 —— COROS 成品归档 ZIP → BIN。
 * 目标目录已在归档里时直接走同源 prepareWatchfaceArchive + compileWatchface；
 * 缺目标目录时由引擎走 C-LINK 归档转换（convertWatchfaceArchive），不解析设计源包、不生成字模。
 */
export async function compileWatchfaceArchive(
  archiveBytes: Uint8Array,
  targetId: string,
  onProgress?: CompileProgress,
  options?: {preferSourceScreen?: number},
): Promise<PackageCompileResult & {converted: boolean}> {
  if (!archiveBytes.length) throw new Error('成品归档为空');
  targetId = normalizeTargetId(targetId);
  const model = engineModelFor(targetId);
  if (!WATCH_TARGETS.some(t => t.id === targetId)) throw new Error(`未知机型：${targetId}`);
  onProgress?.(null, '发送成品归档到本地引擎');
  const preferSourceScreen = Math.max(0, Math.floor(Number(options?.preferSourceScreen) || 0));
  const res = await callEngine('compileWatchfaceArchive', {
    targetId: model,
    model,
    archiveBase64: encodeBase64(archiveBytes),
    ...(preferSourceScreen > 0 ? {preferSourceScreen} : {}),
  }, 120000);
  if (res.ok === false) throw new Error(String(res.message || '成品归档编译失败'));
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
    archiveBytes: Number(res.archiveBytes) || archiveBytes.length,
    converted: res.converted === true,
  };
}

export type ImportedWatchfaceArchive = {
  design: Record<string, any>;
  background: {dataUrl?: string} | null;
  aodBackground: {dataUrl?: string} | null;
  fonts: any[];
  sourceFiles: any[];
  meta: Record<string, any>;
  assets: Record<string, any>;
  warnings: string[];
};

/** R4（INK-031247）：市场改编入口 —— 成品归档 ZIP 按官方归档导入逻辑恢复可编辑设计稿。 */
export async function importWatchfaceArchive(
  archiveBytes: Uint8Array,
  name: string,
): Promise<ImportedWatchfaceArchive> {
  if (!archiveBytes.length) throw new Error('成品归档为空');
  const res = await callEngine('importWatchfaceArchive', {
    archiveBase64: encodeBase64(archiveBytes),
    watchfaceName: name || '',
  }, 120000);
  if (res.ok === false) throw new Error(String(res.message || '归档解析失败'));
  if (!res.design || typeof res.design !== 'object') throw new Error('归档里没有可恢复的设计数据');
  return {
    design: res.design as Record<string, any>,
    background: (res.background as {dataUrl?: string} | null) ?? null,
    aodBackground: (res.aodBackground as {dataUrl?: string} | null) ?? null,
    fonts: Array.isArray(res.fonts) ? res.fonts : [],
    sourceFiles: Array.isArray(res.sourceFiles) ? res.sourceFiles : [],
    meta: (res.meta && typeof res.meta === 'object') ? res.meta as Record<string, any> : {},
    assets: (res.assets && typeof res.assets === 'object') ? res.assets as Record<string, any> : {},
    warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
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
  options?: {
    recolor?: string;
    maskKey?: boolean;
    effects?: Record<string, unknown>;
    effectScale?: number;
    /** 2026-12-15：旧服务端把黑色已上色字模也标 mask=true 时，引擎先看源帧亮度，
        暗色字模保留原色不再被 `recolor` 洗白。 */
    autoMask?: boolean;
    /** FX-2819：数字类正字距（目标屏 px）烘进每帧格子宽度（0/不传=旧行为逐字节不变）。 */
    trackingPx?: number;
  },
): Promise<{w: number; h: number; dataUrls: string[]}> {
  const res = await callEngine(
    'normalizeFont',
    {
      frames,
      height,
      ...(options?.recolor ? {recolor: options.recolor} : null),
      ...(options?.maskKey ? {maskKey: true} : null),
      ...(options?.autoMask ? {autoMask: true} : null),
      ...(Number(options?.trackingPx) > 0 ? {trackingPx: Math.max(0, Math.round(Number(options?.trackingPx)))} : null),
      ...(options?.effects ? {effects: options.effects, effectScale: options.effectScale} : null),
    },
    45000,
  );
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
  /** FX-2784：设备真实分辨率（预览画布可放大，固件取整按目标屏 px）。 */
  targetScreen?: number;
  /** FX-2784：编译同源的目标屏 ParityScene 盒（组件 id → {x,y,w,h}，设备整数 px）。 */
  deviceBoxes?: Record<string, {x: number; y: number; w: number; h: number}>;
  master?: {width: number; height: number};
  assets?: Record<string, string[]>;
  fonts?: Record<string, {dataUrl: string}>;
  batteryFrames?: Record<string, string[]>;
  officialFonts?: Record<string, {
    kind: string;
    images: string[];
    w?: number;
    h?: number;
    baseWidth?: number;
    /** FX-2726：已按目标屏像素归一好的归档帧（与编译端 buildFontPlan 同源）。 */
    normalized?: boolean;
    /** 源包嵌套字模的 800 母版字号。 */
    fontSize?: number;
  }>;
  iconFrames?: Record<string, string | string[]>;
  passthrough?: Array<{assetId: string; x: number; y: number; width: number; height: number; masterScale?: number; configKey?: string}>;
  values?: Record<string, number>;
  at?: string;
  /** FX-2322：预览/烘焙一律按圆形 canvas arc 裁切（超出画布的部分裁掉）。 */
  roundMode?: 'arc';
  /** FX-2751：透明切片渲染后统计实际非透明像素，防止空切片被当成有效贴图显示。 */
  collectAlpha?: boolean;
  /** 2026-12-15（对账）：发布烘焙模式（与网页 bakeStaticForPublish 同链：追加图标/单位 + 圆形路径裁切）。 */
  bakeMode?: boolean;
  bakeOverlay?: {
    drawIcons?: boolean;
    drawExtras?: boolean;
    design?: Record<string, unknown>;
    templateFonts?: Record<string, unknown> | null;
  };
};

const PREVIEW_FONT_CACHE = new Map<string, Record<string, any>>();
/* FX-2818：拖动三件套（底图/切片/上层）会并行调 renderDesignPreview；以前同一份未命中字模
   会被每个调用各归一化一遍（引擎队列里重复跑 N 次 normalizeFont）。同一 cacheKey 只跑一次。 */
const PREVIEW_FONT_INFLIGHT = new Map<string, Promise<Record<string, any>>>();
/* FX-2818：单套字模的独立归一化缓存。以前整份 styles 任意字段变化都会 miss 整张计划缓存，
   然后把设计里所有官方字模（几百帧）全部重新 normalizeFont 一遍。现在即使整图缓存 miss，
   没变的每一套字模都直接复用上次的归一化帧（字符串共享，不额外占图片内存）。 */
const SINGLE_FONT_NORMALIZED_CACHE = new Map<string, Record<string, any>>();
const PREVIEW_FONT_CACHE_MAX = 8;
const PREVIEW_FONT_CACHE_MAX_BYTES = 48 * 1024 * 1024;
let previewFontCacheBytes = 0;
/* FX-2762：同一引擎 WebView 文档内已经注册成功的字体按内容摘要去重，避免每次选字体/重复打开
   都把整份字体字节再 base64 一遍并跨桥传输；引擎重载后 epoch 变化会自动重新注册。 */
const REGISTERED_FONT_KEYS = new Set<string>();
const REGISTERED_FONT_LIMIT = 64;

/* FX-2818（编辑器卡顿根治）：以前 previewFontPlanKey 每次渲染都用纯 JS SHA-256 重新哈希
   每一帧字模 dataURL（官方模板几百帧 = 每次几 MB~几十 MB 的哈希，改一个样式还要跑好几遍），
   是改字体/改样式十几秒才反应的元凶之一。这里改为「同一 dataURL 只算一次 64 位双 FNV 摘要」，
   缓存命中后 O(1)；摘要对内容确定（清缓存也不变），图片不同仍会得到不同键。 */
const PREVIEW_MEDIA_SIG_CACHE = new Map<string, string>();
function previewMediaSig(text: string): string {
  const value = String(text ?? '');
  const hit = PREVIEW_MEDIA_SIG_CACHE.get(value);
  if (hit !== undefined) return hit;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
  }
  const out = `${value.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  if (PREVIEW_MEDIA_SIG_CACHE.size > 4096) PREVIEW_MEDIA_SIG_CACHE.clear();
  PREVIEW_MEDIA_SIG_CACHE.set(value, out);
  return out;
}

function previewFontCacheCost(value: Record<string, any>): number {
  let bytes = 0;
  for (const entry of Object.values(value || {})) {
    const images = Array.isArray((entry as any)?.images) ? (entry as any).images : [];
    for (const url of images) bytes += Math.ceil(String(url || '').length * 0.75);
  }
  return bytes + 512;
}

function previewFontCacheTouch(key: string, value: Record<string, any>): void {
  if (PREVIEW_FONT_CACHE.has(key)) {
    const old = PREVIEW_FONT_CACHE.get(key) as Record<string, any>;
    previewFontCacheBytes = Math.max(0, previewFontCacheBytes - previewFontCacheCost(old));
    PREVIEW_FONT_CACHE.delete(key);
  }
  PREVIEW_FONT_CACHE.set(key, value);
  previewFontCacheBytes += previewFontCacheCost(value);
  while (PREVIEW_FONT_CACHE.size > 1 && (PREVIEW_FONT_CACHE.size > PREVIEW_FONT_CACHE_MAX || previewFontCacheBytes > PREVIEW_FONT_CACHE_MAX_BYTES)) {
    const first = PREVIEW_FONT_CACHE.keys().next();
    if (first.done) break;
    const evicted = PREVIEW_FONT_CACHE.get(first.value);
    PREVIEW_FONT_CACHE.delete(first.value);
    previewFontCacheBytes = Math.max(0, previewFontCacheBytes - previewFontCacheCost(evicted || {}));
  }
}

/** 测试/排查用：当前预览字模缓存与注册去重状态。 */
export function __previewFontCacheStatsForTests() {
  return {
    entries: PREVIEW_FONT_CACHE.size,
    bytes: previewFontCacheBytes,
    registered: REGISTERED_FONT_KEYS.size,
    epoch: getEngineEpoch(),
  };
}
export function __resetPreviewFontCachesForTests() {
  for (const key of Array.from(PREVIEW_FONT_CACHE.keys())) PREVIEW_FONT_CACHE.delete(key);
  previewFontCacheBytes = 0;
  REGISTERED_FONT_KEYS.clear();
  PREVIEW_FONT_INFLIGHT.clear();
  SINGLE_FONT_NORMALIZED_CACHE.clear();
}

function previewFontMeta(value: any) {
  const src = value && typeof value === 'object' ? value : {};
  return {
    id: src.id,
    kind: src.kind,
    source: src.source,
    sourceDir: src.sourceDir,
    recolor: src.recolor,
    mask: src.mask,
    fontSize: src.fontSize,
  };
}

function previewFontPlanKey(
  payload: RenderDesignPayload,
  fonts: Record<string, any>,
  screen: number,
  sourceScreen: number,
): string {
  const design = (payload.design || {}) as Record<string, any>;
  const comps = [
    ...(Array.isArray(design?.modeOverrides?.aod?.components) ? design.modeOverrides.aod.components : []),
    ...(Array.isArray(design?.components) ? design.components : []),
  ];
  /* FX-2818：只把「确实有官方字模引用」的组件样式放进缓存键。以前把设计里所有组件的样式
     全塞进来，改一个图标的颜色/位置都会让官方字模缓存整张失效，进而把所有字模重新归一化。 */
  const fontCompIds = new Set(Object.keys(fonts).map((key) => String(key).split(':')[0]));
  const styles = comps
    .filter((comp: any) => fontCompIds.has(String(comp?.id || '')))
    .map((comp: any) => {
    const s = comp?.style && typeof comp.style === 'object' ? comp.style : {};
    const slotFonts = s.slotFonts && typeof s.slotFonts === 'object'
      ? {high: previewFontMeta(s.slotFonts.high), low: previewFontMeta(s.slotFonts.low)}
      : null;
    const aodFont = s.aodFont ? previewFontMeta(s.aodFont) : null;
    let langFonts: any = null;
    if (s.langFonts && typeof s.langFonts === 'object') {
      langFonts = {};
      for (const [role, byLang] of Object.entries(s.langFonts)) {
        const table = byLang && typeof byLang === 'object' ? byLang as Record<string, any> : {};
        if (!table.id) {
          langFonts[role] = {};
          for (const [lang, info] of Object.entries(table)) langFonts[role][lang] = previewFontMeta(info);
        } else {
          langFonts[role] = previewFontMeta(table);
        }
      }
    }
    return [
      String(comp?.id || ''),
      s.fontSize, s.color, s.fontWeight, s.letterSpacing, s.fontFamily, s.fontId, s.fontFile, s.fontSource,
      previewFontMeta(s.officialFont), slotFonts, aodFont, langFonts,
      s.strokeWidth, s.strokeColor, s.shadowBlur, s.shadowAlpha, s.shadowColor, s.shadowOffsetX, s.shadowOffsetY,
      s.glow, s.glowAlpha, s.glowColor, s.italicAngle, s.skewX, s.skewY, s.gradient,
    ];
  });
  const fontSig = Object.entries(fonts).map(([key, entry]) => {
    const images = Array.isArray(entry?.images) ? entry.images : [];
    return [
      key,
      String(entry?.kind || ''),
      Number(entry?.fontSize) || 0,
      entry?.normalized === true,
      images.map((url: any) => previewMediaSig(String(url || ''))),
    ];
  });
  /* R3：缓存键必须包含亮/息屏模式、资源版本与全部影响字模像素的样式字段。
     以前漏了 mode/fontWeight/letterSpacing/fontFamily/fontId/resourceVersion：
     切到息屏或改字重/字距后可能命中旧缓存，出现「旧帧盖住新设置」。 */
  let resourceVersion = '';
  try {
    /* FX-2818：resourceDigestOf 的 extra 只按资源字段收集（mode 不在资源字段里，本来就不影响结果），
       以前传 {mode} 会绕过按 design 对象的 WeakMap 缓存、每次渲染重走完整资源树；直接用缓存版。 */
    resourceVersion = `${resourceDigestOf(design)}:${hashText(JSON.stringify(design?.importMeta?.sourceConfig || {}))}`;
  } catch {
    resourceVersion = String(design?.updatedAt || '');
  }
  const mode = String((payload as any).mode || 'bright');
  return JSON.stringify([screen, sourceScreen, mode, resourceVersion, styles, fontSig]);
}

/**
 * FX-2726：预览也直接消费编译端同一份字模尺寸契约（officialFontSizing + normalizeOfficialFont）。
 * 以前预览把原始帧交给引擎页面按 style.fontSize 现场归一，编译端走 buildFontPlan；
 * 两边在嵌套字模（langFonts / slotFonts / aodFont）与描边/阴影/蒙版上会分叉。
 * 这里把 raw officialFonts 先归一成目标屏像素帧（normalized:true, baseWidth=screen），
 * 引擎拿到后按原生格子 1:1 贴图 —— 与旧 studio 看归档 PNG 同一条路径。
 */
async function normalizePreviewOfficialFonts(payload: RenderDesignPayload, allowEngineNormalize = true): Promise<RenderDesignPayload> {
  const raw = payload.officialFonts;
  if (!raw || !Object.keys(raw).length) return payload;
  const pending = Object.keys(raw).some((key) => {
    const entry: any = (raw as any)[key];
    return entry && entry.normalized !== true && Array.isArray(entry.images) && entry.images.length;
  });
  if (!pending) return payload;
  const design = (payload.design || {}) as Record<string, any>;
  const screen = Number(payload.screen) > 0 ? Number(payload.screen) : 800;
  const sourceScreen = Number(design?.importMeta?.sourceConfig?.screen) || Number(payload.sourceScreen) || 800;
  const sized = (applyNestedOfficialFontSizesToPreview(design, raw, sourceScreen) || raw) as Record<string, any>;
  const cacheKey = previewFontPlanKey(payload, sized, screen, sourceScreen);
  const cached = PREVIEW_FONT_CACHE.get(cacheKey);
  if (cached) {
    /* FX-2762：命中刷新 LRU，不再原样返回后很快被清空。 */
    previewFontCacheTouch(cacheKey, cached);
    return {...payload, officialFonts: cached};
  }
  /* 2026-12-26：后台预热不走 normalizeFont（那是主预览/编译优先的前台调用）：
     没命中字模缓存就直接放弃这次后台预热，交给主预览先归一化入缓存，避免抢主预览的引擎。 */
  if (!allowEngineNormalize) {
    const err = new Error('ENGINE_BG_NEEDS_FG') as Error & {code?: string; backgroundAborted?: boolean};
    err.code = 'ENGINE_BG_NEEDS_FG';
    err.backgroundAborted = true;
    throw err;
  }

  let inflight = PREVIEW_FONT_INFLIGHT.get(cacheKey);
  if (!inflight) {
    const run = (async (): Promise<Record<string, any>> => {
  const styles = new Map<string, any>();
  const components = new Map<string, any>();
  const addComps = (list: any, exclusive = false) => {
    if (!Array.isArray(list)) return;
    for (const comp of list) {
      const id = String(comp?.id || '');
      if (!id) continue;
      if (exclusive && styles.has(id)) continue;
      const prev = styles.get(id) || {};
      const mergedStyle = {...prev, ...(comp?.style && typeof comp.style === 'object' ? comp.style : {})};
      styles.set(id, mergedStyle);
      const prevComp = components.get(id);
      components.set(id, {...(prevComp || comp || {}), ...(comp || {}), style: mergedStyle});
    }
  };
  addComps(design?.modeOverrides?.aod?.components, true);
  addComps(design?.components, false);

  const out: Record<string, any> = {};
  let changed = false;
  for (const [fontKey, entry] of Object.entries(sized)) {
    const src = entry && typeof entry === 'object' ? entry as any : null;
    if (!src || !Array.isArray(src.images) || !src.images.length) continue;
    if (src.normalized === true) {
      out[fontKey] = src;
      continue;
    }
    const compId = String(fontKey).split(':')[0];
    const style = styles.get(compId) || {};
    const component = components.get(compId) || {style};
    const official = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont : {};
    const declared = Number(src.fontSize) > 0
      ? Number(src.fontSize)
      : (Number(style.fontSize) > 0 ? Number(style.fontSize) : 40);
    const height = officialFontFrameHeight(declared, screen);
    /* FX-2819：数字类（控件槽/步数/心率/电量/日期数字）正字距烘进字模格子宽度，
       与编译 buildFontPlan 和 DesignFontExport 同一口径；时间换行逐槽坐标不烘。 */
    const trackingPx = bakedDigitTrackingPx(component, String(src.kind || official.kind || 'digits'), height);
    const importedFont = String(official.source || '') === 'zip-import';
    const colorOk = /^#[0-9a-f]{6}$/i.test(String(style.color || ''));
    const wantsRecolor = official.recolor === true || (importedFont && official.mask === true);
    const recolor = colorOk && wantsRecolor ? String(style.color).toLowerCase() : '';
    const k = screen / 800;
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
    const fontCoreSig = JSON.stringify([
      screen, String(fontKey), String(src.kind || ''), Number(src.fontSize) || 0,
      String(official.kind || ''), String(official.source || ''), recolor,
      importedFont && official.mask === true, importedFont && official.mask === true && official.recolor !== true,
      height, k, trackingPx, hasFx ? effectValues : null,
      src.images.map((url: any) => previewMediaSig(String(url || ''))),
    ]);
    const singleHit = SINGLE_FONT_NORMALIZED_CACHE.get(fontCoreSig);
    if (singleHit) {
      out[fontKey] = singleHit;
      changed = true;
      continue;
    }
    try {
      const norm = await normalizeOfficialFont(src.images.map(String), height, {
        ...(recolor ? {recolor} : null),
        ...(importedFont && official.mask === true ? {maskKey: true} : null),
        ...(importedFont && official.mask === true && official.recolor !== true ? {autoMask: true} : null),
        ...(trackingPx > 0 ? {trackingPx} : null),
        ...(hasFx ? {effects: effectValues, effectScale: k} : null),
      });
      if (norm.dataUrls?.length) {
        const normalizedEntry = {
          kind: String(src.kind || official.kind || 'digits'),
          images: norm.dataUrls,
          w: norm.w,
          h: norm.h,
          normalized: true,
          baseWidth: screen,
        };
        out[fontKey] = normalizedEntry;
        changed = true;
        if (SINGLE_FONT_NORMALIZED_CACHE.size >= 96) {
          const oldest = SINGLE_FONT_NORMALIZED_CACHE.keys().next().value;
          if (oldest !== undefined) SINGLE_FONT_NORMALIZED_CACHE.delete(oldest);
        }
        SINGLE_FONT_NORMALIZED_CACHE.set(fontCoreSig, normalizedEntry);
        continue;
      }
    } catch {
      /* 单套字模失败保留原始帧，让引擎页兜底，不让整张预览变空白。 */
    }
    out[fontKey] = src;
  }
  const result = changed ? out : (raw as Record<string, any>);
  if (changed) {
    /* FX-2762：按真实图片字节数有上限淘汰 LRU 最旧项；不再超 8 套就 clear() 全部清空。 */
    previewFontCacheTouch(cacheKey, result);
  }
  return result;
    })();
    inflight = run.finally(() => {
      if (PREVIEW_FONT_INFLIGHT.get(cacheKey) === inflight) PREVIEW_FONT_INFLIGHT.delete(cacheKey);
    });
    PREVIEW_FONT_INFLIGHT.set(cacheKey, inflight);
  }
  const result = await inflight;
  return {...payload, officialFonts: result};
}

export async function renderDesignPreview(payload: RenderDesignPayload, options?: {background?: boolean; backgroundKey?: string}): Promise<{
  dataUrl: string;
  warnings: string[];
  paintRects: Array<{componentId?: string; z?: number; paint?: {x: number; y: number; w: number; h: number} | null; skipped?: string | null}>;
  stats: {painted?: number; requested?: number; skipped?: number; hidden?: number} | null;
  master: {width: number; height: number} | null;
  alphaPixels: number;
  alphaBounds: {x: number; y: number; w: number; h: number} | null;
}> {
  const readyPayload = await normalizePreviewOfficialFonts(payload, options?.background !== true);
  const res = await callEngine('renderDesign', readyPayload, 45000, options);
  if (res.ok === false) throw new Error(String(res.message || '画布渲染失败'));
  const dataUrl = String(res.dataUrl || '');
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('画布没有生成 PNG');
  const rawMaster = res.master as Record<string, unknown> | null | undefined;
  const rawAlphaBounds = res.alphaBounds as Record<string, unknown> | null | undefined;
  return {
    dataUrl,
    warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
    paintRects: Array.isArray(res.paintRects) ? res.paintRects : [],
    stats: res.stats && typeof res.stats === 'object' ? res.stats : null,
    master: (rawMaster && typeof rawMaster.width === 'number' && typeof rawMaster.height === 'number')
      ? {width: rawMaster.width, height: rawMaster.height}
      : null,
    alphaPixels: Number(res.alphaPixels) || 0,
    alphaBounds: (rawAlphaBounds && [rawAlphaBounds.x, rawAlphaBounds.y, rawAlphaBounds.w, rawAlphaBounds.h].every((v: unknown) => Number.isFinite(Number(v))))
      ? {x: Number(rawAlphaBounds.x), y: Number(rawAlphaBounds.y), w: Number(rawAlphaBounds.w), h: Number(rawAlphaBounds.h)}
      : null,
  };
}

/** FX-2704：把设计稿的全部随包位图字库（官方归一帧 + 开源/上传字体现栅格 + 自定义电量帧）
 *  在引擎 WebView 里生成出来，供发布设计包 assets/fonts/<id>/ 随包携带。
 *  existingFontIds：当前设计包里已经存在的字库 id（例如下载别人的作品）；本机没注册该字体族时
 *  引擎会保留包里原帧，不让回退字体覆盖真字形。 */
export type RenderFontAssetsResult = {
  design: Record<string, unknown>;
  fonts: {id: string; frames: {name: string; bytes: Uint8Array}[]; pad?: number}[];
  preservedFontIds: string[];
  warnings: string[];
  missing: string[];
};

export async function renderFontAssetsForPackage(
  design: Record<string, unknown>,
  fontPlan: Record<string, unknown>,
  options: {screen?: number; existingFontIds?: string[] | Record<string, boolean>} = {},
): Promise<RenderFontAssetsResult> {
  const res = await callEngine('renderFontAssets', {
    design,
    fontPlan,
    ...(Number(options.screen) > 0 ? {screen: Number(options.screen)} : null),
    ...(options.existingFontIds ? {existingFontIds: options.existingFontIds} : null),
  }, 120000);
  if (res.ok === false) throw new Error(String(res.message || '生成字库失败'));
  const fonts: RenderFontAssetsResult['fonts'] = [];
  for (const raw of Array.isArray(res.fonts) ? res.fonts : []) {
    const id = String((raw as any)?.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
    const frames: {name: string; bytes: Uint8Array}[] = [];
    for (const frame of Array.isArray((raw as any)?.frames) ? (raw as any).frames : []) {
      const name = String((frame as any)?.name || '');
      const dataUrl = String((frame as any)?.dataUrl || '');
      const comma = dataUrl.indexOf(',');
      if (!/^[A-Za-z0-9._-]{1,40}\.png$/i.test(name) || comma < 0) continue;
      const bytes = decodeBase64(dataUrl.slice(comma + 1));
      if (bytes.length) frames.push({name, bytes});
    }
    if (!frames.length) continue;
    const pad = Number((raw as any)?.pad) || 0;
    fonts.push({id, frames, ...(pad > 0 ? {pad} : null)});
  }
  return {
    design: res.design && typeof res.design === 'object' ? res.design as Record<string, unknown> : design,
    fonts,
    preservedFontIds: Array.isArray(res.preservedFontIds) ? res.preservedFontIds.map(String) : [],
    warnings: Array.isArray(res.warnings) ? res.warnings.map(String) : [],
    missing: Array.isArray(res.missing) ? res.missing.map(String) : [],
  };
}

/** 2026-12-15：配置图标替换帧（与网页 buildConfigAssetNativeFrames 同口径：drawImage 到目标尺寸）。 */
export async function renderScaledPngs(
  items: {dataUrl: string; width?: number; height?: number; maxSize?: number}[],
): Promise<string[]> {
  if (!items.length) return [];
  const res = await callEngine('renderScaledPngs', {items}, 45000);
  if (res.ok === false) throw new Error(String(res.message || '配置图标缩放失败'));
  return Array.isArray(res.dataUrls) ? res.dataUrls.map(String) : [];
}

/** 2026-12-18：任意位图 data URL → 真 PNG data URL（引擎 canvas 转码；PNG 原样返回）。
 *  jpg/webp/gif 照片不再出现「包里是 bgphoto.jpg、校验却找 bgphoto.png」的爆红。 */
export async function imageDataUrlToPng(dataUrl: string, maxSize = 800): Promise<string> {
  const url = String(dataUrl || '');
  if (!url || /^data:image\/png[;,]/i.test(url)) return url;
  if (!url.startsWith('data:image/')) return url;
  try {
    const [png] = await renderScaledPngs([{dataUrl: url, maxSize}]);
    if (png && /^data:image\/png[;,]/.test(png)) return png;
  } catch {
    /* 引擎没挂上/解码失败时保留原图，由后续统一校验给出明确错误 */
  }
  return url;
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

/** 2026-12-15：把一枚图标 paint / 官方 PNG 在引擎 canvas 里画成目标屏大小的 PNG（控件槽图标进固件包用）。 */
export async function renderIconPng(payload: {
  paint?: {viewBox?: string; paths?: Array<Record<string, unknown>>} | null;
  imageDataUrl?: string;
  color?: string;
  size: number;
}): Promise<Uint8Array> {
  const res = await callEngine('renderIcon', payload as Record<string, unknown>, 20000);
  if (res.ok === false) throw new Error(String(res.message || '图标渲染失败'));
  const dataUrl = String(res.dataUrl || '');
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('图标没有生成 PNG');
  return decodeBase64(dataUrl.slice('data:image/png;base64,'.length));
}

/** 2026-12-15：从图片抽一组主色（编辑器「图片取色」用）。 */
export async function extractImageColors(dataUrl: string): Promise<string[]> {
  const res = await callEngine('extractImageColors', {dataUrl}, 20000);
  if (res.ok === false) throw new Error(String(res.message || '取色失败'));
  const colors = Array.isArray(res.colors) ? res.colors : [];
  return colors
    .map((item: any) => (typeof item === 'string' ? item : String(item?.hex || '')))
    .filter((hex: string) => /^#[0-9A-F]{6}$/i.test(hex));
}

/** 把网页字体库的 WOFF2 注册进引擎舱（文字层烘焙时用它画字）。 */
export async function registerFont(
  family: string,
  weight: number,
  bytes: Uint8Array,
): Promise<void> {
  const cleanFamily = family.trim();
  if (!cleanFamily) throw new Error('字体名为空');
  if (!bytes.length) throw new Error('字体字节为空');
  const key = `${getEngineEpoch()}:${cleanFamily}:${weight || 400}:${sha256Hex(bytes)}`;
  /* FX-2762：同一份字体已经注册进当前引擎文档就直接复用，不重复编码/传输大块 base64。 */
  if (REGISTERED_FONT_KEYS.has(key)) return;
  await callEngine(
    'registerFont',
    {family: cleanFamily, weight: weight || 400, base64: encodeBase64(bytes)},
    60000,
  );
  REGISTERED_FONT_KEYS.add(key);
  while (REGISTERED_FONT_KEYS.size > REGISTERED_FONT_LIMIT) {
    const first = REGISTERED_FONT_KEYS.values().next().value;
    if (first === undefined) break;
    REGISTERED_FONT_KEYS.delete(first);
  }
}

export type PackageEntry = {
  index: number;
  path: string;
  name: string;
  data: Uint8Array;
  method: number;
  size: number;
  crc32?: number;
};

export type PackageParseResult = {
  manifest: Record<string, unknown>;
  design: Record<string, unknown>;
  kind: 'design' | 'layers' | 'archive' | 'bin' | 'unknown' | string;
  editable: boolean;
  handle: string;
  entryIndex: Array<Record<string, unknown>>;
  entries: PackageEntry[];
};

/** 解析设计源包（manifest.json + design.json / layers 历史包 / 原始包识别）。
    桥只拿句柄与索引：引擎存源包快照，读条目时传 handle + indexes，不重复传整包。 */
export async function parseDesignPackage(
  bytes: Uint8Array,
): Promise<PackageParseResult> {
  /* FX-2661：大源包（公开目录 2~5MB ZIP，解压后上百个条目）在 Android WebView 里走一次
     postMessage 回传全部 base64 容易把单条桥消息撑到 8~12MB：卡死/渲染进程 OOM 会让
     「改编」直接失败，草稿当然也进不了创作中心。这里改成分批回读（每批 ≤20 条且
     ≤768KB 原始字节，回传约 ≤1MB），并给解析 60 秒；结果顺序与一次读回完全一致。 */
  const res = await callEngine('parsePackage', {zipBase64: encodeBase64(bytes)}, 60000);
  const handle = String(res.handle || '');
  const entryIndex = Array.isArray(res.entryIndex) ? (res.entryIndex as Array<Record<string, unknown>>) : [];
  const entries: PackageEntry[] = [];
  try {
    if (handle && entryIndex.length) {
      const batches: number[][] = [];
      let current: number[] = [];
      let currentBytes = 0;
      for (const item of entryIndex) {
        const idx = Number(item.index);
        const size = Math.max(0, Number(item.size) || 0);
        if (current.length && (current.length >= 20 || currentBytes + size > 768 * 1024)) {
          batches.push(current);
          current = [];
          currentBytes = 0;
        }
        current.push(idx);
        currentBytes += size;
      }
      if (current.length) batches.push(current);
      for (const indexes of batches) {
        const fetched = await callEngine('readPackageEntries', {handle, indexes}, 60000);
        for (const item of Array.isArray(fetched.entries) ? fetched.entries : []) {
          const data = decodeBase64(String((item as any).base64 || ''));
          const name = String((item as any).name || '');
          entries.push({
            index: Number((item as any).index),
            path: name,
            name,
            data,
            method: Number((item as any).method || 0),
            size: data.length,
          });
        }
      }
      entries.sort((a, b) => a.index - b.index);
    }
  } finally {
    if (handle) {
      try {
        await callEngine('releasePackage', {handle}, 10000);
      } catch {
        /* 释放失败不拦导入（引擎内存随进程回收） */
      }
    }
  }
  return {
    manifest: (res.manifest as Record<string, unknown>) ?? {},
    design: (res.design as Record<string, unknown>) ?? {},
    kind: String(res.kind || 'unknown'),
    editable: res.editable !== false,
    handle,
    entryIndex,
    entries,
  };
}

/** 把网页设计包的 design.json 转成 App 编辑器模型（只做能映射的组件）。 */
export function editorDesignFromPackage(
  manifest: Record<string, unknown>,
  design: Record<string, unknown>,
  targetId: string,
  entries?: {name?: string; path?: string; dataUrl?: string; data?: Uint8Array; width?: number; height?: number}[],
  extras?: {
    fonts?: any[];
    aodBackgroundDataUrl?: string;
    /** FX-2659：源包条目已在磁盘上有原始字节文件（如 pyyl-sources 快照 entry-<i>.bin）时，
     *  直接返回该 file:// 地址，避免把 300+ 张图重复 base64 编码/写第二份资产。 */
    entryUri?: (entry: unknown) => string;
  },
): EditorDesign {
  const components = Array.isArray(design.components) ? (design.components as Record<string, unknown>[]) : [];
  /* FX-2237u：简单编辑器导入官方包时，尽量把官方字模和背景图带过去。
     源包 entries 是 `<sourceDir>/<officialFont.sourceDir>/00.png`。
     以前只转 components ⇒ 简易模式里官方字体全变默认、背景也丢。 */
  const sourceDir = String((design.importMeta as Record<string, any> | undefined)?.sourceDir || '').replace(/\/+$/, '');
  const normPath = (value: unknown) => String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const allEntries = Array.isArray(entries) ? entries : [];
  /* 2026-12-15（站长：导入官方表盘到简易编辑器布局全乱）：
     服务端 sourceFiles 的名字是相对布局目录的（`studio/xxx/00.png`，不带 `watchface_390x390/`），
     旧查找只认 `${sourceDir}/${dir}/` 或 `/${dir}/` ⇒ 官方字模帧、图片、槽图标一个都找不到，
     整个字模退回系统字体、图片层没有数据。这里统一按「去掉 sourceDir 前缀后的相对路径」匹配。 */
  const relPathOf = (entry: {name?: string; path?: string}) => {
    let p = normPath(entry.name || entry.path);
    if (sourceDir && p.startsWith(`${sourceDir}/`)) p = p.slice(sourceDir.length + 1);
    return p;
  };
  const dimsOfEntry = (entry: {width?: number; height?: number; dataUrl?: string; data?: Uint8Array; mime?: string; path?: string; name?: string} | null) => {
    if (!entry) return {w: 0, h: 0};
    const dim = imageSizeOfEntry(entry);
    return {w: dim.width, h: dim.height};
  };
  /* FX-2659：同一条目只编码一次、同一个字模目录只扫描/排序一次。
     以前同 99 张图被字模帧/槽图标/背景/sourceEntries 重复编码了 481 次；Hermes 上是实打实的卡顿。 */
  const entryUrlCache = new Map<object, string>();
  const entryDataUrl = (entry: {dataUrl?: string; data?: Uint8Array; mime?: string; path?: string; name?: string}) => {
    const key = entry as unknown as object;
    const cached = entryUrlCache.get(key);
    if (cached !== undefined) return cached;
    const existing = String(entry?.dataUrl || '');
    if (existing.startsWith('data:')) {
      entryUrlCache.set(key, existing);
      return existing;
    }
    let url = String(extras?.entryUri?.(entry) || '');
    if (!url) url = resourceEntryDataUrl(entry);
    entryUrlCache.set(key, url);
    return url;
  };
  /** 背景图会被 RN 的 <Image> 直接显示（第 2/5 步壁纸）；继续用 data: → materialize 写真实 .png。 */
  const entryDataUrlForFile = (entry: {dataUrl?: string; data?: Uint8Array; mime?: string; path?: string; name?: string}) => {
    const existing = String(entry?.dataUrl || '');
    if (existing.startsWith('data:')) return existing;
    return resourceEntryDataUrl(entry);
  };
  const fontFramesCache = new Map<string, {dataUrl: string; w: number; h: number}[]>();
  const fontFramesFor = (dirValue: unknown) => {
    const rel = normPath(dirValue).replace(new RegExp(`^${sourceDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '').replace(/\/+$/, '');
    if (!rel) return [];
    const cacheKey = `${rel}|${sourceDir}`;
    const known = fontFramesCache.get(cacheKey);
    if (known) return known;
    const png = (entry: {name?: string; path?: string}) => {
      const path = normPath(entry.name || entry.path);
      return /\.png$/i.test(path) ? path : '';
    };
    const matched = allEntries.filter(entry => {
      const path = png(entry);
      if (!path) return false;
      const relp = relPathOf(entry);
      return relp === rel || relp.startsWith(`${rel}/`);
    });
    const frames = matched
      .sort((a, b) => relPathOf(a).localeCompare(relPathOf(b), undefined, {numeric: true}))
      .map(entry => {
        const dataUrl = entryDataUrl(entry as {dataUrl?: string; data?: Uint8Array; path?: string; name?: string});
        const dim = dimsOfEntry({...entry, dataUrl});
        return {dataUrl, w: dim.w, h: dim.h};
      });
    fontFramesCache.set(cacheKey, frames);
    return frames;
  };
  /* FX-2237am：控件槽的**源包图标**（`control_<metric>_icon`）。
     官方 Link 的表上是「一枚原图 + 读数」，图标尺寸就是帧图本身。
     简易编辑器以前只能用一个通用字形（还比原图小），于是看起来「两个图标 / 少图标 / 特别小」——
     这里按 metric 把原图（dataUrl）+ 原尺寸 / 原位置一起带过去，画布直接贴原图。 */
  const pngSizeCache = new Map<string, {w: number; h: number}>();
  /** 统一资源解析：精确路径 > 源目录 > 去尺寸目录 > 后缀；同分按源目录/路径字典序，绝不按遍历顺序或最短长度。 */
  const findAssetEntry = (assetId: unknown) => {
    const resolved = resolveResourceEntry(allEntries, assetId, {sourceDir});
    return resolved.ok && resolved.entry ? resolved.entry : null;
  };
  const assetSize = (entry: {width?: number; height?: number; dataUrl?: string} | null) => dimsOfEntry(entry);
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
  /* 2026-12-16：公开设计源包把背景放在 `assets/images/<imageId>.png`，设计里只有
     `background.imageId`（如 bg_import）没有 dataUri。以前简易编辑器只看 background.dataUri，
     改编/导入后背景变空白；这里按源包条目把背景图补成 backgroundImage。 */
  const backgroundEntry = (() => {
    if (typeof background.dataUri === 'string' && background.dataUri) return null;
    const rawId = String(background.imageId || '').trim();
    if (!rawId) return null;
    const candidates = /\.(png|jpe?g|webp)$/i.test(rawId)
      ? [rawId]
      : [`assets/images/${rawId}.png`, `${rawId}.png`, rawId];
    for (const candidate of candidates) {
      const hit = findAssetEntry(candidate);
      if (hit) return hit;
    }
    return null;
  })();
  const backgroundDataUri = typeof background.dataUri === 'string' && background.dataUri
    ? background.dataUri
    : backgroundEntry
      ? entryDataUrlForFile(backgroundEntry)
      : '';
  const layers: Layer[] = [];
  /* FX-2237bv（站长：「analog 指针在简易编辑器里没建模」）：
     指针这类我们还没建模的组件**原样带着走**（`rawComponents`），
     引擎渲染与发布都还能画出来，只是暂时不能在简易编辑器里拖/改。 */
  const rawComponents: Record<string, any>[] = [];
  /* 2026-12-15（对账）：简易编辑器导入稿保留源组件 id（c_time_1 / c_date_12 …），
     这样编译出的 studio\f_c_* 字模目录、assets/fonts 与网页/官方包同 id；以前一律 imp-i
     ⇒ 字体目录变成 f_imp-*、id 对不上源模板。 */
  const usedLayerIds = new Set<string>();
  const sourceModeledIds: string[] = [];
  const sourceItems: {mode: 'light' | 'aod'; id: string; index: number; key: string; modeled: boolean; layerId?: string}[] = [];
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
      kind = part === 'hours' ? 'hours' : part === 'minutes' ? 'minutes' : part === 'seconds' ? 'seconds' : 'time';
    } else if (type === 'date') {
      const part = String(binding.part ?? (binding.showWeekday ? 'weekday' : 'monthDay'));
      kind = part === 'weekday' ? 'weekday' : 'date';
    }
    else if (type === 'complication') {
      /* FX-2677：源包有时直接把控件槽写成 type:"complication"；以前没映射 ⇒ 简易编辑器
         看不到已有槽，用户再点「控件槽」就多出一个，预览/表上两个叠在一起。 */
      kind = 'slot';
    }
    else if (type === 'number') {
      /* 状态类（久坐 / 睡眠 HRV）是**图形**，不是数字：有原图就按图片层带进来。 */
      const metric = String(binding.metric || '');
      kind = metric === 'complication'
        ? 'slot'
        : metric.startsWith('status_')
          ? (statusFill ? 'image' : null)
          : metric === 'calories'
            ? 'calories'
            : metric === 'steps' ? 'steps' : null;
    }
    else if (type === 'stateIcon') kind = stateIconEntry ? 'image' : null;
    else if (type === 'heartRate') kind = 'heart';
    else if (type === 'battery') kind = 'battery';
    else if (type === 'progress') kind = 'progress';
    else if (type === 'text') kind = 'text';
    else if (type === 'shape') kind = 'shape';
    else if (type === 'image') kind = 'image';
    if (!kind) {
      /* 指针（analog）这类暂未建模的组件：原样保留，别在简易编辑器里凭空消失。
         未知 metric 的 number 也不能再冒充 steps（否则会被当普通步数层改坏）。 */
      if (type === 'analog') rawComponents.push(JSON.parse(JSON.stringify(c)));
      const unmodeledRef = makeSourceRef('light', c.id, i);
      sourceItems.push({mode: 'light', id: String(c.id ?? ''), index: i, key: unmodeledRef.key, modeled: false});
      continue;
    }
    const w = Number(box.w ?? 200) / master;
    const h = Number(box.h ?? 80) / master;
    const x = (Number(box.x ?? 0) + Number(box.w ?? 200) / 2) / master;
    const y = (Number(box.y ?? 0) + Number(box.h ?? 80) / 2) / master;
    const imageEntry = kind === 'image' && binding.imageId ? findAssetEntry(binding.imageId) : null;
    const localUri = kind === 'image' ? String((style as Record<string, unknown>).localUri || '') : '';
    const resolvedImageData = kind === 'image'
      ? (stateIconEntry
          ? entryDataUrl(stateIconEntry)
          : statusFill
            ? statusFill
            : imageEntry
              ? entryDataUrl(imageEntry)
              : localUri)
      : '';
    const sourceId = String(c.id ?? '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
    const layerId = sourceId && !usedLayerIds.has(sourceId) ? sourceId : `imp-${i}`;
    usedLayerIds.add(layerId);
    if (typeof c.id === 'string' && c.id) sourceModeledIds.push(c.id);
    /* FX-2630：官方源稿的电量层可能是「仅图标」或「仅数字」；把源包 binding 口径带回简易图层，
       编辑画布才会与最终渲染一致（以前矢量一律画 86% 数字、源图标被排除后消失）。 */
    const batteryShowPercent = kind === 'battery'
      ? (Object.prototype.hasOwnProperty.call(binding, 'showPercent') ? binding.showPercent === true : undefined)
      : undefined;
    const batteryShowIcon = kind === 'battery'
      ? (Object.prototype.hasOwnProperty.call(binding, 'showIcon') ? binding.showIcon !== false : undefined)
      : undefined;
    const metricIconKind = kind === 'steps' || kind === 'heart' || kind === 'calories';
    const metricIconGlyph = metricIconKind && typeof style.iconGlyph === 'string' ? style.iconGlyph.trim() : '';
    const metricIconAsset = metricIconKind && typeof style.iconAssetId === 'string' ? style.iconAssetId.trim() : '';
    const metricIconEntry = metricIconAsset ? findAssetEntry(metricIconAsset) : null;
    const metricIconImage = metricIconEntry ? entryDataUrl(metricIconEntry) : '';
    const layer: Layer & Record<string, any> = {
      id: layerId,
      kind,
      /* 2026-12-15：导入稿的颜色是源包官方设计，不参与「壁纸明暗自动黑/白字」重刷；
         以前没写 autoContrast:false ⇒ Wizard 载入时把官方白字改成黑字，装到表上像黑块/像素糊字。 */
      autoContrast: false,
      name: String(c.name ?? kind),
      ...(kind === 'battery'
        ? {
            ...(batteryShowPercent !== undefined ? {batteryShowPercent} : null),
            ...(batteryShowIcon !== undefined ? {batteryShowIcon} : null),
          }
        : null),
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      scale: 1,
      rotation: Number(c.rotation ?? 0),
      opacity: Number(c.opacity ?? 1),
      visible: c.visible !== false,
      fontSize: Number(style.fontSize ?? 32) * geomScale,
      color: String(style.color ?? '#1A1A1A'),
      align: (style.align === 'left' || style.align === 'right' ? style.align : 'center') as Layer['align'],
      ...(style.alignV === 'top' || style.alignV === 'bottom' ? {alignV: style.alignV as Layer['alignV']} : null),
      strokeWidth: (Number(style.strokeWidth ?? 0) || 0) * geomScale,
      strokeColor: typeof style.strokeColor === 'string' ? style.strokeColor : undefined,
      fontWeight: Number(style.fontWeight ?? 0) || undefined,
      letterSpacing: Number.isFinite(Number(style.letterSpacing)) ? Math.max(-0.35, Math.min(0.25, Number(style.letterSpacing))) : undefined,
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
      ...(metricIconGlyph ? {iconGlyph: metricIconGlyph} : null),
      ...(metricIconImage ? {iconImage: metricIconImage} : null),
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
              /* 2026-12-15：保留源包字模的 mask / source（zip-import）标记 ——
                 以前丢了它们，编译时不会把「黑底白字/透明底黑字」的源字模按亮度当 alpha 染成组件颜色，
                 装到表上字模是黑的/像点阵块。 */
              mask: officialStyle?.mask === true,
              source: String(officialStyle?.source || 'zip-import'),
              ...(officialStyle?.sourceDir ? {sourceDir: String(officialStyle.sourceDir)} : null),
            },
          }
        : null),
      text: typeof binding.content === 'string' ? binding.content : undefined,
      w,
      h,
      showSeconds: binding.showSeconds === true ? true : undefined,
      showAmPmIcon: binding.showAmPmIcon === true ? true : undefined,
      timeFormat: binding.timeFormat === '12' ? '12' : '24',
      dateFormat: typeof binding.dateFormat === 'string' ? binding.dateFormat : undefined,
      showWeekday: binding.showWeekday === true ? true : undefined,
      /* 2026-12-15：官方稿的日期部件 / 语言 / 月份格式必须保留 —— 以前月份、日两层都变成
         「一整段日期」，预览里两层叠在同一处，看起来日期全乱。 */
      ...(type === 'date'
        ? {
            datePart: String(binding.part ?? (binding.showWeekday ? 'weekday' : 'monthDay')),
            ...(typeof binding.monthFormat === 'string' ? {monthFormat: binding.monthFormat} : null),
            ...(typeof binding.language === 'string' ? {dateLanguage: binding.language} : null),
            ...(typeof style.labelStyle === 'string' ? {dateLabelStyle: style.labelStyle} : null),
          }
        : null),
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
            /* 2026-12-15：官方模板的控件槽图标在 binding.controlSlots[].icon（{pos,file}），
               不一定规范成 style.controlIcons。这里补读，否则简易画布 / 预览少图标。 */
            if (Array.isArray(binding.controlSlots)) {
              for (const slot of binding.controlSlots as Record<string, any>[]) {
                const metric = String(slot?.id || '').trim();
                if (!metric || slotIcons[metric]) continue;
                const icon = slot?.icon && typeof slot.icon === 'object' ? slot.icon : null;
                if (!icon) continue;
                const file = String(icon.file || '').replace(/\\/g, '/').replace(/^\/+/, '');
                const pos = icon.pos && typeof icon.pos === 'object' ? icon.pos : null;
                const entry = file ? findAssetEntry(file) : null;
                const image = entry ? entryDataUrl(entry) : '';
                const frame = assetSize(entry);
                const size = Math.max(6, Math.round(Math.max(frame.w, frame.h) * geomScale));
                slotIcons[metric] = {
                  ...(image ? {image} : null),
                  size,
                  ...(pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))
                    ? {x: Number(pos.x) * geomScale, y: Number(pos.y) * geomScale}
                    : null),
                };
              }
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
      ...(kind === 'shape'
        ? {
            shape: (binding.shape === 'circle' || binding.shape === 'ellipse') ? 'circle' : 'rect',
            fillColor: typeof binding.fillColor === 'string' ? binding.fillColor : String(style.color ?? '#FFFFFF'),
            radius: (Number(binding.radius) || 0) * geomScale || undefined,
            shapeStrokeWidth: (Number(binding.strokeWidth) || 0) * geomScale || undefined,
            shapeStrokeColor: typeof binding.strokeColor === 'string' ? binding.strokeColor : undefined,
          }
        : null),
      ...(kind === 'image'
        ? {
            imageId: String(binding.imageId ?? `imp-img-${i}`),
            ...(resolvedImageData && /^(data:|file:)/.test(resolvedImageData) ? {imageData: resolvedImageData} : null),
            imageLayer: binding.layer === 'foreground' ? 'foreground' : 'background',
          }
        : null),
      ...(style.gradient && typeof style.gradient === 'object' ? {textGradient: style.gradient as Layer['textGradient']} : null),
      ...(style.iconGradient && typeof style.iconGradient === 'object' ? {iconGradient: style.iconGradient as Layer['iconGradient']} : null),
      ...(binding.gradient && typeof binding.gradient === 'object' ? {shapeGradient: binding.gradient as Layer['shapeGradient']} : null),
    };
    const sourceRef = makeSourceRef('light', c.id, i);
    const baseline = componentOfLayer(layer, i);
    layer.sourceRef = sourceRef;
    layer.sourceBaseline = baseline ? JSON.parse(JSON.stringify(baseline)) : null;
    layers.push(layer);
    sourceItems.push({mode: 'light', id: String(c.id ?? ''), index: i, key: sourceRef.key, modeled: true, layerId: String(layerId)});
  }
  /* 2026-12-15（站长）：导入官方模板/官方表盘后，息屏不是一张空白黑画布重建 ——
     先读源包自己的 AOD（`modeOverrides.aod` 覆盖组件 + AOD 字模 + AOD 底色），
     把原来的息屏样式照样还原成可编辑的 AOD 层。 */
  const aodOverrideComponents = Array.isArray((design.modeOverrides as Record<string, any> | undefined)?.aod?.components)
    ? ((design.modeOverrides as Record<string, any>).aod.components as Record<string, any>[])
    : [];
  const aodLayers: Layer[] = [];
  const baseById = new Map<string, Record<string, any>>();
  for (const component of components) {
    if (component && typeof component.id === 'string' && component.id) baseById.set(component.id, component);
  }
  const aodSeenIds = new Set<string>();
  for (let oi = 0; oi < aodOverrideComponents.length; oi++) {
    const override = aodOverrideComponents[oi];
    if (!override || typeof override !== 'object') continue;
    const id = String(override.id ?? '');
    const base = baseById.get(id) || null;
    const baseAodStyle = (base?.style && typeof base.style === 'object' ? base.style : {}) as Record<string, unknown>;
    const overrideAodStyle = (override.style && typeof override.style === 'object' ? override.style : {}) as Record<string, unknown>;
    const mergedAodStyle: Record<string, unknown> = {...baseAodStyle, ...overrideAodStyle};
    if (baseAodStyle.controlIcons && typeof baseAodStyle.controlIcons === 'object'
      || overrideAodStyle.controlIcons && typeof overrideAodStyle.controlIcons === 'object') {
      mergedAodStyle.controlIcons = {
        ...((baseAodStyle.controlIcons && typeof baseAodStyle.controlIcons === 'object') ? baseAodStyle.controlIcons as Record<string, unknown> : {}),
        ...((overrideAodStyle.controlIcons && typeof overrideAodStyle.controlIcons === 'object') ? overrideAodStyle.controlIcons as Record<string, unknown> : {}),
      };
    }
    if (baseAodStyle.officialFont && typeof baseAodStyle.officialFont === 'object'
      || overrideAodStyle.officialFont && typeof overrideAodStyle.officialFont === 'object') {
      mergedAodStyle.officialFont = {
        ...((baseAodStyle.officialFont && typeof baseAodStyle.officialFont === 'object') ? baseAodStyle.officialFont as Record<string, unknown> : {}),
        ...((overrideAodStyle.officialFont && typeof overrideAodStyle.officialFont === 'object') ? overrideAodStyle.officialFont as Record<string, unknown> : {}),
      };
    }
    const baseAodBinding = (base?.binding && typeof base.binding === 'object' ? base.binding : {}) as Record<string, unknown>;
    const overrideAodBinding = (override.binding && typeof override.binding === 'object' ? override.binding : {}) as Record<string, unknown>;
    const mergedAodBinding: Record<string, unknown> = {...baseAodBinding, ...overrideAodBinding};
    if (baseAodBinding.controlIcons && typeof baseAodBinding.controlIcons === 'object'
      || overrideAodBinding.controlIcons && typeof overrideAodBinding.controlIcons === 'object') {
      mergedAodBinding.controlIcons = {
        ...((baseAodBinding.controlIcons && typeof baseAodBinding.controlIcons === 'object') ? baseAodBinding.controlIcons as Record<string, unknown> : {}),
        ...((overrideAodBinding.controlIcons && typeof overrideAodBinding.controlIcons === 'object') ? overrideAodBinding.controlIcons as Record<string, unknown> : {}),
      };
    }
    const merged: Record<string, any> = {
      ...(base || {}),
      ...override,
      box: {...((base?.box as Record<string, unknown>) || {}), ...((override.box as Record<string, unknown>) || {})},
      style: mergedAodStyle,
      binding: mergedAodBinding,
    };
    /* FX-2666：源稿 AODconfig 里大量条目只是「息屏隐藏」墓碑（visible:false）。
       以前也把它们水合成简易编辑器里的 AOD 隐藏层：息屏元素面板按种类计数会显示
       「已加 1 个 控件槽」、还自动选中它；点删除又把这条覆盖整个拿掉 → 亮屏控件槽
       继承回息屏（「莫名其妙出现控件槽、删不掉」）。隐藏项不属于可编辑 AOD 元素，
       不水合成层；源快照仍保留它，混合稿/编译继续隐藏。 */
    if (merged.visible === false) {
      const hiddenRef = makeSourceRef('aod', override.id, oi);
      sourceItems.push({mode: 'aod', id: String(override.id ?? ''), index: oi, key: hiddenRef.key, modeled: false});
      continue;
    }
    const type = String(merged.type ?? '');
    if (!type) continue;
    const box = (merged.box as Record<string, unknown>) || {};
    const style = (merged.style as Record<string, unknown>) || {};
    const binding = (merged.binding as Record<string, unknown>) || {};
    let kind: Layer['kind'] | null = null;
    if (type === 'time') {
      const part = String(binding.part ?? 'hourMinute');
      kind = part === 'hours' ? 'hours' : part === 'minutes' ? 'minutes' : part === 'seconds' ? 'seconds' : 'time';
    } else if (type === 'date') {
      const part = String(binding.part ?? (binding.showWeekday ? 'weekday' : 'monthDay'));
      kind = part === 'weekday' ? 'weekday' : 'date';
    }
    else if (type === 'number') {
      const metric = String(binding.metric || '');
      kind = metric === 'complication'
        ? 'slot'
        : metric === 'calories' ? 'calories' : metric === 'steps' ? 'steps' : null;
    } else if (type === 'heartRate') kind = 'heart';
    else if (type === 'battery') kind = 'battery';
    else if (type === 'progress') kind = 'progress';
    else if (type === 'text') kind = 'text';
    else if (type === 'shape') kind = 'shape';
    else if (type === 'image') kind = 'image';
    if (!kind) {
      const unmodeledRef = makeSourceRef('aod', override.id, oi);
      sourceItems.push({mode: 'aod', id: String(override.id ?? ''), index: oi, key: unmodeledRef.key, modeled: false});
      continue;
    }
    const aodFontStyle = style.aodFont && typeof style.aodFont === 'object' ? style.aodFont as Record<string, any> : null;
    const genericFont = style.officialFont && typeof style.officialFont === 'object' ? style.officialFont as Record<string, any> : null;
    /* AOD 自己的字模（源包 AODconfig 的目录，如 recovered/group-25）；没有才退回亮屏官方字模。 */
    const fontMeta = aodFontStyle?.sourceDir ? aodFontStyle : genericFont;
    const fontFrames = fontMeta?.sourceDir ? fontFramesFor(fontMeta.sourceDir) : [];
    const aodSourceId = uiSourceId(id);
    let layerId = aodSourceId && !aodSeenIds.has(aodSourceId) ? aodSourceId : `aod-${aodSourceId || oi}`;
    let aodSuffix = 2;
    while (aodSeenIds.has(layerId)) layerId = `${aodSourceId || `aod-${oi}`}-${aodSuffix++}`;
    aodSeenIds.add(layerId);
    const lw = Number(box.w ?? 200) / master;
    const lh = Number(box.h ?? 80) / master;
    const lx = (Number(box.x ?? 0) + Number(box.w ?? 200) / 2) / master;
    const ly = (Number(box.y ?? 0) + Number(box.h ?? 80) / 2) / master;
    const aodBatteryShowPercent = kind === 'battery'
      ? (Object.prototype.hasOwnProperty.call(binding, 'showPercent') ? binding.showPercent === true : undefined)
      : undefined;
    const aodBatteryShowIcon = kind === 'battery'
      ? (Object.prototype.hasOwnProperty.call(binding, 'showIcon') ? binding.showIcon !== false : undefined)
      : undefined;
    const aodMetricIconKind = kind === 'steps' || kind === 'heart' || kind === 'calories';
    const aodMetricIconGlyph = aodMetricIconKind && typeof style.iconGlyph === 'string' ? style.iconGlyph.trim() : '';
    const aodMetricIconAsset = aodMetricIconKind && typeof style.iconAssetId === 'string' ? style.iconAssetId.trim() : '';
    const aodMetricIconEntry = aodMetricIconAsset ? findAssetEntry(aodMetricIconAsset) : null;
    const aodMetricIconImage = aodMetricIconEntry ? entryDataUrl(aodMetricIconEntry) : '';
    const aodImageEntry = kind === 'image' && binding.imageId ? findAssetEntry(binding.imageId) : null;
    const aodImageLocalUri = kind === 'image' ? String(style.localUri || '') : '';
    const aodResolvedImageData = kind === 'image'
      ? (aodImageEntry ? entryDataUrl(aodImageEntry) : aodImageLocalUri)
      : '';
    const aodLayer: Layer & Record<string, any> = {
      id: layerId,
      kind,
      autoContrast: false,
      name: String(merged.name ?? kind),
      ...(kind === 'battery'
        ? {
            ...(aodBatteryShowPercent !== undefined ? {batteryShowPercent: aodBatteryShowPercent} : null),
            ...(aodBatteryShowIcon !== undefined ? {batteryShowIcon: aodBatteryShowIcon} : null),
          }
        : null),
      x: Math.min(1, Math.max(0, lx)),
      y: Math.min(1, Math.max(0, ly)),
      scale: 1,
      rotation: Number(merged.rotation ?? 0),
      opacity: Number(merged.opacity ?? 1),
      visible: merged.visible !== false,
      fontSize: Number(style.fontSize ?? 32) * geomScale,
      color: String(style.color ?? '#ffffff'),
      align: (style.align === 'left' || style.align === 'right' ? style.align : 'center') as Layer['align'],
      ...(style.alignV === 'top' || style.alignV === 'bottom' ? {alignV: style.alignV as Layer['alignV']} : null),
      strokeWidth: (Number(style.strokeWidth ?? 0) || 0) * geomScale,
      strokeColor: typeof style.strokeColor === 'string' ? style.strokeColor : undefined,
      fontWeight: Number(style.fontWeight ?? 0) || undefined,
      letterSpacing: Number.isFinite(Number(style.letterSpacing)) ? Math.max(-0.35, Math.min(0.25, Number(style.letterSpacing))) : undefined,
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
      ...(aodMetricIconGlyph ? {iconGlyph: aodMetricIconGlyph} : null),
      ...(aodMetricIconImage ? {iconImage: aodMetricIconImage} : null),
      italicAngle: Number(style.italicAngle ?? 0) || 0,
      skewX: Number(style.skewX ?? 0) || 0,
      skewY: Number(style.skewY ?? 0) || 0,
      fontSource: (style.fontSource === 'official' || style.fontSource === 'upload' || style.fontSource === 'template'
        ? style.fontSource
        : 'open') as Layer['fontSource'],
      ...(fontMeta && fontFrames.length
        ? {
            officialFont: {
              id: String(fontMeta.id || `zipfont-aod-${oi}`),
              kind: String(fontMeta.kind || 'digits'),
              name: String(fontMeta.name || fontMeta.id || '官方字模'),
              w: fontFrames[0]?.w || 0,
              h: fontFrames[0]?.h || 0,
              frames: fontFrames,
              mask: fontMeta?.mask === true,
              source: String(fontMeta?.source || genericFont?.source || 'zip-import'),
              ...(fontMeta?.sourceDir ? {sourceDir: String(fontMeta.sourceDir)} : null),
            },
          }
        : null),
      text: typeof binding.content === 'string' ? binding.content : undefined,
      w: lw,
      h: lh,
      showSeconds: binding.showSeconds === true ? true : undefined,
      showAmPmIcon: binding.showAmPmIcon === true ? true : undefined,
      timeFormat: binding.timeFormat === '12' ? '12' : '24',
      dateFormat: typeof binding.dateFormat === 'string' ? binding.dateFormat : undefined,
      showWeekday: binding.showWeekday === true ? true : undefined,
      ...(type === 'date'
        ? {
            datePart: String(binding.part ?? (binding.showWeekday ? 'weekday' : 'monthDay')),
            ...(typeof binding.monthFormat === 'string' ? {monthFormat: binding.monthFormat} : null),
            ...(typeof binding.language === 'string' ? {dateLanguage: binding.language} : null),
            ...(typeof style.labelStyle === 'string' ? {dateLabelStyle: style.labelStyle} : null),
          }
        : null),
      /* V2-14：AOD 控件槽 / 图片 / 渐变 / 图标偏移等字段补齐，与亮屏导入层对等；
         否则官方稿 AOD 槽位在简易编辑器里水合丢失，显式补丁的 sourceBaseline 也缺字段。 */
      ...(kind === 'slot'
        ? (() => {
            const explicit = binding.controlIcons && typeof binding.controlIcons === 'object'
              ? binding.controlIcons as Record<string, Record<string, any>>
              : {};
            const styleIcons = style.controlIcons && typeof style.controlIcons === 'object'
              ? style.controlIcons as Record<string, Record<string, any>>
              : {};
            const slotIcons: Record<string, {icon?: string; color?: string; image?: string; size?: number; x?: number; y?: number}> = {};
            const metrics = new Set([...Object.keys(styleIcons), ...Object.keys(explicit)]);
            for (const metric of metrics) {
              const mergedIcon = {...(styleIcons[metric] || {}), ...(explicit[metric] || {})};
              const assetId = String(mergedIcon.iconAssetId || '').trim();
              const entry = assetId ? findAssetEntry(assetId) : null;
              const image = entry ? entryDataUrl(entry) : '';
              const at = mergedIcon.iconAt && typeof mergedIcon.iconAt === 'object' ? mergedIcon.iconAt : null;
              const frame = assetSize(entry);
              const atSize = Number(at?.size) > 0 ? Number(at.size) * geomScale : Math.max(frame.w, frame.h) * geomScale;
              slotIcons[metric] = {
                ...(typeof mergedIcon.icon === 'string' && mergedIcon.icon ? {icon: mergedIcon.icon} : null),
                ...(typeof mergedIcon.color === 'string' && mergedIcon.color ? {color: mergedIcon.color} : null),
                ...(image ? {image} : null),
                ...(atSize > 0 ? {size: Math.max(6, Math.round(atSize))} : null),
                ...(at && Number.isFinite(Number(at.x)) && Number.isFinite(Number(at.y))
                  ? {x: Number(at.x) * geomScale, y: Number(at.y) * geomScale}
                  : null),
              };
            }
            if (Array.isArray(binding.controlSlots)) {
              for (const slot of binding.controlSlots as Record<string, any>[]) {
                const metric = String(slot?.id || '').trim();
                if (!metric || slotIcons[metric]) continue;
                const icon = slot?.icon && typeof slot.icon === 'object' ? slot.icon : null;
                if (!icon) continue;
                const file = String(icon.file || '').replace(/\\/g, '/').replace(/^\/+/, '');
                const pos = icon.pos && typeof icon.pos === 'object' ? icon.pos : null;
                const entry = file ? findAssetEntry(file) : null;
                const image = entry ? entryDataUrl(entry) : '';
                const frame = assetSize(entry);
                const size = Math.max(6, Math.round(Math.max(frame.w, frame.h) * geomScale));
                slotIcons[metric] = {
                  ...(image ? {image} : null),
                  size,
                  ...(pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))
                    ? {x: Number(pos.x) * geomScale, y: Number(pos.y) * geomScale}
                    : null),
                };
              }
            }
            return {
              slotMetrics: Array.isArray(binding.controlMetrics) ? binding.controlMetrics.map(String) : ['steps', 'heartRate', 'calories'],
              slotPreview: String(binding.controlPreview || 'steps'),
              slotShowIcon: binding.showIcon !== false,
              slotIcons,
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
      ...(kind === 'shape'
        ? {
            shape: (binding.shape === 'circle' || binding.shape === 'ellipse') ? 'circle' : 'rect',
            fillColor: typeof binding.fillColor === 'string' ? binding.fillColor : String(style.color ?? '#FFFFFF'),
            radius: (Number(binding.radius) || 0) * geomScale || undefined,
            shapeStrokeWidth: (Number(binding.strokeWidth) || 0) * geomScale || undefined,
            shapeStrokeColor: typeof binding.strokeColor === 'string' ? binding.strokeColor : undefined,
          }
        : null),
      ...(kind === 'image'
        ? {
            imageId: String(binding.imageId ?? `imp-img-aod-${oi}`),
            ...(aodResolvedImageData && /^(data:|file:)/.test(aodResolvedImageData) ? {imageData: aodResolvedImageData} : null),
            imageLayer: binding.layer === 'foreground' ? 'foreground' : 'background',
          }
        : null),
      ...(style.gradient && typeof style.gradient === 'object' ? {textGradient: style.gradient as Layer['textGradient']} : null),
      ...(style.iconGradient && typeof style.iconGradient === 'object' ? {iconGradient: style.iconGradient as Layer['iconGradient']} : null),
      ...(binding.gradient && typeof binding.gradient === 'object' ? {shapeGradient: binding.gradient as Layer['shapeGradient']} : null),
    };
    const aodRef = makeSourceRef('aod', override.id, oi);
    const aodBaseline = componentOfLayer(aodLayer, oi);
    aodLayer.sourceRef = aodRef;
    aodLayer.sourceBaseline = aodBaseline ? JSON.parse(JSON.stringify(aodBaseline)) : null;
    aodLayers.push(aodLayer);
    sourceItems.push({mode: 'aod', id: String(override.id ?? ''), index: oi, key: aodRef.key, modeled: true, layerId: String(layerId)});
  }
  const aodBgMeta = (design.modeOverrides as Record<string, any> | undefined)?.aod?.background;
  const aodColor = typeof aodBgMeta?.color === 'string' && /^#[0-9a-f]{6}$/i.test(aodBgMeta.color)
    ? aodBgMeta.color
    : '#000000';
  /* 2026-12-15（站长：官方表盘导入后字体/字模/很多元素丢失）：
     保留官方源稿快照 + 源文件清单 + 源组件映射表，简易编辑器编译时在原稿上叠加用户改动
     （未改元素/未建模元素/多语言字模/槽位字模全部保留），不再从简化图层模型重造整张表。 */
  const sourceCopy = (() => {
    try {
      const clone = JSON.parse(JSON.stringify(design)) as Record<string, any>;
      if (clone.background && typeof clone.background === 'object') delete clone.background.dataUri;
      delete clone.targetId;
      delete clone.coverUri;
      return clone;
    } catch { return null; }
  })();
  const sourceEntries = (() => {
    if (!Array.isArray(entries) || !entries.length) return null;
    const out: {name: string; dataUrl: string; width: number; height: number; mime?: string}[] = [];
    for (const entry of entries) {
      /* 严格 V2 07：保留完整源路径（含 watchface_NxN 目录）与真实 MIME，
         两个尺寸同名异图时不再被去前缀压成同名。 */
      const entryName = normPath((entry as any)?.path || (entry as any)?.name || '');
      if (!entryName) continue;
      let dataUrl = String((entry as any)?.dataUrl || '');
      if (!dataUrl && (entry as any)?.data?.length) {
        /* FX-2659：走缓存/快照文件地址；同一张图不再为 sourceEntries 再 base64 一次。 */
        dataUrl = entryDataUrl(entry as any);
      }
      if (!dataUrl) continue;
      out.push({
        name: entryName,
        dataUrl,
        width: Number((entry as any)?.width) || Number(dimsOfEntry(entry as any).w) || 0,
        height: Number((entry as any)?.height) || Number(dimsOfEntry(entry as any).h) || 0,
        mime: mimeOfEntry({path: entryName, mime: (entry as any)?.mime, type: (entry as any)?.type, dataUrl}),
      });
    }
    return out.length ? out : null;
  })();
  const explicitOrigin = String((design as Record<string, any>).origin || '');
  const origin = explicitOrigin === 'made' || explicitOrigin === 'remix' || explicitOrigin === 'import' || explicitOrigin === 'gallery'
    ? explicitOrigin
    : (design.importMeta && typeof design.importMeta === 'object' ? 'import' : 'made');
  return {
    id: `draft-${Date.now()}`,
    name: String(manifest.name ?? design.name ?? '导入的表盘'),
    targetId,
    origin,
    ...(design.importMeta && typeof design.importMeta === 'object'
      ? {importMeta: JSON.parse(JSON.stringify(design.importMeta)) as Record<string, unknown>}
      : null),
    ...((design as Record<string, any>).remixOf && typeof (design as Record<string, any>).remixOf === 'object'
      ? {remixOf: JSON.parse(JSON.stringify((design as Record<string, any>).remixOf))}
      : null),
    ...(Array.isArray((design as Record<string, any>).replacedParts)
      ? {replacedParts: JSON.parse(JSON.stringify((design as Record<string, any>).replacedParts))}
      : null),
    ...(typeof (design as Record<string, any>).sourceSha === 'string'
      ? {sourceSha: String((design as Record<string, any>).sourceSha)}
      : null),
    palette: [bgColor, bgColor],
    layers: layers.length ? layers : [],
    ...(backgroundDataUri && /^(data:|file:)/.test(backgroundDataUri)
      ? {backgroundImage: backgroundDataUri}
      : null),
    aod: {mode: 'custom', backgroundColor: aodColor, layers: aodLayers},
    ...(rawComponents.length ? {rawComponents} : null),
    ...(sourceCopy
      ? {
          sourceDesign: sourceCopy,
          sourceEditModel: {
            version: SOURCE_EDIT_MODEL_VERSION,
            master,
            items: sourceItems,
            deleted: [],
            backgroundBaseline: {
              present: Boolean(backgroundDataUri),
              overscan: (design as Record<string, any>).backgroundOverscan === true,
              zoom: Number.isFinite(Number((design as Record<string, any>).backgroundZoom))
                ? Number((design as Record<string, any>).backgroundZoom)
                : 1,
              x: Number((design as Record<string, any>).backgroundX) || 0,
              y: Number((design as Record<string, any>).backgroundY) || 0,
            },
            aodBackgroundColor: aodColor,
          },
        }
      : null),
    ...(design.importMeta && sourceEntries && sourceCopy
      ? {sourceEntries, sourceModeledIds, sourceAodIds: aodLayers.map(l => String(l.id))}
      : null),
    ...(extras?.aodBackgroundDataUrl ? {sourceAodBackgroundDataUrl: extras.aodBackgroundDataUrl} : null),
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
