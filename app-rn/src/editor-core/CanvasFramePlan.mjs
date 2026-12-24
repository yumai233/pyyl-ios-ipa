/**
 * CanvasFramePlan.mjs — 第 13 轮「统一真实画布」的唯一判定源。
 *
 * 目标：
 *   1. 所有引擎画布的缓存键都包含：修订 / 模式 / 尺寸 / 两页 / 场景 / 资源摘要；
 *   2. 文本/资源摘要按内容算（同长度不同字节也必须不同），并对对象身份做缓存；
 *   3. 画面选择是可测的纯函数：exact 当前帧 > 同页上一帧（标记 waiting）> 明确等待；
 *      不同页 / 不同模式 / 不同尺寸 / 资源变化时绝不回退到旧页旧模式；
 *   4. 代次门闸：异步结果晚到时只接受当前代次，旧结果直接丢弃；
 *   5. 绘制者清单：内容（engine / vector / waiting）与选框/命中（selection-only）分开记账。
 *
 * 本文件是 .mjs 纯模块，React Native 与 Node 取证脚本共用同一份实现。
 */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function hashText(text) {
  const value = String(text ?? '');
  let h = FNV_OFFSET;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const STRING_HASH_CACHE = new Map();
export function cachedHashText(text) {
  const value = String(text ?? '');
  if (value.length < 4096) return hashText(value);
  const hit = STRING_HASH_CACHE.get(value);
  if (hit) return hit;
  const out = hashText(value);
  if (STRING_HASH_CACHE.size > 160) STRING_HASH_CACHE.clear();
  STRING_HASH_CACHE.set(value, out);
  return out;
}

const BYTES_HASH_CACHE = new WeakMap();
function hashBytes(bytes) {
  if (!bytes || typeof bytes.length !== 'number') return '';
  if (typeof bytes === 'object') {
    const cached = BYTES_HASH_CACHE.get(bytes);
    if (cached) return cached;
  }
  let h = FNV_OFFSET;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i] & 0xff;
    h = Math.imul(h, FNV_PRIME);
  }
  const out = (h >>> 0).toString(16).padStart(8, '0');
  if (typeof bytes === 'object') BYTES_HASH_CACHE.set(bytes, out);
  return out;
}

const VALUE_DIGEST_CACHE = new WeakMap();
const RESOURCE_DIGEST_CACHE = new WeakMap();

function stableValue(value, depth = 0, seen = new Set()) {
  if (value == null) return '';
  if (typeof value === 'string') return `${value.length}:${cachedHashText(value)}`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'object') return '';
  if (depth > 10 || seen.has(value)) return '[cycle]';
  seen.add(value);
  let out;
  if (Array.isArray(value) || (typeof Uint8Array !== 'undefined' && value instanceof Uint8Array)) {
    const list = Array.isArray(value) ? value : Array.from(value);
    out = `[${list.slice(0, 4096).map((item) => stableValue(item, depth + 1, seen)).join(',')}]`;
  } else {
    const keys = Object.keys(value).sort();
    out = `{${keys.map((key) => `${key}:${stableValue(value[key], depth + 1, seen)}`).join(',')}}`;
  }
  seen.delete(value);
  return out;
}

export function digestValue(value) {
  if (value && typeof value === 'object') {
    const cached = VALUE_DIGEST_CACHE.get(value);
    if (cached) return cached;
    const out = hashText(stableValue(value));
    VALUE_DIGEST_CACHE.set(value, out);
    return out;
  }
  return hashText(stableValue(value));
}

export function digestSample(sample) {
  if (!sample) return '';
  if (typeof sample === 'string') return `${sample.length}:${cachedHashText(sample)}`;
  return digestValue(sample);
}

const RESOURCE_KEYS = /^(backgroundImage|sourceAodBackgroundDataUrl|image|imageData|imageUri|iconImage|iconPaint|iconUri|dataUri|uri|dataUrl|frames|fontFile|sourceEntries|entries)$/;

