/* ============================================================
 * PublishedDefaultSizeMigration.mjs — FX-2688
 * ------------------------------------------------------------
 * 2026-12-21 FX-2686 把简易编辑器「新建元素」的默认字号从旧的小号
 * （时间 72 / 日期 26 / 数据与控件 36）放大到官方同量级
 * （时间 104 / 日期·星期·数据·控件 40 / 电量 28 不变），并只迁移草稿。
 * 对**已经发布出去**的 App 旧作品（R01 design.json 里只有 components，
 * 没有草稿层上的 added / simpleDefaultSizeVersion），安装链与后台批量重编
 * 必须做同一件事，否则旧作品装到手表上仍然偏小。
 *
 * 本模块只认 R01 design.json 的 components / modeOverrides.aod.components：
 *   · 只碰「简易编辑器 makeLayer 生成的时间戳 id」组件
 *     （<kind>-<13位时间戳>[-<序号>]；官方导入稿的组件 id 不是这个形状）；
 *   · 只改字号仍等于旧默认值的组件（新字号 / 用户手动改过的字号不动）；
 *   · 重排时/分/日期行与数据+图标盒，保持原来的水平中心 / 左缘 / 4px 图标间隙；
 *   · 不写 design 顶层未知键（R01 校验不允许），靠「旧字号已不再命中」保持幂等。
 * ============================================================ */

export const SIMPLE_DEFAULT_SIZE_VERSION = 2;
export const UPDATE_EDITOR_TO_MASTER = 800 / 466;
export const PUBLISHED_NEW_SIZES = Object.freeze({
  time: 104,
  hours: 104,
  minutes: 104,
  seconds: 104,
  date: 40,
  weekday: 40,
  steps: 40,
  calories: 40,
  heart: 40,
  slot: 40,
});
export const PUBLISHED_LEGACY_SIZES = Object.freeze({
  time: [72, 56],
  hours: [72, 56],
  minutes: [72, 56],
  seconds: [72, 56],
  date: [26, 22, 20],
  weekday: [26, 24, 22, 20],
  steps: [36, 20, 18],
  calories: [36, 20, 18],
  heart: [36, 20, 18],
  slot: [36, 20, 18],
});

const MASTER = 800;
const EDITOR_CANVAS_PX = 466;
const CANVAS_TO_MASTER = MASTER / EDITOR_CANVAS_PX;
/* 普通添加层 `<kind>-<13位时间戳>-<序号>`；旧组合日期在发布时会被拆成 `<id>-month/day/weekday/litN`。 */
const SIMPLE_COMPONENT_ID_RE = /^[A-Za-z][A-Za-z0-9]*-\d{13}-\d+(?:-(?:month|day|weekday|lit\d+))?$/;
const DATE_PART_KINDS = new Set(['date', 'weekday']);
const METRIC_SPLIT_KINDS = new Set(['steps', 'heart', 'calories', 'slot']);
const TIME_KINDS = new Set(['time', 'hours', 'minutes', 'seconds']);

const round3 = (v) => Math.round(Number(v) * 1000) / 1000;
const editorToMaster = (v) => round3(Number(v) * CANVAS_TO_MASTER);

function inList(value, list) {
  return list.some((item) => Math.abs(Number(value) - editorToMaster(item)) <= 0.12);
}

function editorKindOf(component) {
  if (!component || typeof component !== 'object') return '';
  const type = String(component.type || '');
  const binding = component.binding && typeof component.binding === 'object' ? component.binding : {};
  if (type === 'time') {
    const part = String(binding.part || '');
    if (part === 'hours' || part === 'minutes' || part === 'seconds') return part;
    return 'time';
  }
  if (type === 'date') return String(binding.part || '') === 'weekday' ? 'weekday' : 'date';
  if (type === 'number') {
    const metric = String(binding.metric || '');
    if (metric === 'complication') return 'slot';
    if (metric === 'steps' || metric === 'calories') return metric;
    return '';
  }
  if (type === 'heartRate') return 'heart';
  if (type === 'text') {
    const text = String(binding.content || '').trim();
    if (text === ':') return 'text:colon';
    if (text === '/') return 'text:slash';
  }
  return '';
}

