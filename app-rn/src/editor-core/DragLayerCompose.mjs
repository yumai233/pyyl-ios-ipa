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

function isBackgroundImageComponent(component) {
  if (!component || component.type !== 'image') return false;
  return String(component?.binding?.layer || '') === 'background' || component?.style?.foreground === true;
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
  if (!span || span.max >= components.length - 1) return false;
  const ordered = orderDragComponents(components);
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

/** 规范化语义指纹：忽略 updatedAt 等时间戳以及选中层自身的 x/y（纯位移可复用旧像素）。 */
export function dragDesignReuseFingerprint(design, layerId, scope = 'light') {
  const id = String(layerId || '');
  const relevant = isRecord(design)
    ? (scope === 'aod' && design.aod && design.aod.mode === 'custom'
        ? {...design, layers: design.aod.layers || []}
        : design)
    : design;
  try {
    return JSON.stringify(relevant, (key, value) => {
      if (key === 'updatedAt' || key === 'savedAt' || key === 'modifiedAt' || key === 'revision') return undefined;
      if (isRecord(value) && layerIdOf(value) === id && 'x' in value && 'y' in value && ('kind' in value || 'w' in value || 'h' in value)) {
        const {x: _x, y: _y, ...rest} = value;
        return rest;
      }
      return value;
    });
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

/** 把引擎实际返回的 paintRects/alpha 统计写进冻结元数据。 */
export function withDragSliceEvidence(meta, out, screen) {
  const paintRects = Array.isArray(out?.paintRects) ? out.paintRects : [];
  const painted = paintRects.filter((rect) => rect && rect.paint);
  const master = 800;
  const ratio = (Number(screen) || 0) / master;
  const bounds = painted.length
    ? painted.reduce((acc, rect) => {
        const p = rect.paint;
        const x = Number(p.x) * ratio;
        const y = Number(p.y) * ratio;
        const w = Number(p.w) * ratio;
        const h = Number(p.h) * ratio;
        return {
          x: Math.min(acc.x, x),
          y: Math.min(acc.y, y),
          right: Math.max(acc.right, x + w),
          bottom: Math.max(acc.bottom, y + h),
        };
      }, {x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity})
    : null;
  const paintBounds = bounds
    ? {
        x: bounds.x,
        y: bounds.y,
        w: Math.max(0, bounds.right - bounds.x),
        h: Math.max(0, bounds.bottom - bounds.y),
      }
    : null;
  return {
    ...meta,
    bounds: paintBounds,
    alphaPixels: Number(out?.alphaPixels) || 0,
    paintedComponents: Number(out?.stats?.painted) || painted.length,
  };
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
  return painted > 0 && alphaPixels > 0 && hasPaintRect;
}