/* FX-2678（站长：官方模板导入后拖动/改样式很卡）：resourceDigestOf 以前每次编辑
   （新 design 对象）都重新遍历 sourceEntries 几百条 base64 并逐条哈希（STRING_HASH_CACHE
   上限 160，源包条目一多就每帧全量重算）→ JS 线程被占满。源包快照/条目在一次编辑生命周期
   内不会被改写，按对象身份缓存子树摘要即可。 */
const RESOURCE_SOURCE_ENTRIES_CACHE = new WeakMap();
const RESOURCE_SOURCE_DESIGN_CACHE = new WeakMap();

function collectResourceParts(value, path, out, depth, seen) {
  if (value == null || depth > 9) return;
  if (typeof value === 'string') {
    if (RESOURCE_KEYS.test(path) || value.startsWith('data:')) {
      out.push(`${path}=${value.length}:${cachedHashText(value)}`);
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (typeof Uint8Array !== 'undefined' && value instanceof Uint8Array) {
    out.push(`${path}=bytes:${value.length}:${hashBytes(value)}`);
    seen.delete(value);
    return;
  }
  if (Array.isArray(value)) {
    if (path === 'sourceEntries') {
      let cached = RESOURCE_SOURCE_ENTRIES_CACHE.get(value);
      if (!cached) {
        const sub = [];
        const limit = Math.min(value.length, 2048);
        for (let i = 0; i < limit; i += 1) {
          const item = value[i];
          if (item && typeof item === 'object') {
            const name = String(item.name || item.path || '');
            const data = item.dataUrl ?? item.data ?? item.bytes ?? '';
            if (typeof data === 'string') sub.push(`entry:${name}:s:${data.length}:${cachedHashText(data)}`);
            else if (data && typeof data === 'object' && typeof data.length === 'number') sub.push(`entry:${name}:b:${data.length}:${hashBytes(data)}`);
            else sub.push(`entry:${name}:${digestValue(data)}`);
          }
        }
        cached = hashText(sub.join('|'));
        RESOURCE_SOURCE_ENTRIES_CACHE.set(value, cached);
      }
      out.push(`${path}=cached:${cached}`);
      seen.delete(value);
      return;
    }
    const limit = Math.min(value.length, 2048);
    for (let i = 0; i < limit; i += 1) {
      const item = value[i];
      const childPath = path;
      if (item && typeof item === 'object' && path === 'entries') {
        const name = String(item.name || item.path || '');
        const data = item.dataUrl ?? item.data ?? item.bytes ?? '';
        if (typeof data === 'string') {
          out.push(`entry:${name}:s:${data.length}:${cachedHashText(data)}`);
        } else if (data && typeof data === 'object' && typeof data.length === 'number') {
          out.push(`entry:${name}:b:${data.length}:${hashBytes(data)}`);
        } else {
          out.push(`entry:${name}:${digestValue(data)}`);
        }
      } else {
        collectResourceParts(item, childPath, out, depth + 1, seen);
      }
    }
    seen.delete(value);
    return;
  }
  for (const key of Object.keys(value).sort()) {
    const child = value[key];
    if (key === 'sourceDesign' && child && typeof child === 'object') {
      /* sourceDesign 只摘资源相关字段，避免把整份设计文本再塞一次。 */
      const cached = RESOURCE_SOURCE_DESIGN_CACHE.get(child);
      if (cached) {
        out.push(`sourceDesign=cached:${cached}`);
        continue;
      }
      const sub = [];
      for (const k of ['background', 'backgroundImage', 'aod', 'components', 'modeOverrides', 'sourceAodBackgroundDataUrl']) {
        if (child[k] !== undefined) collectResourceParts(child[k], k, sub, depth + 1, seen);
      }
      const digest = hashText(sub.join('|'));
      RESOURCE_SOURCE_DESIGN_CACHE.set(child, digest);
      out.push(`sourceDesign=cached:${digest}`);
      continue;
    }
    if (RESOURCE_KEYS.test(key) || key === 'background' || key === 'layers' || key === 'aod' || key === 'components') {
      if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') {
        if (RESOURCE_KEYS.test(key)) out.push(`${key}=${String(child).length}:${cachedHashText(String(child))}`);
      } else if (RESOURCE_KEYS.test(key) && key !== 'entries' && key !== 'sourceEntries' && key !== 'frames') {
        /* iconPaint / image / background 等资源对象：整对象摘要必须覆盖 paths/viewBox/imageId 等字段。 */
        out.push(`${key}=${digestValue(child)}`);
      } else {
        collectResourceParts(child, key, out, depth + 1, seen);
      }
    } else if (child && typeof child === 'object') {
      /* 只沿可能含资源的容器继续下钻：style / image / officialFont / modeOverrides / project。 */
      if (['style', 'image', 'officialFont', 'modeOverrides', 'project', 'design', 'assets', 'fonts', 'officialFonts', 'iconFrames', 'batteryFrames'].includes(key)) {
        collectResourceParts(child, key, out, depth + 1, seen);
      }
    }
  }
  seen.delete(value);
}

/**
 * 资源摘要：覆盖背景 dataURI、图层图/图标 paint、sourceEntries、project.entries、font frames。
 * 相同长度但不同像素/路径/viewBox 会得到不同摘要。
 */
export function resourceDigestOf(design, extra = {}) {
  if (design && typeof design === 'object' && (!extra || !Object.keys(extra).length)) {
    const cached = RESOURCE_DIGEST_CACHE.get(design);
    if (cached) return cached;
  }
  const parts = [];
  collectResourceParts(design, 'design', parts, 0, new Set());
  if (extra && typeof extra === 'object') collectResourceParts(extra, 'extra', parts, 0, new Set());
  const out = hashText(parts.join('|'));
  if (design && typeof design === 'object' && (!extra || !Object.keys(extra).length)) {
    RESOURCE_DIGEST_CACHE.set(design, out);
  }
  return out;
}

function canonicalScene(scene) {
  if (scene == null) return '';
  if (typeof scene === 'number' || typeof scene === 'string') return String(scene);
  return digestValue(scene);
}

export function wizardScopeKeyOf({designId, mode, size, page, resourceDigest, controlPage}) {
  /* FX-2658：控件槽「下一页」属于同一张表盘的预览切页，不是换页/换模式；
     scopeKey 不因控制槽页变化而作废上一帧，避免点下键时先闪加载态
     （控件槽各页整帧另按 previewKey 缓存/预取，画面不会显示错页）。
     FX-2712：资源摘要（换字体/换官方字模/换字库）只用于精确帧缓存 key，不再进 scopeKey；
     同一 design / 模式 / 尺寸 / 页面下，旧帧继续兜底显示，直到新帧解码完成再无缝替换，
     避免换字体时旧帧被判成不可复用而闪整块灰罩。 */
  void controlPage;
  void resourceDigest;
  return ['wiz-scope', designId || '', mode || 'bright', size ?? '', page || ''].join('|');
}

/**
 * FX-2752：编辑器统一高清渲染分辨率（同一编辑会话内稳定）。
 * 静止完整帧、拖动底图、活动切片、上层遮挡图全部使用同一个输出像素尺寸；
 * 不再出现 1× 快速帧覆盖高清画面或 1.5×/2× 两套尺寸切换。
 * 默认 2×（与旧 dragScreen 的 Math.max(480, round(canvasSize * 2)) 完全一致），
 * 高 DPR 设备封顶 2.5× 防止内存膨胀，总像素上限 1440。
 */
export function editorRenderScreenOf(canvasSize, pixelRatio = 2) {
  const n = Number(canvasSize);
  const base = Number.isFinite(n) && n > 0 ? n : 240;
  const rawDpr = Number(pixelRatio);
  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2.5, Math.max(2, rawDpr)) : 2;
  return Math.min(1440, Math.max(480, Math.round(base * dpr)));
}