function isSimplePublishedComponent(component) {
  if (!component || typeof component !== 'object') return false;
  const id = String(component.id || '');
  if (!SIMPLE_COMPONENT_ID_RE.test(id)) return false;
  if (component.sourceRef) return false;
  return true;
}

function newEditorSizeOf(component) {
  const kind = editorKindOf(component);
  if (kind === 'text:colon') return 104;
  if (kind === 'text:slash') return 40;
  return PUBLISHED_NEW_SIZES[kind] || 0;
}

function legacySizesOf(component) {
  const kind = editorKindOf(component);
  if (kind === 'text:colon') return [72, 56];
  if (kind === 'text:slash') return [26, 22, 20];
  return PUBLISHED_LEGACY_SIZES[kind] || null;
}

/** 拆分后的默认数据盒（归一化 0~1）：与 createDesign.splitMetricDataBox 同一算式。 */
function splitMetricDataBox(kind, editorFontSize) {
  const fs = Math.max(8, Number(editorFontSize) || 36);
  const digits = kind === 'heart' ? 3 : kind === 'battery' ? 2.5 : 4;
  return {
    w: Math.max(0.05, Math.min(0.9, (digits * 0.62 * fs) / EDITOR_CANVAS_PX)),
    h: Math.max(0.05, Math.min(0.5, (fs * 1.3) / EDITOR_CANVAS_PX)),
  };
}

function splitMetricIconBox(kind, editorFontSize) {
  if (kind === 'battery') return {w: 0.075, h: 0.0375};
  const fs = Math.max(8, Number(editorFontSize) || 36);
  const side = Math.max(0.04, Math.min(0.5, (fs * 1.08) / EDITOR_CANVAS_PX));
  return {w: side, h: side};
}

function layoutDateRow(layers, ids, centerX, preserveY) {
  const isPart = (l) => ids.has(l.id)
    && ((l.kind === 'date') || l.kind === 'weekday' || (l.kind === 'text' && l.text === '/'));
  const parts = layers.filter(isPart).map((l) => ({...l}));
  if (!parts.length) return layers;
  const sorted = parts.slice().sort((a, b) => {
    if (Math.abs((a.x || 0) - (b.x || 0)) > 1e-6) return (a.x || 0) - (b.x || 0);
    const order = (l) => (l.kind === 'text' ? 1 : l.kind === 'date' && l.datePart === 'month' ? 0 : l.kind === 'date' ? 2 : 3);
    return order(a) - order(b);
  });
  const emOf = (l) => (l.kind === 'text' ? 0.42 : l.kind === 'weekday' ? 2.15 : 1.32);
  const widthOf = (l) => Math.max(4, emOf(l) * (Number(l.fontSize) || 26));
  const heightOf = (l) => Math.max(8, (Number(l.fontSize) || 26) * 1.3);
  const hasMonthDay = sorted.some((l) => l.kind === 'date');
  const gapBefore = (l) => (hasMonthDay && l.kind === 'weekday' ? 0.35 * (Number(l.fontSize) || 26) : 0);
  let total = 0;
  sorted.forEach((l, i) => { total += (i > 0 ? gapBefore(l) : 0) + widthOf(l); });
  const maxTotal = EDITOR_CANVAS_PX * 0.9;
  if (total > maxTotal) {
    const k = maxTotal / total;
    sorted.forEach((l) => { l.fontSize = Math.max(12, Math.round((Number(l.fontSize) || 26) * k)); });
    total = 0;
    sorted.forEach((l, i) => { total += (i > 0 ? gapBefore(l) : 0) + widthOf(l); });
  }
  let cursor = centerX * EDITOR_CANVAS_PX - total / 2;
  const placed = new Map();
  sorted.forEach((l, i) => {
    if (i > 0) cursor += gapBefore(l);
    const w = widthOf(l);
    const h = heightOf(l);
    placed.set(l.id, {
      x: (cursor + w / 2) / EDITOR_CANVAS_PX,
      y: preserveY ? (Number(l.y) || 0.44) : 0.44,
      w: w / EDITOR_CANVAS_PX,
      h: h / EDITOR_CANVAS_PX,
      fontSize: Number(l.fontSize) || 26,
    });
    cursor += w;
  });
  return layers.map((l) => (placed.has(l.id) ? {...l, ...placed.get(l.id)} : l));
}

