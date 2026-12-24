/**
 * 引力表盘编辑器 · 拖动切片合成与快照元数据（第二轮 FX-2751）
 *
 * 这里只做纯数据推导，不碰 React / 引擎：
 *  - 底图 / 切片 / 上层都从同一份不可变设计快照派生，数组长度、顺序、component id 与 z 全部保留；
 *  - 只切换 visible，不 filter 数组、不重新排版、不重新分配默认坐标；
 *  - 切片元数据冻结在渲染请求发起时，后续 layer 属性变化不会反向补造旧切片的几何。
 */
import {componentBelongsToLayer} from './designFromEditor.mjs';
import {boxSizeOfLayer} from './SimpleHit.mjs';
import {geometryAliasesOfLayer} from './CanvasGeometry.mjs';

export const DRAG_PART = Object.freeze({
  FULL: 'full',
  UNDER: 'under',
  SLICE: 'slice',
  OVER: 'over',
  EXCLUDE: 'exclude',
  ONLY: 'only',
});

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function layerIdOf(item) {
  return String(item?.id ?? item?.layerId ?? '');
}

export function componentBelongsToDragLayer(component, layerId) {
  const id = String(layerId || '');
  if (!id || !component) return false;
  if (String(component?.sourceLayerId || '') === id) return true;
  if (componentBelongsToLayer(String(component?.id || ''), id)) return true;
  return String(component?.id || '') === id;
}

function componentIsForeground(component) {
  if (!component || component.type !== 'image') return false;
  return String(component?.binding?.layer || '') === 'foreground' || component?.style?.foreground === true;
}

function isBackgroundImageComponent(component) {
  if (!component || component.type !== 'image') return false;
  /* R3：`style.foreground=true` 是前景标记，不是背景；旧代码把 foreground 也归进背景 rank=-1，
     拖动合成时前景图被压到动态层下面，松手又弹回，造成遮挡顺序跳变。
     与引擎 DesignRender.orderComponentsForPaint 一致：只有 binding.layer==='background' 才是背景。 */
  if (componentIsForeground(component)) return false;
  return String(component?.binding?.layer || '') === 'background';
}

/** 与引擎 `orderComponentsForPaint` 完全一致排序：背景图最先，其次 z，其次数组顺序。 */
export function orderDragComponents(components) {
  return (Array.isArray(components) ? components : [])
    .map((component, index) => ({
      component,
      index,
      z: Number.isFinite(component?.z) ? component.z : 0,
    }))
    .sort((a, b) => {
      const rank = (item) => (isBackgroundImageComponent(item.component) ? -1 : 0);
      return rank(a) - rank(b) || a.z - b.z || a.index - b.index;
    });
}

/** 计算选中层在绘制序列里覆盖的区间；派生组件（日期拆分等）全部算同一层。 */
export function selectedPaintSpan(design, layerId) {
  const components = Array.isArray(design?.components) ? design.components : [];
  const ordered = orderDragComponents(components);
  const selected = new Set();
  ordered.forEach((item, position) => {
    if (componentBelongsToDragLayer(item.component, layerId)) selected.add(position);
  });
  if (!selected.size) return null;
  let min = Infinity;
  let max = -1;
  for (const position of selected) {
    if (position < min) min = position;
    if (position > max) max = position;
  }
  return {orderedLength: ordered.length, positions: Array.from(selected), min, max};
}

function visibleForPart(item, part, selected, position, min, max) {
  const originallyVisible = item?.visible !== false;
  if (!originallyVisible) return false;
  if (part === DRAG_PART.FULL) return true;
  if (part === DRAG_PART.EXCLUDE) return !selected;
  if (part === DRAG_PART.ONLY) return selected;
  if (part === DRAG_PART.SLICE) return selected;
  if (part === DRAG_PART.UNDER) return !selected && position < min;
  if (part === DRAG_PART.OVER) return !selected && position > max;
  return true;
}