/** FX-2712：只有「没有可显示帧」时才允许盖 previewWaiting 灰罩；有旧帧/新帧时绝不盖。 */
export function shouldShowPreviewWaiting(uri, waiting) {
  return !uri && Boolean(waiting);
}

/** FX-2712：样式/字体改动合并窗口（毫秒，60–120ms 区间）；只做请求合并，不再切低清/high。 */
export const PREVIEW_STYLE_DEBOUNCE_MS = 80;

/** FX-2691：这一次图层 patch 是否只是纯位移（x/y 变了，其它尺寸/缩放/旋转/字号都没变）。
 *  纯位移不影响「挖掉选中层」的底图，也不改变透明切片的像素；可以沿用上一份底图+切片，
 *  连续拖动不再每放一次手都重新烘两张引擎图（以前要等一会才能再跟手）。 */
export function isPureMovePatch(layer, patch) {
  if (!layer || !patch || typeof patch !== 'object') return false;
  const keys = Object.keys(patch);
  if (!keys.length) return false;
  let hasPosition = false;
  for (const key of keys) {
    if (key === 'x' || key === 'y') {
      hasPosition = true;
      continue;
    }
    if (layer[key] !== patch[key]) return false;
  }
  return hasPosition;
}

/** 2026-12-21：简易图层结构签名（不含大资源）—— 加日期/改可见性等即使 updatedAt 相同也要换键。 */
export function layerStateSignature(layers) {
  if (!Array.isArray(layers) || !layers.length) return '';
  let h = 0x811c9dc5;
  const push = (text) => {
    const value = String(text ?? '');
    for (let i = 0; i < value.length; i += 1) {
      h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
    }
  };
  for (const l of layers) {
    push([
      l?.id, l?.kind, l?.iconOnly === true ? 'i' : 'd', l?.visible === false ? 'h' : 'v',
      l?.datePart || '', l?.text || '', l?.textLocked === true ? 'L' : '',
      l?.x, l?.y, l?.w, l?.h, l?.fontSize, l?.fontWeight, l?.color,
      l?.iconGlyph || '', l?.iconImage ? `img${String(l.iconImage).length}` : '',
    ].join(','));
    push(';');
  }
  return `${layers.length}:${h.toString(16)}`;
}

