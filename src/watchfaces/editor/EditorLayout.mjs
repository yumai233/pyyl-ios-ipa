/* ============================================================
   FX-88：对齐/分布/编组 —— 1:1 移植 CorosLink watchfaceEditorLayout.ts
   ------------------------------------------------------------
   原文件：CorosLink/src/watchfaces/watchfaceEditorLayout.ts（204 行）
   · unionWatchfaceBounds：多选包围盒
   · alignWatchfaceItems：6 向对齐（left/center-x/right/top/center-y/bottom）
   · distributeWatchfaceItems：水平/垂直等距分布（≥3 项才生效）
   · 编组：normalize / editorGroupForLayer / expandWatchfaceGroupSelection /
     watchfaceSelectionUnits —— **选择永不含半个组**（选一个成员即整组）
   · stableGroupId：FNV-1a 哈希，旧数据（linkedLayerGroups 字符串数组）升级为带 id 的对象
   ============================================================ */

export function unionWatchfaceBounds(bounds) {
  if (bounds.length === 0) return null;
  return bounds.slice(1).reduce(
    (result, box) => ({
      x0: Math.min(result.x0, box.x0),
      y0: Math.min(result.y0, box.y0),
      x1: Math.max(result.x1, box.x1),
      y1: Math.max(result.y1, box.y1),
    }),
    { ...bounds[0] }
  );
}

export function alignWatchfaceItems(items, alignment, reference) {
  const target = reference ?? unionWatchfaceBounds(items.map((item) => item.bounds));
  if (!target) return {};
  return Object.fromEntries(items.map((item) => {
    const box = item.bounds;
    let dx = 0;
    let dy = 0;
    if (alignment === "left") dx = target.x0 - box.x0;
    if (alignment === "center-x") dx = (target.x0 + target.x1 - box.x0 - box.x1) / 2;
    if (alignment === "right") dx = target.x1 - box.x1;
    if (alignment === "top") dy = target.y0 - box.y0;
    if (alignment === "center-y") dy = (target.y0 + target.y1 - box.y0 - box.y1) / 2;
    if (alignment === "bottom") dy = target.y1 - box.y1;
    return [item.id, { dx, dy }];
  }));
}

export function distributeWatchfaceItems(items, direction) {
  if (items.length < 3) return {};
  const horizontal = direction === "horizontal";
  const sorted = [...items].sort((left, right) => {
    const leftCenter = horizontal
      ? (left.bounds.x0 + left.bounds.x1) / 2
      : (left.bounds.y0 + left.bounds.y1) / 2;
    const rightCenter = horizontal
      ? (right.bounds.x0 + right.bounds.x1) / 2
      : (right.bounds.y0 + right.bounds.y1) / 2;
    return leftCenter - rightCenter;
  });
  const first = sorted[0].bounds;
  const last = sorted.at(-1).bounds;
  const spanStart = horizontal ? first.x0 : first.y0;
  const spanEnd = horizontal ? last.x1 : last.y1;
  const totalSize = sorted.reduce((sum, item) => {
    return sum + (horizontal
      ? item.bounds.x1 - item.bounds.x0
      : item.bounds.y1 - item.bounds.y0);
  }, 0);
  const gap = (spanEnd - spanStart - totalSize) / (sorted.length - 1);
  let cursor = spanStart;
  const movements = {};
  for (const item of sorted) {
    const start = horizontal ? item.bounds.x0 : item.bounds.y0;
    movements[item.id] = horizontal
      ? { dx: cursor - start, dy: 0 }
      : { dx: 0, dy: cursor - start };
    cursor += (horizontal
      ? item.bounds.x1 - item.bounds.x0
      : item.bounds.y1 - item.bounds.y0) + gap;
  }
  return movements;
}

function stableGroupId(layerIds, index) {
  let hash = 2166136261;
  for (const character of layerIds.join("\u0000")) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `legacy-group-${index}-${(hash >>> 0).toString(36)}`;
}

export function normalizeWatchfaceEditorGroups(groups, legacyGroups) {
  const source = groups !== undefined
    ? groups
    : (legacyGroups ?? []).map((layerIds, index) => ({
        id: stableGroupId(layerIds, index),
        name: `分组 ${index + 1}`,
        layerIds,
      }));
  const claimed = new Set();
  const normalized = [];
  for (const [index, group] of source.entries()) {
    const layerIds = [...new Set(group.layerIds.filter(Boolean))]
      .filter((id) => !claimed.has(id));
    if (layerIds.length < 2) continue;
    layerIds.forEach((id) => claimed.add(id));
    normalized.push({
      id: String(group.id || "").trim() || stableGroupId(layerIds, index),
      name: String(group.name || "").trim() || `分组 ${normalized.length + 1}`,
      layerIds,
    });
  }
  return normalized;
}