function layoutTimeRow(layers, ids, rowCenterX, preserveY, syncFont) {
  const isPart = (l) => ids.has(l.id)
    && (l.kind === 'hours' || l.kind === 'minutes' || l.kind === 'seconds' || (l.kind === 'text' && l.text === ':'));
  const parts = layers.filter(isPart);
  if (!parts.some((l) => l.kind === 'hours') || !parts.some((l) => l.kind === 'minutes')) return layers;
  let sorted = parts.slice().sort((a, b) => (a.x || 0) - (b.x || 0));
  const big = sorted.find((l) => l.kind === 'hours');
  const hoursSize = Math.max(8, Number(big?.fontSize) || 72);
  if (syncFont) {
    sorted = sorted.map((l) => ({
      ...l,
      fontSize: hoursSize,
      color: big?.color ?? l.color,
      ...(l.kind === 'text' ? null : {fontWeight: big?.fontWeight}),
    }));
  }
  const widthOf = (l) => (l.kind === 'text'
    ? Math.max(8, (Number(l.fontSize) || hoursSize) * 0.34)
    : Math.max(20, 2 * (Number(l.fontSize) || hoursSize) * 0.58));
  const hasColon = sorted.some((l) => l.kind === 'text');
  const gap = hasColon ? 2 : 10;
  const totalOf = (list) => list.reduce((n, l) => n + widthOf(l), 0) + gap * Math.max(0, list.length - 1);
  let total = totalOf(sorted);
  const maxTotal = EDITOR_CANVAS_PX * 0.86;
  if (total > maxTotal) {
    const k = maxTotal / total;
    sorted = sorted.map((l) => ({...l, fontSize: Math.max(24, Math.round((Number(l.fontSize) || hoursSize) * k))}));
    total = totalOf(sorted);
  }
  let cursor = rowCenterX * EDITOR_CANVAS_PX - total / 2;
  const placed = new Map();
  for (const layer of sorted) {
    const w = widthOf(layer);
    placed.set(layer.id, {
      x: (cursor + w / 2) / EDITOR_CANVAS_PX,
      y: preserveY ? (Number(layer.y) || 0.44) : 0.44,
      w: w / EDITOR_CANVAS_PX,
      h: Number(layer.h) || 0.12,
      fontSize: Number(layer.fontSize) || hoursSize,
    });
    cursor += w + gap;
  }
  return layers.map((l) => (placed.has(l.id) ? {...l, ...placed.get(l.id)} : l));
}

function componentToLayer(component) {
  const box = component.box && typeof component.box === 'object' ? component.box : {};
  const style = component.style && typeof component.style === 'object' ? component.style : {};
  const binding = component.binding && typeof component.binding === 'object' ? component.binding : {};
  const editorKind = editorKindOf(component);
  const kind = editorKind === 'text:colon' || editorKind === 'text:slash' ? 'text' : editorKind;
  const w = Number(box.w) > 0 ? Number(box.w) / MASTER : 0.3;
  const h = Number(box.h) > 0 ? Number(box.h) / MASTER : 0.12;
  return {
    id: String(component.id || ''),
    kind,
    text: kind === 'text' ? String(binding.content || '') : undefined,
    datePart: kind === 'date' ? String(binding.part || '') : undefined,
    iconOnly: binding.iconOnly === true,
    x: (Number(box.x) || 0) / MASTER + w / 2,
    y: (Number(box.y) || 0) / MASTER + h / 2,
    w,
    h,
    fontSize: Number(style.fontSize) / CANVAS_TO_MASTER,
    color: style.color,
    fontWeight: style.fontWeight,
  };
}