function mapVisibility(components, layerId, part) {
  const list = Array.isArray(components) ? components : [];
  if (!list.length) return list;
  const ordered = orderDragComponents(list);
  const selected = new Set();
  let min = Infinity;
  let max = -1;
  ordered.forEach((item, position) => {
    if (componentBelongsToDragLayer(item.component, layerId)) {
      selected.add(position);
      if (position < min) min = position;
      if (position > max) max = position;
    }
  });
  const infoByIdentity = new Map();
  ordered.forEach((item, position) => {
    infoByIdentity.set(item.component, {
      selected: selected.has(position),
      position,
      min,
      max,
    });
  });
  return list.map((component) => {
    if (!isRecord(component)) return component;
    const info = infoByIdentity.get(component);
    if (!info) return component;
    const visible = visibleForPart(component, part, info.selected, info.position, info.min, info.max);
    if (visible === (component.visible !== false)) return component;
    return {...component, visible};
  });
}

function mapSpecialArray(list, layerId, part) {
  if (!Array.isArray(list)) return list;
  const selectedHere = list.map(item => componentBelongsToDragLayer(item, layerId));
  const anySelected = selectedHere.some(Boolean);
  return list.map((item, index) => {
    if (!isRecord(item)) return item;
    const belongs = selectedHere[index];
    let visible;
    if (part === DRAG_PART.FULL) visible = item.visible !== false;
    else if (part === DRAG_PART.ONLY || part === DRAG_PART.SLICE) visible = belongs && item.visible !== false;
    else if (part === DRAG_PART.EXCLUDE) visible = !belongs && item.visible !== false;
    else if (part === DRAG_PART.UNDER) visible = (anySelected ? !belongs : true) && item.visible !== false;
    else if (part === DRAG_PART.OVER) visible = false; /* 特殊数组没有层序信息，无法可靠判断是否位于选中层之上，宁可不叠在上层以免遮挡/重复 */
    else visible = item.visible !== false;
    if (visible === (item.visible !== false)) return item;
    return {...item, visible};
  });
}

function transparentBackgroundOf(design) {
  return {
    color: '#00000000',
    opacity: 0,
    imageId: null,
    gradient: null,
    ...(design?.background && typeof design.background === 'object' ? {zoom: design.background.zoom ?? 1, offsetX: 0, offsetY: 0} : null),
  };
}

/**
 * 从完整设计派生某一合成部分。保留全部数组长度/顺序/索引；只切 visible。
 * transparent=true 用于活动切片与上层透明图层；底图保持原背景。
 */
export function designWithLayerPart(design, layerId, part, options = {}) {
  if (!isRecord(design)) return design;
  const id = String(layerId || '');
  const components = mapVisibility(design.components, id, part);
  const next = {
    ...design,
    components,
  };
  if (design.modeOverrides?.aod) {
    next.modeOverrides = {
      ...design.modeOverrides,
      aod: {
        ...design.modeOverrides.aod,
        components: mapVisibility(design.modeOverrides.aod.components, id, part),
      },
    };
  }
  for (const key of ['sprites', 'backgroundElements', 'nativeData']) {
    if (Array.isArray(design[key])) next[key] = mapSpecialArray(design[key], id, part);
  }
  if (options.transparent) {
    next.background = transparentBackgroundOf(design);
    next.modeOverrides = undefined;
  }
  return next;
}

/** 判断选中层之上是否还有可见组件（决定是否需要 over 透明层）。 */
export function hasVisibleComponentsAbove(design, layerId) {
  const span = selectedPaintSpan(design, layerId);
  const components = Array.isArray(design?.components) ? design.components : [];
  if (!span) return false;
  const ordered = orderDragComponents(components);
  if (span.max >= ordered.length - 1) return false;
  return ordered.slice(span.max + 1).some((item) => item.component?.visible !== false);
}

/** 生成拖动合成所需的四个设计变体（full 由调用方保留原始 payload）。 */
export function dragLayerDesignParts(design, layerId) {
  const span = selectedPaintSpan(design, layerId);
  if (!span) return null;
  return {
    under: designWithLayerPart(design, layerId, DRAG_PART.UNDER, {transparent: false}),
    slice: designWithLayerPart(design, layerId, DRAG_PART.SLICE, {transparent: true}),
    over: hasVisibleComponentsAbove(design, layerId)
      ? designWithLayerPart(design, layerId, DRAG_PART.OVER, {transparent: true})
      : null,
  };
}