export function editorGroupForLayer(groups, layerId) {
  return groups?.find((group) => group.layerIds.includes(layerId)) ?? null;
}

/** 展开所有被触及的组，编辑器选择永不包含半个组 */
export function expandWatchfaceGroupSelection(groups, layerIds) {
  const expanded = [];
  const seen = new Set();
  for (const layerId of layerIds) {
    const members = editorGroupForLayer(groups, layerId)?.layerIds ?? [layerId];
    for (const member of members) {
      if (seen.has(member)) continue;
      seen.add(member);
      expanded.push(member);
    }
  }
  return expanded;
}

/**
 * 返回"组或对象"选择单元。对齐与分布以单元为单位，
 * 保证组内部相对排布不被破坏。
 */
export function watchfaceSelectionUnits(groups, selectedLayerIds) {
  const selected = new Set(expandWatchfaceGroupSelection(groups, selectedLayerIds));
  const emittedGroups = new Set();
  const units = [];
  for (const layerId of selected) {
    const group = editorGroupForLayer(groups, layerId);
    if (group) {
      if (emittedGroups.has(group.id)) continue;
      emittedGroups.add(group.id);
      units.push({ id: `group:${group.id}`, layerIds: [...group.layerIds] });
    } else {
      units.push({ id: `layer:${layerId}`, layerIds: [layerId] });
    }
  }
  return units;
}

export function syncLegacyWatchfaceGroups(design) {
  const editorGroups = normalizeWatchfaceEditorGroups(
    design.editorGroups,
    design.linkedLayerGroups
  );
  return {
    ...design,
    editorGroups,
    linkedLayerGroups: editorGroups.map((group) => [...group.layerIds]),
  };
}

/* ============================================================
   CLINK-G14：实时数据落位（Link: 3 下 / 其余上 / >6 下方再加一行）
   ------------------------------------------------------------
   唯一判据：
     · 最多 10 个（与固件上限、FaceCheck.maxDataSlots 同一口径）；
     · 第 1–3 个在时钟**下方**一行；
     · 第 4–6 个在时钟**上方**一行；
     · 第 7–10 个在时钟下方**再加一行**；
     · 顺序 = 传入 ids 的顺序（用户选择/添加顺序），不按坐标重排。
   纯函数：只返回 boxes（{id,x,y,w,h}），不写 DOM、不改 design。
   ============================================================ */
export const MAX_DATA_VALUE_COUNT = 10;

/** 数据槽的唯一定义：number 类型，排除状态图标 / 控件槽 / 图表页 / 日历年
    （它们不占 10 项实时数据；日历年是日历层，见 G02 §1）。 */
export function isDataValueComponent(component) {
  if (!component || component.type !== "number") return false;
  const metric = String(component.binding?.metric || "");
  return !metric.startsWith("status_") && metric !== "complication" && metric !== "chart_page" && metric !== "date_year";
}

function finiteBox(box, fallback = {}) {
  const source = box && typeof box === "object" ? box : {};
  const number = (value, or) => (Number.isFinite(Number(value)) ? Number(value) : or);
  const w = Math.max(8, Math.round(number(source.w, fallback.w ?? 80)));
  const h = Math.max(8, Math.round(number(source.h, fallback.h ?? 40)));
  return { x: Math.round(number(source.x, fallback.x ?? 0)), y: Math.round(number(source.y, fallback.y ?? 0)), w, h };
}

/** 时钟包围盒：所有可见时间层的并集；没有时间层就用圆心默认盒。 */
function clockBoxOf(components, master) {
  const times = components
    .filter((component) => component && component.type === "time" && component.visible !== false)
    .map((component) => finiteBox(component.box, { x: 0, y: 0, w: 120, h: 96 }));
  if (!times.length) {
    return { x: Math.round((master - 120) / 2), y: Math.round((master - 96) / 2), w: 120, h: 96 };
  }
  const x = Math.min(...times.map((box) => box.x));
  const y = Math.min(...times.map((box) => box.y));
  const right = Math.max(...times.map((box) => box.x + box.w));
  const bottom = Math.max(...times.map((box) => box.y + box.h));
  return { x, y, w: right - x, h: bottom - y };
}