/**
 * 简易编辑器统一键：修订、模式、尺寸、两页（亮屏/AOD 页 + 当前步骤页）、场景、资源摘要。
 * `revision` 可由调用方传入（背景步骤可用背景修订键）；默认取 design.updatedAt。
 */
export function wizardFrameKeyOf(input) {
  const {
    design,
    revision,
    stepId,
    stageAod = false,
    previewOverride = false,
    canvasSize = 0,
    previewMinutes = 0,
    sceneValues,
    dayOffset = 0,
    resourceDigest,
  } = input || {};
  const rev = revision != null ? String(revision) : String(design?.updatedAt ?? '');
  /* 编辑对共用同一 edit 页：大步骤 3↔4、6↔7 不重烘；亮/息屏由 mode 区分。 */
  const page = ['elements', 'style', 'aodElements', 'aodStyle'].includes(String(stepId || ''))
    ? 'edit'
    : String(stepId || '');
  const mode = stageAod ? 'aod' : 'bright';
  const digest = resourceDigest || resourceDigestOf(design);
  const layers = `${layerStateSignature(design?.layers)}|${layerStateSignature(design?.aod?.layers)}`;
  return [
    'wiz-v3',
    design ? 'd' : 'null',
    String(design?.id ?? ''),
    `rev=${rev}`,
    `mode=${mode}${previewOverride ? '/override' : ''}`,
    `size=${canvasSize}`,
    `page=${page}`,
    `pages=${page}/${mode}`,
    `counts=${design?.layers?.length ?? 0}/${design?.aod?.layers?.length ?? 0}`,
    `layers=${layers}`,
    `scene=${previewMinutes}:${dayOffset}:${canonicalScene(sceneValues)}`,
    `res=${digest}`,
  ].join('|');
}