/* FX-2760：设计稿里常带整段 base64（背景/图标/字体包），每次拖动都 JSON.stringify 整份设计
   会把主线程拖进几十 ms 的 GC/序列化。大资源内容由 resourceDigest 单独做精确校验，
   这里只保留一个轻量标记（类型+长度+前缀）参与结构指纹，并对同一设计对象做 WeakMap 记忆。 */
const HEAVY_ASSET_KEYS = new Set([
  'backgroundImage', 'iconImage', 'iconPaint', 'imageData', 'imageUri', 'dataUrl',
  'glyph', 'raw', 'svg', 'fontData', 'fontBytes', 'sourceEntries',
]);
const FINGERPRINT_CACHE = new WeakMap();

function compactAssetForFingerprint(value) {
  if (typeof value === 'string') {
    if (value.length <= 128) return value;
    return `@asset:${value.length}:${value.slice(0, 32)}`;
  }
  if (Array.isArray(value)) return `@asset[]:${value.length}`;
  if (isRecord(value)) return `@asset{}:${Object.keys(value).length}`;
  return value;
}

/** 规范化语义指纹：忽略 updatedAt 等时间戳以及选中层自身的 x/y（纯位移可复用旧像素）。 */
export function dragDesignReuseFingerprint(design, layerId, scope = 'light') {
  const id = String(layerId || '');
  const cacheKey = `${id}\u0001${scope}\u0001${String(design?.updatedAt ?? '')}`;
  if (isRecord(design)) {
    const cached = FINGERPRINT_CACHE.get(design);
    if (cached && cached.has(cacheKey)) return cached.get(cacheKey);
  }
  const relevant = isRecord(design)
    ? (scope === 'aod' && design.aod && design.aod.mode === 'custom'
        ? {...design, layers: design.aod.layers || []}
        : design)
    : design;
  try {
    const fingerprint = JSON.stringify(relevant, (key, value) => {
      if (key === 'updatedAt' || key === 'savedAt' || key === 'modifiedAt' || key === 'revision') return undefined;
      if (HEAVY_ASSET_KEYS.has(key)) return compactAssetForFingerprint(value);
      if (isRecord(value) && layerIdOf(value) === id && 'x' in value && 'y' in value && ('kind' in value || 'w' in value || 'h' in value)) {
        const {x: _x, y: _y, ...rest} = value;
        return rest;
      }
      return value;
    });
    if (isRecord(design)) {
      let map = FINGERPRINT_CACHE.get(design);
      if (!map) {
        map = new Map();
        FINGERPRINT_CACHE.set(design, map);
      }
      if (map.size > 16) map.clear();
      map.set(cacheKey, fingerprint);
    }
    return fingerprint;
  } catch {
    return '';
  }
}

/** 拖动快照冻结元数据：几何在请求发起时锁定，后续 layer 变化不会改写。 */
export function buildDragSnapshotMeta({
  design,
  layer,
  layerId,
  scope = 'light',
  stageAod = false,
  screen,
  key,
  generation = 0,
  resourceDigest = '',
  controlPage = '',
  at = '',
  values,
}) {
  const box = boxSizeOfLayer(layer || {});
  const x = Number.isFinite(Number(layer?.x)) ? Number(layer.x) : 0.5;
  const y = Number.isFinite(Number(layer?.y)) ? Number(layer.y) : 0.5;
  const scale = Number.isFinite(Number(layer?.scale)) ? Number(layer.scale) : 1;
  const rotation = Number.isFinite(Number(layer?.rotation)) ? Number(layer.rotation) : 0;
  const fontSize = Number.isFinite(Number(layer?.fontSize)) ? Number(layer.fontSize) : 0;
  return {
    layerId: String(layerId || ''),
    scope,
    stageAod: Boolean(stageAod),
    designId: String(design?.id || ''),
    designVersion: String(design?.updatedAt || ''),
    resourceDigest: String(resourceDigest || ''),
    controlPage: String(controlPage || ''),
    at: String(at || ''),
    valuesKey: values ? JSON.stringify(values) : '',
    screen: Number(screen) || 0,
    key: String(key || ''),
    generation: Number(generation) || 0,
    layer: {x, y, w: box.w, h: box.h, scale, rotation, fontSize},
    origin: {
      x,
      y,
      w: box.w,
      h: box.h,
      scale,
      rotation,
      fontSize,
      screen: Number(screen) || 0,
    },
    reuseFingerprint: dragDesignReuseFingerprint(design, layerId, scope),
    bounds: null,
    alphaPixels: 0,
    paintedComponents: 0,
  };
}