function writeLayerToComponent(component, layer) {
  const box = component.box && typeof component.box === 'object' ? component.box : {};
  const style = component.style && typeof component.style === 'object' ? component.style : {};
  const w = Number(layer.w) > 0 ? Number(layer.w) : 0.3;
  const h = Number(layer.h) > 0 ? Number(layer.h) : 0.12;
  return {
    ...component,
    box: {
      ...box,
      x: round3((Number(layer.x) - w / 2) * MASTER),
      y: round3((Number(layer.y) - h / 2) * MASTER),
      w: round3(w * MASTER),
      h: round3(h * MASTER),
    },
    style: {
      ...style,
      fontSize: editorToMaster(layer.fontSize),
    },
  };
}

function migrateList(components) {
  if (!Array.isArray(components) || !components.length) return {components, changed: false};
  const migrated = new Set();
  const replaced = components.map((component) => {
    if (!isSimplePublishedComponent(component)) return component;
    const legacy = legacySizesOf(component);
    if (!legacy) return component;
    const style = component.style && typeof component.style === 'object' ? component.style : {};
    if (!inList(style.fontSize, legacy)) return component;
    const newSize = newEditorSizeOf(component);
    if (!newSize) return component;
    if (component.id) migrated.add(String(component.id));
    return {
      ...component,
      style: {...style, fontSize: editorToMaster(newSize)},
    };
  });
  if (!migrated.size) return {components, changed: false};

  let layers = replaced.map(componentToLayer);
  const oldById = new Map(components.map((c) => [String(c?.id || ''), c]));

  /* 1) 日期行（只看被迁移并拆开过的日期部件；保留原行中心与各自 y）。 */
  const dateIds = new Set([...migrated].filter((id) => {
    const c = replaced.find((x) => String(x?.id || '') === id);
    const k = editorKindOf(c);
    return DATE_PART_KINDS.has(k) || k === 'text:slash';
  }));
  if (dateIds.size) {
    let minLeft = Infinity;
    let maxRight = -Infinity;
    for (const id of dateIds) {
      const old = oldById.get(id);
      if (!old) continue;
      const box = old.box && typeof old.box === 'object' ? old.box : {};
      const w = Number(box.w) > 0 ? Number(box.w) / MASTER : 0.12;
      const x = (Number(box.x) || 0) / MASTER + w / 2;
      minLeft = Math.min(minLeft, x - w / 2);
      maxRight = Math.max(maxRight, x + w / 2);
    }
    const centerX = Number.isFinite(minLeft) && Number.isFinite(maxRight) ? (minLeft + maxRight) / 2 : 0.5;
    layers = layoutDateRow(layers, dateIds, centerX, true);
  }

  /* 2) 时间行：只在真的迁移了时/分/秒/冒号时重排；保留原来的水平中心与自定义字号差异。 */
  const timeIds = new Set([...migrated].filter((id) => {
    const c = replaced.find((x) => String(x?.id || '') === id);
    const k = editorKindOf(c);
    return TIME_KINDS.has(k) || k === 'text:colon';
  }));
  if (timeIds.size) {
    const oldParts = [];
    for (const id of timeIds) {
      const old = oldById.get(id);
      if (!old) continue;
      const box = old.box && typeof old.box === 'object' ? old.box : {};
      const fs = Number(old.style?.fontSize) / CANVAS_TO_MASTER || 72;
      const wEditor = old.type === 'text'
        ? Math.max(8, fs * 0.34)
        : Math.max(20, 2 * fs * 0.58);
      const x = ((Number(box.x) || 0) + (Number(box.w) || 0) / 2) / MASTER;
      oldParts.push({x, w: wEditor / EDITOR_CANVAS_PX});
    }
    let centerX = 0.5;
    if (oldParts.length) {
      const minLeft = Math.min(...oldParts.map((p) => p.x - p.w / 2));
      const maxRight = Math.max(...oldParts.map((p) => p.x + p.w / 2));
      centerX = (minLeft + maxRight) / 2;
    }
    layers = layoutTimeRow(layers, timeIds, centerX, true, false);
  }

  /* 3) 数据层 + 独立图标层：盒宽随字号放大，保持左缘与 4 母版 px 图标间隙。 */
  for (const kind of METRIC_SPLIT_KINDS) {
    const dataLayer = layers.find((l) => l.kind === kind && !l.iconOnly && migrated.has(l.id));
    if (!dataLayer) continue;
    const oldData = oldById.get(dataLayer.id);
    const oldBox = oldData?.box && typeof oldData.box === 'object' ? oldData.box : {};
    const newBox = splitMetricDataBox(kind, dataLayer.fontSize);
    const oldW = Number(oldBox.w) > 0 ? Number(oldBox.w) / MASTER : 0;
    const oldH = Number(oldBox.h) > 0 ? Number(oldBox.h) / MASTER : 0;
    const dataX = oldW > 0 ? dataLayer.x + (newBox.w - oldW) / 2 : dataLayer.x;
    dataLayer.w = newBox.w;
    dataLayer.h = oldH > 0 ? Math.max(newBox.h, oldH) : newBox.h;
    dataLayer.x = dataX;

    const iconLayer = layers.find((l) => l.kind === kind && l.iconOnly);
    if (iconLayer && migrated.has(iconLayer.id)) {
      const oldIcon = oldById.get(iconLayer.id);
      const oldIconBox = oldIcon?.box && typeof oldIcon.box === 'object' ? oldIcon.box : {};
      const iconBox = splitMetricIconBox(kind, iconLayer.fontSize);
      const oldIW = Number(oldIconBox.w) > 0 ? Number(oldIconBox.w) / MASTER : 0;
      const side = iconBox.w;
      const sideSign = iconLayer.x <= dataLayer.x ? -1 : 1;
      const iconX = oldIW > 0 ? iconLayer.x + sideSign * (side - oldIW) / 2 : iconLayer.x;
      iconLayer.w = side;
      iconLayer.h = iconBox.h;
      iconLayer.x = iconX;
    }
  }

  const layerById = new Map(layers.map((l) => [l.id, l]));
  let changed = false;
  const out = replaced.map((component) => {
    const id = String(component?.id || '');
    if (!migrated.has(id)) return component;
    const layer = layerById.get(id);
    if (!layer) return component;
    const next = writeLayerToComponent(component, layer);
    changed = true;
    return next;
  });
  return {components: out, changed};
}