export function proScopeKeyOf({target, mode, size, chartPage, controlPage, resourceDigest}) {
  return [
    'pro-scope',
    target ?? '',
    mode || 'bright',
    size ?? '',
    `chart=${chartPage || ''}`,
    `control=${controlPage || ''}`,
    `res=${resourceDigest || ''}`,
  ].join('|');
}

/**
 * 完整编辑器统一键：修订（version）、模式、尺寸（显示尺寸 + 目标机型）、两页（图表页 + 控件页）、
 * 场景（sample）、资源摘要。
 */
export function proFrameKeyOf(input) {
  const {
    target,
    mode = 'bright',
    size = 0,
    version = 0,
    chartPage = '',
    controlPage = '',
    sample,
    resourceDigest = '',
  } = input || {};
  return [
    'pro-v2',
    `target=${target ?? ''}`,
    `mode=${mode}`,
    `size=${size}`,
    `rev=${version}`,
    `pages=${chartPage || ''}/${controlPage || ''}`,
    `scene=${digestSample(sample)}`,
    `res=${resourceDigest}`,
  ].join('|');
}

export function dragCacheKeyOf(input) {
  return [
    proFrameKeyOf(input),
    'drag',
  ].join('|');
}

/** 代次门闸：开始新代次后，旧代次的晚到结果一律 isCurrent=false。 */
export function createGenerationGate() {
  let generation = 0;
  let activeKey = '';
  return {
    begin(key = '') {
      activeKey = String(key ?? '');
      generation += 1;
      return generation;
    },
    invalidate() {
      activeKey = '';
      generation += 1;
      return generation;
    },
    currentKey() {
      return activeKey;
    },
    currentGeneration() {
      return generation;
    },
    isCurrent(gen, key) {
      if (gen !== generation) return false;
      if (key !== undefined && String(key ?? '') !== activeKey) return false;
      return true;
    },
  };
}

/**
 * 决定当前应显示的帧。
 * - exactUri 是严格等于当前 key 的帧；
 * - lastFrame 只有 scopeKey 完全相同（同页/同模式/同尺寸/同资源）才可复用，并标记 waiting；
 * - engineRequired 时没有可用帧 -> provider='waiting'（绝不回退矢量自绘或旧页）。
 */
export function resolveFrameDecision({key, scopeKey, exactUri, lastFrame, engineRequired = true}) {
  if (exactUri) {
    return {key, scopeKey, uri: exactUri, provider: 'engine-current', waiting: false};
  }
  if (lastFrame && lastFrame.uri && lastFrame.scopeKey === scopeKey) {
    return {key, scopeKey, uri: lastFrame.uri, provider: 'engine-last-same-page', waiting: true};
  }
  if (engineRequired) {
    return {key, scopeKey, uri: null, provider: 'waiting', waiting: true};
  }
  return {key, scopeKey, uri: null, provider: 'vector-frame', waiting: false};
}

/** 把画面提供者与矢量叠加/选框分离记账。 */
export function resolveDrawPlan({
  key,
  scopeKey,
  exactUri,
  lastFrame,
  engineRequired = true,
  allowVector = false,
  vectorContentOverlay = false,
}) {
  const decision = resolveFrameDecision({
    key,
    scopeKey,
    exactUri,
    lastFrame,
    engineRequired: engineRequired || !allowVector,
  });
  const useVector = !decision.uri && allowVector;
  const contentProvider = decision.uri
    ? decision.provider
    : useVector
      ? 'vector-frame'
      : 'waiting';
  const overlayProvider = vectorContentOverlay && !useVector && decision.uri
    ? 'vector-content-overlay'
    : useVector && vectorContentOverlay
      ? 'vector-content+selection'
      : 'selection-only';
  return {
    frame: decision,
    uri: decision.uri,
    /* decision.waiting：同页上一帧兜底时也为 true（提示正在更新）；exact/vector 为 false。 */
    waiting: decision.waiting,
    useVector,
    contentProvider,
    overlayProvider,
    frameProvider: decision.provider,
    layers: [
      {role: 'content', provider: contentProvider},
      {role: 'selection-hitbox', provider: 'selection-only'},
    ],
    contentAndHitboxSeparated: true,
  };
}