/** 把引擎实际返回的 paintRects/alpha 统计写进冻结元数据。
 * FX-2752：优先使用渲染切片像素的真实非透明包围盒（alphaBounds，屏幕 pixels）；
 * 没有 alphaBounds 时退回 paintRects（母版坐标 / masterWidth）。两者都保留 normalized paintBounds。 */
export function withDragSliceEvidence(meta, out, screen) {
  const paintRects = Array.isArray(out?.paintRects) ? out.paintRects : [];
  const painted = paintRects.filter((rect) => rect && rect.paint);
  const screenPx = Number(screen) || 0;
  const masterWidth = Number(out?.master?.width) > 0 ? Number(out.master.width) : 800;
  const ratio = screenPx / masterWidth;
  let boundsPx = null;
  const ab = out?.alphaBounds;
  if (ab && [ab.x, ab.y, ab.w, ab.h].every((v) => Number.isFinite(Number(v))) && Number(ab.w) > 0 && Number(ab.h) > 0) {
    boundsPx = {
      x: Number(ab.x),
      y: Number(ab.y),
      w: Number(ab.w),
      h: Number(ab.h),
    };
  } else if (painted.length && screenPx > 0) {
    const bounds = painted.reduce((acc, rect) => {
      const p = rect.paint;
      const x = Number(p.x) * ratio;
      const y = Number(p.y) * ratio;
      const w = Number(p.w) * ratio;
      const h = Number(p.h) * ratio;
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return acc;
      return {
        x: Math.min(acc.x, x),
        y: Math.min(acc.y, y),
        right: Math.max(acc.right, x + w),
        bottom: Math.max(acc.bottom, y + h),
      };
    }, {x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity});
    if (Number.isFinite(bounds.x) && bounds.right > bounds.x && bounds.bottom > bounds.y) {
      boundsPx = {
        x: bounds.x,
        y: bounds.y,
        w: Math.max(0, bounds.right - bounds.x),
        h: Math.max(0, bounds.bottom - bounds.y),
      };
    }
  }
  const paintBounds = boundsPx && screenPx > 0
    ? {
        x: boundsPx.x / screenPx,
        y: boundsPx.y / screenPx,
        w: boundsPx.w / screenPx,
        h: boundsPx.h / screenPx,
      }
    : null;
  return {
    ...meta,
    bounds: boundsPx,
    paintBounds,
    alphaPixels: Number(out?.alphaPixels) || 0,
    paintedComponents: Number(out?.stats?.painted) || painted.length,
  };
}

/** FX-2752 / FX-2761：把引擎完整帧的 paintRects 按简易图层归组，得到每个图层的可见绘制边界（归一化 0~1）。
 * 父版 800 坐标直接除以 masterWidth（与渲染 screen 无关）；派生日期/数字组件用 componentBelongsToLayer 合并。
 * FX-2761：必须同时接受 layer 对象 —— 官方导入层 UI id 可能与源组件原始 id 不同，
 * 引擎 paintRects 给的是 sourceRef.id / 清洗后的 id；旧实现只比对 layer.id，导致官方层全部匹配不到 paintRect
 * 而回退设计盒（点击小时选中别处、选框偏移 200px 的直接根因之一）。 */