function centerRow(row, clock, master, gap, margin) {
  const available = master - margin * 2;
  const sumWidth = row.reduce((sum, item) => sum + item.box.w, 0);
  let useGap = gap;
  if (row.length > 1 && sumWidth + useGap * (row.length - 1) > available) useGap = Math.min(gap, 4);
  let widths = row.map((item) => item.box.w);
  let total = widths.reduce((sum, width) => sum + width, 0);
  if (row.length > 1 && total + useGap * (row.length - 1) > available) {
    /* 3 个 200 宽的旧盒子在 466 母版上放不下：按比例收窄到能放下，高度不动。
       返回的 w 会被调用方写回（add 与一键排行都走同一份 boxes）。 */
    const scale = Math.max(0.05, (available - useGap * (row.length - 1)) / total);
    widths = widths.map((width) => Math.max(24, Math.floor(width * scale)));
    total = widths.reduce((sum, width) => sum + width, 0);
    while (total + useGap * (row.length - 1) > available && useGap > 0) useGap -= 1;
  }
  const width = total + Math.max(0, row.length - 1) * useGap;
  let cursor = clock.x + clock.w / 2 - width / 2;
  cursor = Math.max(margin, Math.min(master - margin - width, cursor));
  return row.map((item, index) => {
    const box = { id: item.id, x: Math.round(cursor), y: item.y, w: widths[index], h: item.box.h };
    cursor += widths[index] + useGap;
    return box;
  });
}

/**
 * @param {{components?:Array}} design
 * @param {{ids?:string[], components?:Array, clockBox?:{x,y,w,h}, master?:number,
 *          gap?:number, rowGap?:number, margin?:number, max?:number}} [options]
 * @returns {Array<{id:string,x:number,y:number,w:number,h:number}>}
 */
export function arrangeDataValues(design, options = {}) {
  const master = Math.max(64, Math.round(Number(options.master) || 466));
  const source = Array.isArray(options.components)
    ? options.components
    : (Array.isArray(design?.components) ? design.components : []);
  const byId = new Map();
  for (const component of source) {
    if (component && typeof component.id === "string" && component.id) byId.set(component.id, component);
  }
  const wanted = Array.isArray(options.ids)
    ? options.ids.map(String).filter((id) => byId.has(id))
    : source.filter(isDataValueComponent).map((component) => String(component.id));
  const ids = [...new Set(wanted)];
  const max = Math.max(1, Math.min(MAX_DATA_VALUE_COUNT, Math.round(Number(options.max) || MAX_DATA_VALUE_COUNT)));
  const values = ids.slice(0, max).map((id) => ({
    id,
    box: finiteBox(byId.get(id)?.box, { x: 0, y: 0, w: 80, h: 40 }),
  }));
  if (!values.length) return [];

  const numberOr = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const clock = options.clockBox ? finiteBox(options.clockBox, { x: 0, y: 0, w: 120, h: 96 }) : clockBoxOf(source, master);
  const gap = Math.max(0, Math.round(numberOr(options.gap, 8)));
  const rowGap = Math.max(0, Math.round(numberOr(options.rowGap, 6)));
  const margin = Math.max(0, Math.round(numberOr(options.margin, 8)));

  const below1 = values.slice(0, 3);
  const above = values.slice(3, 6);
  const below2 = values.slice(6, 10);
  const height = (row) => Math.max(0, ...row.map((item) => item.box.h));
  const clampY = (y, h) => Math.round(Math.max(margin, Math.min(master - margin - h, y)));

  const next = [];
  const below1Y = clampY(clock.y + clock.h + gap, height(below1));
  next.push(...centerRow(below1.map((item) => ({ ...item, y: below1Y })), clock, master, gap, margin));
  if (above.length) {
    const aboveY = clampY(clock.y - gap - height(above), height(above));
    next.push(...centerRow(above.map((item) => ({ ...item, y: aboveY })), clock, master, gap, margin));
  }
  if (below2.length) {
    const below2Y = clampY(below1Y + height(below1) + rowGap, height(below2));
    next.push(...centerRow(below2.map((item) => ({ ...item, y: below2Y })), clock, master, gap, margin));
  }
  /* 返回顺序 = 调用方给的 ids 顺序（不是按行拼的顺序）。 */
  const byResultId = new Map(next.map((box) => [box.id, box]));
  return ids.slice(0, max).map((id) => byResultId.get(id)).filter(Boolean);
}