/** FX-2761：StableImage 的 frameKey 必须是「真正上屏 URI 所属帧」的身份。
 * 旧帧兜底时绝不能标成新 previewKey，否则元数据与像素几何脱节（选框/命中退回估算盒）。 */
export function paintedFrameKeyOf({exactUri, exactKey, planUri, fallbackKey}) {
  if (exactUri) return exactKey || 'none';
  if (!planUri) return 'none';
  if (fallbackKey) return fallbackKey;
  return `fallback:${String(planUri).slice(-24)}`;
}

/**
 * FX-2760（第 2 轮）拖动阶段画面选择：
 * - base 与 sprite 都属于当前 key 时才切到 engine-drag-base + engine-drag-slice（真实切片）；
 * - 只有切片先到、底图还没到时也绝不把切片叠在含原位置元素的完整帧上（会产生原位置残影/双份元素）；
 *   此时保留完整当前帧并标 waiting，手势位移继续在 UI 线程累计，content 与选框等底图+切片齐了原子接管；
 * - 绝不用矢量 layerNode/layerIcon 自绘替代。
 */
export function resolveDragPlan({
  active,
  currentFrameUri,
  currentKey,
  baseKey,
  baseUri,
  spriteKey,
  spriteUri,
}) {
  if (!active) {
    return {
      uri: currentFrameUri || null,
      surface: currentFrameUri ? 'engine-current' : 'waiting',
      sprite: null,
      waiting: false,
      provider: currentFrameUri ? 'engine-current' : 'waiting',
    };
  }
  const baseReady = Boolean(baseUri && baseKey === currentKey);
  const spriteReady = Boolean(spriteUri && spriteKey === currentKey);
  if (baseReady && spriteReady) {
    return {
      uri: baseUri,
      surface: 'engine-drag-base',
      sprite: spriteUri,
      waiting: false,
      provider: 'engine-drag-slice',
    };
  }
  return {
    uri: currentFrameUri || null,
    surface: currentFrameUri ? 'engine-current' : 'waiting',
    sprite: null,
    waiting: true,
    provider: 'waiting-drag-slice',
  };
}

export function putFrameCache(cache, key, value, limit = 24) {
  if (!cache || typeof cache.set !== 'function') return;
  cache.set(key, value);
  while (cache.size > limit) {
    const first = cache.keys().next();
    if (first.done) break;
    cache.delete(first.value);
  }
}

/**
 * FX-2762（第 4 轮）：画面交接身份校验。
 * 只有请求身份（key + scopeKey）与当前目标完全一致的帧，才允许解除只读/接管交互；
 * 旧帧只能配旧帧身份，绝不把旧帧标成新 key。
 */
export function frameIdentityMatches(frame, target) {
  if (!frame || !frame.uri || !target) return false;
  const frameKey = String(frame.key ?? '');
  const targetKey = String(target.key ?? '');
  const frameScope = String(frame.scopeKey ?? '');
  const targetScope = String(target.scopeKey ?? '');
  if (!frameKey || frameKey !== targetKey) return false;
  if (targetScope && frameScope !== targetScope) return false;
  return true;
}

/**
 * FX-2762：编辑器舞台的画面交接决定（亮/息屏切换、步骤切换、改样式共用）。
 * - exact 当前帧就绪：立刻接管，允许交互；
 * - 同 scope 上一张完整帧：保留画面直到新帧解码完成（非空窗），短暂只读；
 * - 跨模式（亮↔息屏）上一张完整帧：允许保留作只读过渡，避免整块灰屏；禁止在旧画面上操作新图层；
 * - 没有任何完整帧：才进入等待态（才允许显示 previewWaiting 兜底）。
 */