export function paintBoundsOfLayerFromRects(paintRects, layerOrId, masterWidth = 800) {
  const aliases = geometryAliasesOfLayer(layerOrId);
  if (!Array.isArray(paintRects) || !aliases.length) return null;
  const master = Number(masterWidth) > 0 ? Number(masterWidth) : 800;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const rect of paintRects) {
    if (!rect || !rect.paint || rect.skipped === true) continue;
    const belongs = aliases.some((alias) => componentBelongsToDragLayer(
      {id: rect.componentId, sourceLayerId: rect.sourceLayerId},
      alias,
    ));
    if (!belongs) continue;
    const p = rect.paint;
    const x = Number(p.x);
    const y = Number(p.y);
    const w = Number(p.w);
    const h = Number(p.h);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + w);
    y1 = Math.max(y1, y + h);
  }
  if (!(x1 > x0) || !(y1 > y0)) return null;
  return {
    x: x0 / master,
    y: y0 / master,
    w: (x1 - x0) / master,
    h: (y1 - y0) / master,
  };
}

/** FX-2752：整张设计稿每个图层在画布上的可见边界（固定布局盒图层保留设计编辑边界）。 */
export function visibleBoundsMapOfLayers(layers, paintRects, masterWidth = 800) {
  /** @type {Record<string, {x: number; y: number; w: number; h: number}>} */
  const out = {};
  const list = Array.isArray(layers) ? layers : [];
  for (const layer of list) {
    if (!layer || !layer.id) continue;
    /* FX-2756：隐藏图层不参与可见边界/命中，绝不能让隐藏控件槽用默认大盒抢走可见元素触摸。 */
    if (layer.visible === false) continue;
    const id = String(layer.id);
    const kind = String(layer.kind || '');
    const fixedBox = kind === 'image' || kind === 'bgImage' || kind === 'shape';
    if (fixedBox) {
      const box = boxSizeOfLayer(layer);
      const cx = Number.isFinite(Number(layer.x)) ? Math.min(1, Math.max(0, Number(layer.x))) : 0.5;
      const cy = Number.isFinite(Number(layer.y)) ? Math.min(1, Math.max(0, Number(layer.y))) : 0.5;
      out[id] = {x: cx - box.w / 2, y: cy - box.h / 2, w: box.w, h: box.h};
    } else {
      /* FX-2761：传整个 layer（含 sourceRef 原始 id 别名）而不是仅 UI id。 */
      const paint = paintBoundsOfLayerFromRects(paintRects, layer, masterWidth);
      /* FX-2756：非固定盒元素缺真实绘制边界时不回退估算大盒 —— 交给调用方暂不显示选框/热区。 */
      if (paint) out[id] = paint;
    }
  }
  return out;
}

/** 校验当前设计是否仍可复用缓存快照（除选中层 x/y 与时间戳外完全等价）。 */
export function canReuseDragSnapshot(meta, {
  design,
  layerId,
  scope = 'light',
  stageAod = false,
  screen,
  resourceDigest = '',
  controlPage = '',
  at = '',
  values,
}) {
  if (!meta || !design) return false;
  if (String(meta.layerId || '') !== String(layerId || '')) return false;
  if (meta.scope !== scope || Boolean(meta.stageAod) !== Boolean(stageAod)) return false;
  if (Number(meta.screen) !== Number(screen)) return false;
  if (String(meta.resourceDigest || '') !== String(resourceDigest || '')) return false;
  if (String(meta.controlPage || '') !== String(controlPage || '')) return false;
  if (String(meta.at || '') !== String(at || '')) return false;
  if (String(meta.valuesKey || '') !== (values ? JSON.stringify(values) : '')) return false;
  if (String(meta.designId || '') !== String(design?.id || '')) return false;
  return String(meta.reuseFingerprint || '') === dragDesignReuseFingerprint(design, layerId, scope);
}

export function isValidDragSlice(out) {
  if (!out || typeof out.dataUrl !== 'string' || !out.dataUrl.startsWith('data:image/png;base64,')) return false;
  const stats = out.stats;
  const painted = Number(stats?.painted) || 0;
  const alphaPixels = Number(out.alphaPixels) || 0;
  const hasPaintRect = Array.isArray(out.paintRects) && out.paintRects.some((rect) => rect && rect.paint);
  if (alphaPixels <= 0) return false;
  if (out.alphaBounds) {
    const ab = out.alphaBounds;
    if (![ab.x, ab.y, ab.w, ab.h].every((v) => Number.isFinite(Number(v))) || Number(ab.w) <= 0 || Number(ab.h) <= 0) return false;
  }
  return painted > 0 && hasPaintRect;
}