/**
 * 把已发布 R01 design.json 里仍是旧默认字号的简易组件迁到新默认字号并重排。
 * @param {object} design
 * @returns {{design: object, changed: boolean}}
 */
export function migratePublishedDesignDefaultSizes(design) {
  if (!design || typeof design !== 'object') return {design, changed: false};
  if (Number(design.simpleDefaultSizeVersion) >= SIMPLE_DEFAULT_SIZE_VERSION) {
    return {design, changed: false};
  }
  const clone = JSON.parse(JSON.stringify(design));
  const main = migrateList(clone.components);
  let aodChanged = false;
  if (Array.isArray(clone.modeOverrides?.aod?.components)) {
    const res = migrateList(clone.modeOverrides.aod.components);
    if (res.changed) {
      aodChanged = true;
      clone.modeOverrides = {
        ...clone.modeOverrides,
        aod: {...clone.modeOverrides.aod, components: res.components},
      };
    }
  }
  if (!main.changed && !aodChanged) return {design, changed: false};
  if (main.changed) clone.components = main.components;
  return {design: clone, changed: true};
}

/** 批量重编/预览用：只判断是否需要迁移，不改入参。 */
export function publishDesignNeedsSizeMigration(design) {
  return migratePublishedDesignDefaultSizes(design).changed;
}