export function resolveStageFrameHandoff({
  key,
  scopeKey,
  exactUri,
  sameScopeFrame = null,
  otherModeFrame = null,
  allowReadOnlyHandoff = true,
}) {
  const targetKey = String(key ?? '');
  const targetScope = String(scopeKey ?? '');
  if (exactUri) {
    return {
      uri: exactUri,
      key: targetKey,
      scopeKey: targetScope,
      exact: true,
      readOnly: false,
      waiting: false,
      updating: false,
      provider: 'engine-current',
      frame: null,
    };
  }
  const same = sameScopeFrame && sameScopeFrame.uri ? sameScopeFrame : null;
  if (same) {
    return {
      uri: same.uri,
      key: String(same.key ?? ''),
      scopeKey: String(same.scopeKey ?? targetScope),
      exact: false,
      readOnly: true,
      waiting: false,
      updating: true,
      provider: 'engine-last-same-scope-readonly',
      frame: same,
    };
  }
  const other = allowReadOnlyHandoff && otherModeFrame && otherModeFrame.uri ? otherModeFrame : null;
  if (other) {
    return {
      uri: other.uri,
      key: String(other.key ?? ''),
      scopeKey: String(other.scopeKey ?? ''),
      exact: false,
      readOnly: true,
      waiting: false,
      updating: true,
      provider: 'engine-last-other-mode-readonly',
      frame: other,
    };
  }
  return {
    uri: null,
    key: targetKey,
    scopeKey: targetScope,
    exact: false,
    readOnly: false,
    waiting: true,
    updating: false,
    provider: 'waiting',
    frame: null,
  };
}

/** FX-2762：按真实内存成本估算一张预览帧（data URL 的 base64 按 3/4 字节 + 几何元数据）。 */
export function previewFrameByteCost(value) {
  if (!value) return 0;
  const uri = typeof value === 'string' ? value : String(value.uri ?? '');
  let bytes = 0;
  if (/^data:/i.test(uri)) {
    const comma = uri.indexOf(',');
    const body = comma >= 0 ? uri.length - comma - 1 : uri.length;
    bytes += Math.ceil(body * 0.75);
  } else if (uri) {
    bytes += 192 * 1024;
  }
  const rects = value && typeof value === 'object' && Array.isArray(value.paintRects) ? value.paintRects.length : 0;
  bytes += rects * 96;
  return bytes;
}

/**
 * FX-2762：有界 LRU/内存预算缓存淘汰。Map 的插入顺序即最近使用顺序（命中方先 touch 再 set）。
 * 按实际帧字节成本淘汰最旧条目，而不只是数条数；即使单帧超预算也保留最新一帧，避免必然灰屏。
 */
export function trimFrameCache(cache, {limit = 32, maxBytes = 64 * 1024 * 1024} = {}) {
  if (!cache || typeof cache.keys !== 'function') return {size: 0, bytes: 0, evicted: 0};
  const byteLimit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Number(maxBytes) : 64 * 1024 * 1024;
  const itemLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 32;
  let total = 0;
  const costs = new Map();
  for (const [key, value] of cache.entries()) {
    const cost = previewFrameByteCost(value);
    costs.set(key, cost);
    total += cost;
  }
  let evicted = 0;
  while (cache.size > itemLimit || (total > byteLimit && cache.size > 1)) {
    const first = cache.keys().next();
    if (first.done) break;
    const key = first.value;
    const cost = costs.get(key) ?? previewFrameByteCost(cache.get(key));
    cache.delete(key);
    costs.delete(key);
    total = Math.max(0, total - cost);
    evicted += 1;
  }
  return {size: cache.size, bytes: total, evicted};
}

/** FX-2762：让缓存命中变成 LRU（把 key 移到 Map 末尾）。 */
export function touchFrameCache(cache, key) {
  if (!cache || typeof cache.get !== 'function' || typeof cache.delete !== 'function') return;
  if (!cache.has(key)) return;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
}