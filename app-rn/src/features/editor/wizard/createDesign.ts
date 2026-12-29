import type {EditorDesign, Layer, LayerKind, WatchTarget} from '../../../domain/types';
import {WATCH_TARGETS} from '../../../domain/fixtures';
import {normalizeTargetId} from '../../../engine/targetId';
import {DEFAULT_DATE_LANGUAGE} from '../../../../../src/watchfaces/editor/DateLanguageDefaults.mjs';
import {normalizeTimeAmPmOwnership} from '../../../editor-core/designFromEditor.mjs';

export const WALLPAPER_COLORS: [string, string][] = [
  ['#FBF8F2', '#EFE6D6'],
  ['#F3EEE3', '#E2D7C2'],
  ['#FFFFFF', '#EFE8DA'],
  ['#1A1A1A', '#33302C'],
  ['#2F3A3F', '#5C7367'],
  ['#F7E8D6', '#FFB489'],
  ['#F6DCD3', '#E9704A'],
  ['#E8F0EA', '#9FC7B4'],
  ['#E7EEE9', '#7FA58F'],
  ['#EAF0F2', '#A9C3CB'],
  ['#FBE9D7', '#F2A65A'],
  ['#F1EDE4', '#C9BFA8'],
];

export const LAYER_COLORS = [
  '#1A1A1A',
  '#FFFFFF',
  '#6E675C',
  '#90897C',
  '#FF5A1F',
  '#FF8A4D',
  '#1F7A4D',
  '#8A5A00',
  '#B3261E',
  '#2F3A3F',
  '#5C7367',
  '#A9C3CB',
];

const KIND_META: Record<LayerKind, {name: string; fontSize: number; color: string}> = {
  time: {name: '时间', fontSize: 104, color: '#1A1A1A'},
  hours: {name: '小时', fontSize: 104, color: '#1A1A1A'},
  minutes: {name: '分钟', fontSize: 104, color: '#1A1A1A'},
  seconds: {name: '秒', fontSize: 104, color: '#1A1A1A'},
  /* FX-2686（站长：各种元素装表后仍然非常小）：2026-12-21 按官方模板实测可见墨迹重新对齐默认字号。
     以前 72 / 36 / 26 是 466 画布 px 的 CSS 字号，Archivo 数字墨迹只有约 0.7em，
     换到 416/466 真机比官方字模小 30–45%。这里统一放大到与官方模板同量级：
       · 时间 104（= 官方 800 母版 178 号换算到 466）；
       · 日期 / 星期 40（可见墨迹 ≈ 官方 14×39 帧的 21px@390 比例）；
       · 步数 / 心率 / 卡路里 / 控件槽 40（可见墨迹 ≈ 官方 group-04/09 读数比例）；
       · 电量保持 28（和 7.5% 屏宽电池图标同一行，放大反而压住图标）。
    旧草稿里仍是旧默认值的添加层由 migrateSimpleDefaultSizes 一次性迁移（见下方）。 */
  /* FX-2808：日期 / 星期 48 在 390 表上可见墨迹只有约 24px（时间 63px 的三分之一），
     站长连续两轮反馈仍偏小。默认字号提到 64（可见墨迹≈32px，约为时间一半），
     并在 migrateSimpleDefaultSizes 里把旧默认 48 的日期/星期/斜杠一起迁移。 */
  date: {name: '日期', fontSize: 64, color: '#6E675C'},
  steps: {name: '步数', fontSize: 48, color: '#1A1A1A'},
  calories: {name: '卡路里', fontSize: 48, color: '#FF5A1F'},
  weekday: {name: '星期', fontSize: 64, color: '#6E675C'},
  heart: {name: '心率', fontSize: 48, color: '#B3261E'},
  battery: {name: '电量', fontSize: 34, color: '#1A1A1A'},
  progress: {name: '进度', fontSize: 26, color: '#FF5A1F'},
  slot: {name: '控件槽', fontSize: 48, color: '#1A1A1A'},
  text: {name: '文字', fontSize: 22, color: '#1A1A1A'},
  shape: {name: '形状', fontSize: 22, color: '#FF5A1F'},
  image: {name: '图片', fontSize: 22, color: '#90897C'},
  bgImage: {name: '后景图', fontSize: 22, color: '#90897C'},
};

/** FX-2686：日期 / 斜杠 / 星期新建时的默认字号（BasicSteps 拆分日期时与 KIND_META 共用这一份）。 */
export const SIMPLE_DATE_DEFAULT_FONT_SIZE = 64;
export const SIMPLE_DEFAULT_SIZE_VERSION = 4;
const LEGACY_DEFAULT_FONT_SIZES: Partial<Record<LayerKind, number[]>> = {
  time: [72, 56],
  hours: [72, 56],
  minutes: [72, 56],
  seconds: [72, 56],
  date: [26, 22, 20, 40, 48],
  weekday: [26, 24, 22, 20, 40, 48],
  steps: [36, 20, 18, 40],
  calories: [36, 20, 18, 40],
  heart: [36, 20, 18, 40],
  slot: [36, 20, 18, 40],
  battery: [28],
};

export const SINGLETON_KINDS: LayerKind[] = ['time', 'date', 'steps', 'calories', 'heart', 'battery', 'slot', 'progress'];

/** FX-2672（站长：控件槽数据与前面图标的间隙要和 Link 完全一致）：
 *  Link `nativeDataParts` 默认 icon 36×48、value x=40 ⇒ 图标右缘到数字左缘 = 4 母版 px。
 *  拆成独立图标层 + 数据层后，两者默认也按这 4 母版 px 摆在一起。 */
export const LINK_ICON_TEXT_GAP_MASTER = 4;
const EDITOR_CANVAS_PX = 466;
/** 会被拆成「数据层 + 独立图标层」的指标。 */
export const SPLIT_METRIC_KINDS: LayerKind[] = ['steps', 'heart', 'calories', 'battery', 'slot'];

/** 拆分后的默认数据盒（归一化 0~1）：按最多几位数字给宽度，左对齐（Link native data 同口径）。 */
export function splitMetricDataBox(kind: LayerKind, fontSize: number): {w: number; h: number} {
  const fs = Math.max(8, Number(fontSize) || 36);
  const digits = kind === 'heart' ? 3 : kind === 'battery' ? 2.5 : 4;
  return {
    w: Math.max(0.05, Math.min(0.9, (digits * 0.62 * fs) / EDITOR_CANVAS_PX)),
    h: Math.max(0.05, Math.min(0.5, (fs * 1.3) / EDITOR_CANVAS_PX)),
  };
}

/** 拆分后的独立图标盒（归一化）：电量 12 帧保持 Link 默认 7.5% 屏宽 / 2:1；其它方形约 1.08×字号。 */
export function splitMetricIconBox(kind: LayerKind, fontSize: number): {w: number; h: number} {
  if (kind === 'battery') return {w: 0.075, h: 0.0375};
  const fs = Math.max(8, Number(fontSize) || 36);
  const side = Math.max(0.04, Math.min(0.5, (fs * 1.08) / EDITOR_CANVAS_PX));
  return {w: side, h: side};
}

/**
 * FX-2672：新建指标默认拆成两个独立图层（数据层 + 图标层），只是先按 Link 的 4px 间距
 * 摆在一起，之后可分别拖动/缩放/改样式。控件槽按 FX-2671 默认不显示图标（Link 同口径）：
 * 图标层先建好但隐藏，用户在「显示图标」打开时直接显示这枚独立图标层。
 */
export function splitMetricEntries(kind: LayerKind): {kind: LayerKind; extra?: Partial<Layer>}[] {
  if (!SPLIT_METRIC_KINDS.includes(kind)) return [{kind}];
  const meta = KIND_META[kind];
  const dataExtra: Partial<Layer> = {
    name: meta.name,
    showIcon: false,
    align: 'left',
    ...(kind === 'battery' ? {batteryShowIcon: false, batteryShowPercent: true} : null),
    ...(kind === 'slot' ? {slotShowIcon: false} : null),
  };
  const iconExtra: Partial<Layer> = {
    name: `${meta.name}图标`,
    iconOnly: true,
    showIcon: true,
    color: meta.color,
    fontSize: meta.fontSize,
    ...(kind === 'battery' ? {batteryShowIcon: true, batteryShowPercent: false} : null),
    ...(kind === 'slot' ? {slotShowIcon: true, slotIcons: {}} : null),
  };
  return [{kind, extra: dataExtra}, {kind, extra: iconExtra}];
}

/** 把数据层与独立图标层按 Link 的 4 母版 px 间距摆在一起（数据层中心不动）。 */
export function layoutSplitMetricPair(layers: Layer[], dataId: string, iconId: string, kind: LayerKind): Layer[] {
  const data = layers.find(l => l.id === dataId);
  const icon = layers.find(l => l.id === iconId);
  if (!data || !icon) return layers;
  const dbox = splitMetricDataBox(kind, Number(data.fontSize) || 36);
  const ibox = splitMetricIconBox(kind, Number(icon.fontSize) || Number(data.fontSize) || 36);
  const gap = LINK_ICON_TEXT_GAP_MASTER / 800;
  const dataLeft = data.x - dbox.w / 2;
  const iconCenterX = dataLeft - gap - ibox.w / 2;
  return layers.map(l => {
    if (l.id === dataId) return {...l, w: dbox.w, h: dbox.h};
    if (l.id === iconId) return {...l, w: ibox.w, h: ibox.h, x: iconCenterX, y: data.y};
    return l;
  });
}

/** FX-2672：控件槽的独立图标层（切换「显示图标」时创建/显示；与数据层同样独立可拖动）。 */
export function makeSlotIconLayer(data: Layer, index: number): Layer {
  const base = makeLayer('slot', index);
  return {
    ...base,
    id: `sloticon-${Date.now()}-${index}`,
    name: '控件槽图标',
    added: true,
    iconOnly: true,
    showIcon: true,
    slotShowIcon: true,
    visible: true,
    slotMetrics: Array.isArray(data.slotMetrics) ? [...data.slotMetrics] : base.slotMetrics,
    slotPreview: data.slotPreview || base.slotPreview,
    slotIcons: data.slotIcons && typeof data.slotIcons === 'object' ? JSON.parse(JSON.stringify(data.slotIcons)) : {},
    color: data.color || base.color,
    fontSize: data.fontSize || base.fontSize,
  };
}

/**
 * FX-2672：把「月 / 斜杠 / 日 / 星期」排成一行（与旧组合日期内部拆分同一套 em 宽度），
 * 但每段是独立图层：可分别点选、拖动、改字体/字号/颜色/官方字模。
 */
export function layoutSplitDateRow(layers: Layer[], ids?: Set<string>, centerX = 0.5, options?: {preserveY?: boolean}): Layer[] {
  const isPart = (l: Layer) => {
    if (!l) return false;
    if (ids && !ids.has(l.id)) return false;
    if (l.kind === 'date' && (l.datePart === 'month' || l.datePart === 'day')) return true;
    if (l.kind === 'weekday' || l.datePart === 'weekday') return true;
    return l.kind === 'text' && String(l.text || '').trim() === '/';
  };
  const parts = layers.filter(isPart);
  if (!parts.length) return layers;
  const sorted = parts.map(l => ({...l})).sort((a, b) => {
    if (Math.abs((a.x || 0) - (b.x || 0)) > 1e-6) return (a.x || 0) - (b.x || 0);
    const order = (l: Layer) => (l.kind === 'text' ? 1 : l.datePart === 'month' ? 0 : l.datePart === 'day' ? 2 : 3);
    return order(a) - order(b);
  });
  const emOf = (l: Layer) =>
    l.kind === 'text' ? 0.42 : (l.kind === 'weekday' || l.datePart === 'weekday') ? 2.15 : 1.32;
  const widthOf = (l: Layer) => Math.max(4, emOf(l) * (Number(l.fontSize) || 26));
  const heightOf = (l: Layer) => Math.max(8, (Number(l.fontSize) || 26) * 1.3);
  const hasMonthDay = sorted.some(l => l.kind === 'date' && (l.datePart === 'month' || l.datePart === 'day'));
  const gapBefore = (l: Layer) => (hasMonthDay && (l.kind === 'weekday' || l.datePart === 'weekday') ? 0.35 * (Number(l.fontSize) || 26) : 0);
  let total = 0;
  sorted.forEach((l, i) => { total += (i > 0 ? gapBefore(l) : 0) + widthOf(l); });
  const maxTotal = EDITOR_CANVAS_PX * 0.9;
  if (total > maxTotal) {
    const k = maxTotal / total;
    sorted.forEach(l => { l.fontSize = Math.max(12, Math.round((Number(l.fontSize) || 26) * k)); });
    total = 0;
    sorted.forEach((l, i) => { total += (i > 0 ? gapBefore(l) : 0) + widthOf(l); });
  }
  let cursor = (Number.isFinite(Number(centerX)) ? Number(centerX) : 0.5) * EDITOR_CANVAS_PX - total / 2;
  const y = Number(sorted[0].y) || 0.44;
  const placed = new Map<string, {x: number; y: number; w: number; h: number; fontSize: number}>();
  sorted.forEach((l, i) => {
    if (i > 0) cursor += gapBefore(l);
    const w = widthOf(l);
    const h = heightOf(l);
    placed.set(l.id, {
      x: (cursor + w / 2) / EDITOR_CANVAS_PX,
      y: options?.preserveY ? (Number(l.y) || y) : y,
      w: w / EDITOR_CANVAS_PX,
      h: h / EDITOR_CANVAS_PX,
      fontSize: Number(l.fontSize) || 26,
    });
    cursor += w;
  });
  return layers.map(l => (placed.has(l.id) ? {...l, ...placed.get(l.id)} : l));
}

/**
 * FX-2672：旧草稿里「一整块简易日期层」在载入时拆成 月 / 斜杠 / 日 / 星期 独立层，
 * 让老稿也能分别改星期与斜杠的字体/样式、分别拖动（保留原中心与字号）。
 * 官方导入稿（added!==true）或已有 datePart 的层不动。
 */
export function splitLegacyDateLayers(layers: Layer[]): Layer[] {
  let changed = false;
  const out: Layer[] = [];
  for (const layer of Array.isArray(layers) ? layers : []) {
    if (!layer || layer.kind !== 'date' || layer.datePart || layer.added !== true) {
      out.push(layer);
      continue;
    }
    const rawFmt = String(layer.dateFormat || 'MM/DD').trim();
    const fmt = rawFmt === 'weekday' ? 'weekday' : rawFmt.replace(/YYYY年/g, 'YYYY/').replace(/MM月/g, 'MM/').replace(/DD日/g, 'DD');
    if (fmt !== 'weekday' && !(fmt.includes('MM') && fmt.includes('DD'))) {
      out.push(layer);
      continue;
    }
    changed = true;
    const baseId = String(layer.id || `date-${Date.now()}`);
    const common = {
      added: true as const,
      x: layer.x, y: layer.y, scale: layer.scale, rotation: layer.rotation,
      opacity: layer.opacity, visible: layer.visible,
      fontSize: layer.fontSize, color: layer.color, align: layer.align,
      strokeWidth: layer.strokeWidth, fontWeight: layer.fontWeight,
      fontSource: layer.fontSource, fontFamily: layer.fontFamily,
      dateLanguage: layer.dateLanguage || DEFAULT_DATE_LANGUAGE,
    };
    const parts: Layer[] = [];
    if (fmt === 'weekday') {
      parts.push({
        ...layer, ...common, id: `${baseId}-weekday`, kind: 'weekday', name: `${layer.name || '日期'}·星期`,
        datePart: 'weekday', dateFormat: 'weekday', showWeekday: true, text: undefined,
      });
    } else {
      const month: Layer = {
        ...layer, ...common, id: `${baseId}-month`, kind: 'date', name: `${layer.name || '日期'}·月`,
        datePart: 'month', monthFormat: 'digits', dateFormat: undefined, showWeekday: false, text: undefined,
      };
      const slash: Layer = {
        ...layer, ...common, id: `${baseId}-slash`, kind: 'text', name: '斜杠', text: '/', textLocked: true,
        officialFont: undefined, fontId: undefined, datePart: undefined, dateFormat: undefined, showWeekday: false,
      };
      const day: Layer = {
        ...layer, ...common, id: `${baseId}-day`, kind: 'date', name: `${layer.name || '日期'}·日`,
        datePart: 'day', dateFormat: undefined, showWeekday: false, text: undefined,
      };
      parts.push(month, slash, day);
      if (layer.showWeekday) {
        parts.push({
          ...layer, ...common, id: `${baseId}-weekday`, kind: 'weekday', name: `${layer.name || '日期'}·星期`,
          datePart: 'weekday', dateFormat: 'weekday', showWeekday: true, text: undefined,
        });
      }
    }
    /* 先放进 out 再统一排一行，保证同一行按 em 宽度居中在原中心。 */
    const ids = new Set(parts.map(p => p.id));
    out.push(...parts);
    const laid = layoutSplitDateRow(out, ids, Number(layer.x) || 0.5);
    out.length = 0;
    out.push(...laid);
  }
  return changed ? out : layers;
}

/**
 * FX-2713：旧版「12月18日 周二」拆分层 → 「12/22 周二」。
 * 保留月/日/星期层的颜色、位置中心、字号（不挤小），只把月份切回数字并移除锁定的「日」字层；
 * 旧月份字模（kind='month'）与 digits 不匹配，一并清掉，用户可再挑数字字模。
 * 不改动任何其它图层；不存在旧预设时原样返回同一数组（幂等，数据安全）。
 */
export function convertLegacyDatePresetLayers(layers: Layer[]): Layer[] {
  const list = Array.isArray(layers) ? layers : [];
  const legacyMonth = list.find(l => l && l.kind === 'date' && l.datePart === 'month' && (l.monthFormat === 'labels' || l.monthFormat === 'words'));
  const isLegacySuffixLayer = (l: Layer) => l && l.kind === 'text' && (l.textLocked || l.locked) && String(l.text || '').trim() === '日';
  const legacySuffix = list.find(isLegacySuffixLayer);
  if (!legacyMonth && !legacySuffix) return list;
  const removed = new Set<string>();
  const converted: Layer[] = [];
  for (const l of list) {
    if (!l) continue;
    if (isLegacySuffixLayer(l)) {
      removed.add(l.id);
      continue;
    }
    if (l.kind === 'date' && l.datePart === 'month') {
      const oldFont = l.officialFont;
      const keepFont = oldFont && String(oldFont.kind || '') !== 'month' ? oldFont : undefined;
      converted.push({
        ...l,
        monthFormat: 'digits',
        ...(keepFont ? {} : {officialFont: undefined, fontId: undefined}),
        ...(Number(l.fontSize) > 0 ? {} : {fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE}),
      });
      continue;
    }
    if ((l.kind === 'date' && l.datePart === 'day') || l.kind === 'weekday') {
      converted.push({...l, ...(Number(l.fontSize) > 0 ? {} : {fontSize: SIMPLE_DATE_DEFAULT_FONT_SIZE})});
      continue;
    }
    converted.push(l);
  }
  /* 没有斜杠的旧稿补一个斜杠层（沿用月层样式），保证显示为 MM/DD 而不是 1222。 */
  const monthNow = converted.find(l => l && l.kind === 'date' && l.datePart === 'month');
  const dayNow = converted.find(l => l && l.kind === 'date' && l.datePart === 'day');
  const hasSlash = converted.some(l => l && l.kind === 'text' && String(l.text || '').trim() === '/');
  if (monthNow && dayNow && !hasSlash) {
    converted.push({
      ...makeLayer('text', converted.length + 1),
      id: `${String(monthNow.id || 'date')}-slash`,
      name: '斜杠',
      text: '/',
      textLocked: true,
      added: true,
      x: (Number(monthNow.x) || 0.5) + 0.06,
      y: Number(monthNow.y) || 0.44,
      fontSize: Number(monthNow.fontSize) || SIMPLE_DATE_DEFAULT_FONT_SIZE,
      color: monthNow.color,
      ...(monthNow.shadowColor ? {shadowColor: monthNow.shadowColor, shadowBlur: monthNow.shadowBlur, shadowAlpha: monthNow.shadowAlpha} : null),
    });
  }
  const dateIds = new Set(converted.filter(l => l && (
    (l.kind === 'date' && (l.datePart === 'month' || l.datePart === 'day'))
    || l.kind === 'weekday'
    || (l.kind === 'text' && String(l.text || '').trim() === '/')
  )).map(l => l.id));
  const centerX = Number(monthNow?.x) || 0.5;
  const laid = layoutSplitDateRow(converted, dateIds, centerX);
  return removed.size || converted.length !== list.length || legacyMonth ? laid : list;
}

/** FX-2721：旧简易稿日期相关层快照（仅日期/星期/文字层，不复制图片大字段）。 */
function legacySimpleDateLayerSnapshot(layers: Layer[] | undefined): Layer[] {
  return (Array.isArray(layers) ? layers : [])
    .filter(l => l && (l.kind === 'date' || l.kind === 'weekday' || l.kind === 'text'))
    .map(l => JSON.parse(JSON.stringify(l)));
}

/** 首次迁移前保留原稿日期部分；已有备份则不覆盖（重复打开不重复改写/不丢最早原稿）。 */
export function withSimpleLegacyDateBackup(design: EditorDesign): EditorDesign {
  if (!design || typeof design !== 'object') return design;
  if (design.legacyDateBackup && (design.legacyDateBackup as any).version === 1) return design;
  return {
    ...design,
    legacyDateBackup: {
      version: 1,
      kind: 'simple',
      bright: {original: legacySimpleDateLayerSnapshot(design.layers), order: (design.layers || []).map(l => l?.id)},
      aod: design.aod?.mode === 'custom' ? {original: legacySimpleDateLayerSnapshot(design.aod.layers), order: (design.aod.layers || []).map(l => l?.id)} : null,
    },
  };
}

/** 回退旧简易稿日期迁移：只还原日期/星期/文字层，其它新编辑保留。 */
export function restoreLegacySimpleDateDesign(design: EditorDesign): EditorDesign {
  if (!design || typeof design !== 'object') return design;
  const backup = design.legacyDateBackup as any;
  if (!backup || backup.version !== 1 || backup.kind !== 'simple') return design;
  const restoreScope = (layers: Layer[] | undefined, info: any): Layer[] => {
    const list = Array.isArray(layers) ? layers : [];
    if (!info || !Array.isArray(info.original)) return list;
    const restoredById = new Map<string, Layer>();
    for (const l of info.original) {
      if (l && l.id) restoredById.set(String(l.id), JSON.parse(JSON.stringify(l)));
    }
    const currentById = new Map<string, Layer>();
    for (const l of list) if (l && l.id) currentById.set(String(l.id), l);
    const out: Layer[] = [];
    const used = new Set<string>();
    const order: any[] = Array.isArray(info.order) ? info.order : [];
    if (order.length) {
      for (const rawId of order) {
        const id = String(rawId || '');
        if (!id || used.has(id)) continue;
        if (restoredById.has(id)) { out.push(restoredById.get(id)!); used.add(id); }
        else if (currentById.has(id)) { out.push(currentById.get(id)!); used.add(id); }
      }
      /* 迁移后新增的层保留（迁移拆出来的日期/星期层与补的斜杠除外，回退时要还原成原日期层） */
      for (const l of list) {
        if (!l || !l.id || used.has(String(l.id))) continue;
        const id = String(l.id);
        if ((l.kind === 'date' || l.kind === 'weekday') && !restoredById.has(id)) continue;
        if (l.kind === 'text' && l.added === true && String(l.text || '') === '/' && !restoredById.has(id)) continue;
        out.push(l); used.add(id);
      }
      return out;
    }
    const keep = list.filter(l => l && !(l.kind === 'date' || l.kind === 'weekday' || l.kind === 'text'));
    return [...info.original.map((l: Layer) => JSON.parse(JSON.stringify(l))), ...keep];
  };
  const next: EditorDesign = {
    ...design,
    layers: restoreScope(design.layers, backup.bright),
    ...(backup.aod && design.aod
      ? {aod: {...design.aod, layers: restoreScope(design.aod.layers, backup.aod)}}
      : null),
  };
  delete (next as any).legacyDateBackup;
  return next;
}

/** 把亮屏与息屏里的旧简易日期层一起迁移；没有旧层时原样返回同一对象。 */
export function migrateSplitDateDesign(design: EditorDesign): EditorDesign {
  if (!design || typeof design !== 'object') return design;
  const layers = splitLegacyDateLayers(design.layers || []);
  const aodLayers = design.aod?.mode === 'custom' && Array.isArray(design.aod.layers)
    ? splitLegacyDateLayers(design.aod.layers)
    : design.aod?.layers;
  if (layers === design.layers && aodLayers === design.aod?.layers) return design;
  const backed = withSimpleLegacyDateBackup(design);
  return {
    ...backed,
    layers,
    ...(aodLayers && aodLayers !== design.aod?.layers
      ? {aod: {...design.aod, mode: 'custom', layers: aodLayers}}
      : null),
  };
}

export function targetById(id: string): WatchTarget {
  /* FX-2193：机型 id 可能来自服务端/官方包（W336、390x390、COROS PACE 4…），
     先收敛成 App 的 id 再查；查不到退回 PACE 4，而不是永远显示 PACE 4 Pro。 */
  const normalized = normalizeTargetId(id);
  return (
    WATCH_TARGETS.find(t => t.id === normalized)
    ?? WATCH_TARGETS.find(t => t.id === 'pace-4')
    ?? WATCH_TARGETS[0]
  );
}

/* FX-2178 / FX-2237：新增元素时自动找一个不与现有元素重叠、且完整落在表盘圆内的位置。
   网页规则（face-editor.js `nudgeAwayFromOverlaps`）：
     8px 网格扫描整块母版 → 只要「四角都在圆内 + 与任何元素都不相交」→ 取离原落点最近的；
     没有完全不重叠的位置时取重叠面积最小的（平手再比距离）。
   App 这里用同一条规则（归一化 0.01 ≈ 800 母版的 8px），不再只试中心 5×5 个点。 */
export type LayerBox = {x: number; y: number; w: number; h: number};

/** FX-2697：统一的图层占位盒（拆分图层有显式 w/h 时按真实盒算，避免新元素压住它们）。 */
export function layerBox(l: Layer): LayerBox {
  const explicitW = Number(l.w);
  const explicitH = Number(l.h);
  const useExplicit = l.kind !== 'text'
    && Number.isFinite(explicitW) && explicitW > 0
    && Number.isFinite(explicitH) && explicitH > 0;
  const text = String(l.text || l.name || '');
  const h = useExplicit
    ? explicitH
    : l.kind === 'image' || l.kind === 'bgImage' || l.kind === 'shape'
      ? l.h ?? 0.3
      : Math.min(0.3, Math.max(0.06, ((l.fontSize || 20) / 466) * 1.5));
  const w = useExplicit
    ? explicitW
    : l.kind === 'image' || l.kind === 'bgImage' || l.kind === 'shape'
      ? l.w ?? 0.3
      : Math.min(0.92, Math.max(0.14, (text.length * (l.fontSize || 20) * 0.55) / 466));
  return {x: l.x - w / 2, y: l.y - h / 2, w, h};
}

/** 两个矩形盒的重叠面积（0..1）。 */
export function overlapArea(a: LayerBox, b: LayerBox): number {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}

/** 四角都在圆内（留 0.5% 边），与网页 `boxInsideDial` 同一判据。 */
const insideDial = (box: LayerBox) => {
  const r = 0.5 - 0.005;
  return [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x, box.y + box.h],
    [box.x + box.w, box.y + box.h],
  ].every(([px, py]) => Math.hypot(px - 0.5, py - 0.5) <= r);
};

export function placeLayer(layers: Layer[], layer: Layer): Layer {
  const boxOf = layerBox;
  const others = layers.map(boxOf);
  const large = layer.kind === 'time' || layer.kind === 'hours' || layer.kind === 'minutes';
  const preferred = large ? {x: 0.5, y: 0.44} : {x: layer.x ?? 0.5, y: layer.y ?? 0.5};
  const probeBox = boxOf(layer);
  const step = 8 / 800;
  let best: Layer = layer;
  let bestCost = Number.POSITIVE_INFINITY;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let y = 0; y <= 1 - probeBox.h + 1e-9; y += step) {
    for (let x = 0; x <= 1 - probeBox.w + 1e-9; x += step) {
      const probe = {...layer, x: x + probeBox.w / 2, y: y + probeBox.h / 2};
      const box = boxOf(probe);
      if (!insideDial(box)) continue;
      const cost = others.reduce((sum, other) => sum + overlapArea(box, other), 0);
      const distance = Math.hypot(probe.x - preferred.x, probe.y - preferred.y);
      if (cost < bestCost - 1e-9 || (Math.abs(cost - bestCost) <= 1e-9 && distance < bestDistance)) {
        best = probe;
        bestCost = cost;
        bestDistance = distance;
        if (cost === 0 && distance === 0) return best;
      }
    }
  }
  return best;
}

/**
 * FX-2697：整组元素（时间行 / 日期行 / 指标数据+图标）一起找空位。
 * 以前时间行与日期行都固定回 y=0.44，后加的一组必然叠在先前元素上；这里按整组包围盒
 * 扫 8px 网格，在圆内找最小重叠、离原落点最近的位置，整组平移过去。
 */
export function placeLayerGroup(
  layers: Layer[],
  group: Layer[],
  preferredCenter?: {x: number; y: number},
): Layer[] {
  if (!group.length) return group;
  const boxes = group.map(layerBox);
  const minX = Math.min(...boxes.map(b => b.x));
  const minY = Math.min(...boxes.map(b => b.y));
  const maxX = Math.max(...boxes.map(b => b.x + b.w));
  const maxY = Math.max(...boxes.map(b => b.y + b.h));
  const w = Math.max(0.01, maxX - minX);
  const h = Math.max(0.01, maxY - minY);
  const others = layers.map(layerBox);
  const pref = preferredCenter ?? {x: (minX + maxX) / 2, y: (minY + maxY) / 2};
  const step = 8 / 800;
  let best = {left: minX, top: minY, cost: Number.POSITIVE_INFINITY, dist: Number.POSITIVE_INFINITY};

  for (let top = 0; top <= 1 - h + 1e-9; top += step) {
    for (let left = 0; left <= 1 - w + 1e-9; left += step) {
      const box = {x: left, y: top, w, h};
      if (!insideDial(box)) continue;
      const cost = others.reduce((sum, other) => sum + overlapArea(box, other), 0);
      const dist = Math.hypot(left + w / 2 - pref.x, top + h / 2 - pref.y);
      if (cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) <= 1e-9 && dist < best.dist)) {
        best = {left, top, cost, dist};
      }
    }
  }
  if (!Number.isFinite(best.cost)) return group;
  const dx = best.left - minX;
  const dy = best.top - minY;
  return group.map(layer => ({...layer, x: layer.x + dx, y: layer.y + dy}));
}

export function makeLayer(kind: LayerKind, index: number): Layer {
  const meta = KIND_META[kind];
  return {
    id: `${kind}-${Date.now()}-${index}`,
    kind,
    added: true,
    name: `${meta.name}${index > 1 ? ` ${index}` : ''}`,
    x: 0.5,
    y: 0.4 + Math.min(index, 4) * 0.08,
    scale: 1,
    rotation: 0,
    opacity: 1,
    visible: true,
    fontSize: meta.fontSize,
    /* 2026-12-14（站长）：新加的元素默认**不加粗**，需要粗体再点「加粗」。 */
    fontWeight: 400,
    color: meta.color,
    align: 'center',
    strokeWidth: 0,
    strokeColor: '#1A1A1A',
    letterSpacing: 0,
    shadowBlur: 0,
    shadowColor: '#000000',
    shadowAlpha: 0,
    glow: 0,
    glowColor: '#FFFFFF',
    glowAlpha: 0,
    italicAngle: 0,
    skewX: 0,
    skewY: 0,
    iconScale: 1,
    iconOffsetX: 0,
    iconOffsetY: 0,
    fontSource: 'open',
    /* FX-2631：简易编辑器日期用中文「周X / X月X日」；导入官方稿的日期语言由 bridge 单独带回。 */
    ...(kind === 'date' || kind === 'weekday' ? {dateLanguage: DEFAULT_DATE_LANGUAGE} : null),
    timeFormat: '24',
    timeGrouped: false,
    showSeconds: false,
    textGradient: {enabled: false, from: meta.color, to: '#000000', angle: 0},
    iconGradient: {enabled: false, from: meta.color, to: '#000000', angle: 0},
    shapeGradient: {enabled: false, from: meta.color, to: '#000000', angle: 0},
    ...(kind === 'slot'
      ? {
          slotMetrics: ['steps', 'heartRate', 'calories'],
          slotPreview: 'steps',
          /* FX-2675（站长：控件槽默认前面就应该有一个图标才合理）：新建控件槽默认显示图标；
             用户仍可在样式面板关闭。 */
          slotShowIcon: true,
          slotIcons: {},
        }
      : null),
    text:
      kind === 'time'
        ? 'HH:mm'
        : kind === 'seconds'
        ? '36'
        : kind === 'date'
        ? '12/07'
        : kind === 'text'
        ? '文字'
        : undefined,
    ...(kind === 'shape' ? {w: 0.24, h: 0.24, shape: 'rect' as const, radius: 0, fillColor: meta.color, shapeStrokeWidth: 0, shapeStrokeColor: '#000000'} : null),
    ...(kind === 'image' || kind === 'bgImage' ? {w: kind === 'bgImage' ? 1 : 0.3, h: kind === 'bgImage' ? 1 : 0.3, imageLayer: kind === 'bgImage' ? 'background' : 'foreground'} : null),
  };
}

export function createBlankDesign(targetId = 'pace-4'): EditorDesign {
  const target = targetById(targetId);
  return {
    id: `draft-${Date.now()}`,
    name: '未命名表盘',
    targetId: target.id,
    /* FX-2178：默认黑底（网页同款），需要别的颜色在「选壁纸」里改。 */
    palette: ['#000000', '#000000'],
    backgroundGradient: {enabled: false, from: '#000000', to: '#000000', angle: 45, type: 'linear'},
    /* FX-2237aq（站长 2026-12-13）：「一进去就有默认时间」不合理 ——
       空白稿就是空的，时间 / 日期 / 数据全部由用户自己加（时、分、冒号也能分开加）。 */
    layers: [],
    /* FX-2675（站长：第 6 步息屏默认直接跟随亮屏，不需要用户点「跟随亮屏」）：
       新稿默认 follow；用户一旦在息屏里添加/删除/改样式再切 custom。 */
    aod: {mode: 'follow', backgroundColor: '#000000', layers: []},
    updatedAt: new Date().toISOString(),
  };
}

export function initialLayers(): Layer[] {
  return [makeLayer('time', 1)];
}

/**
 * 把「时 / 分（/ 秒）+ 冒号」排成网页端那样的一行（2026-12-15，站长）：
 *   「时分秒那些布局跟网页完全不一样，它都会被挤在一坨。」
 *
 * 网页规则（face-editor.js `fitTimeLayersNow`）：按字形宽度从左到右排、
 * 整组水平居中、冒号真的占位；超过 86% 表盘宽就整体缩字号。
 * 这里用同一套比例（466 画布）算一遍，x/y 是元素中心。
 */
export function layoutSplitTimeRow(
  layers: Layer[],
  options?: {rowCenterX?: number; preserveY?: boolean; syncFont?: boolean},
): Layer[] {
  /* FX-2704：旧稿把 12h 的 showAmPmIcon 挂在小时层时先迁到最后一个数字层，再按新归属排版。 */
  layers = normalizeTimeAmPmOwnership({layers}).layers;
  const isPart = (l: Layer) =>
    l.kind === 'hours' || l.kind === 'minutes' || l.kind === 'seconds' ||
    (l.kind === 'text' && String(l.text || '').trim() === ':');
  const parts = layers.filter(isPart);
  if (!parts.some(l => l.kind === 'hours') || !parts.some(l => l.kind === 'minutes')) return layers;

  const CANVAS = 466;
  /* 添加时那几块本来就按 x 从左到右给的（时 → 冒号 → 分 → 冒号 → 秒），按 x 排最稳。 */
  let sorted = parts.slice().sort((a, b) => a.x - b.x);
  const big = sorted.find(l => l.kind === 'hours');
  const hoursSize = Math.max(8, Number(big?.fontSize) || 72);
  /* FX-2682（站长：加了时:分:秒后秒数「00」字体、大小和前面完全对不上）：
     以前只把冒号同步成小时的字号/字体，秒（KIND_META 默认 56）和分保持各自默认值 ⇒
     72 的时/分后面跟一个 56 的细体秒。所有数字与冒号统一跟小时层的字号/颜色/字重/字体
     （含官方字模/fontSource）走同一套，整段时间才是一行一致的字体。 */
  const syncFont = (l: Layer): Layer => ({
    ...l,
    fontSize: hoursSize,
    color: big?.color ?? l.color,
    fontWeight: big?.fontWeight ?? l.fontWeight,
    ...(l.kind === 'text' ? null : (big?.align ? {align: big.align} : null)),
    ...(big?.fontFamily ? {fontFamily: big.fontFamily} : {fontFamily: undefined}),
    ...(big?.officialFont ? {officialFont: big.officialFont} : {officialFont: undefined}),
    ...(big?.fontSource ? {fontSource: big.fontSource} : null),
    ...(big?.fontId ? {fontId: big.fontId} : {fontId: undefined}),
    ...(big?.fontFile ? {fontFile: big.fontFile} : {fontFile: undefined}),
    ...(big?.letterSpacing !== undefined ? {letterSpacing: big.letterSpacing} : null),
  });
  if (options?.syncFont !== false) sorted = sorted.map(syncFont);
  const widthOf = (l: Layer) =>
    l.kind === 'text'
      ? Math.max(8, (Number(l.fontSize) || hoursSize) * 0.34)
      /* FX-2704：12 小时制的 AM/PM 在最后一个数字层右侧占位（半字号 × 两字 + 4px 间距），
         不预留就会被整体居中/缩放算少、PM 探出右缘。 */
      : Math.max(20, 2 * (Number(l.fontSize) || hoursSize) * 0.58)
        + (l.showAmPmIcon === true ? (Number(l.fontSize) || hoursSize) * 0.48 + 4 : 0);
  const hasColon = sorted.some(l => l.kind === 'text');
  const gap = hasColon ? 2 : 10;
  const totalOf = (list: Layer[]) => list.reduce((n, l) => n + widthOf(l), 0) + gap * Math.max(0, list.length - 1);

  let total = totalOf(sorted);
  const maxTotal = CANVAS * 0.86;
  if (total > maxTotal) {
    const k = maxTotal / total;
    sorted = sorted.map(l => ({...l, fontSize: Math.max(24, Math.round((Number(l.fontSize) || hoursSize) * k))}));
    total = totalOf(sorted);
  }

  const rowCenterX = Number.isFinite(Number(options?.rowCenterX)) ? Number(options?.rowCenterX) : 0.5;
  let cursor = CANVAS * rowCenterX - total / 2;
  const placed = new Map<string, {x: number; y: number; w: number; h: number; fontSize: number}>();
  for (const layer of sorted) {
    const w = widthOf(layer);
    const fs = Number(layer.fontSize) || hoursSize;
    placed.set(layer.id, {
      x: (cursor + w / 2) / CANVAS,
      y: options?.preserveY ? (Number(layer.y) || 0.44) : 0.44,
      /* FX-2755：拆分时间每层都带与字号匹配的稳定布局盒；冒号不再靠默认 0.3×0.12 盒。 */
      w: layer.kind === 'text' ? Math.max(0.08, 0.32 * fs / CANVAS) : Math.max(0.12, w / CANVAS),
      h: Math.max(0.12, 1.15 * fs / CANVAS),
      fontSize: fs,
    });
    cursor += w + gap;
  }
  return layers.map(layer => (placed.has(layer.id) ? {...layer, ...placed.get(layer.id)} : layer));
}

/* ---------------- FX-2686：旧简易草稿默认字号一次性迁移到官方同量级 ---------------- */

function isSimpleDefaultSizeLayer(layer: Layer): boolean {
  if (!layer || typeof layer !== 'object' || (layer as any).sourceRef) return false;
  /* FX-2688：用户手动拖过字号（哪怕恰好拖到旧默认值 72/36/26）绝不自动放大；
     选了自定义字/官方字模的排版也视为人工调过，不参与旧默认字号迁移。 */
  if ((layer as any).fontSizeTouched === true || (layer as any).fontSizeManual === true) return false;
  if (layer.officialFont || layer.fontFamily || layer.fontFile || layer.fontId) return false;
  if (layer.added === true) return true;
  return /^(?:sloticon|[A-Za-z][A-Za-z0-9]*)-\d{13}-\d+$/.test(String(layer.id || ''));
}

/**
 * FX-2688：旧草稿的控件槽图标迁到独立图标层（iconOnly）。
 *
 * FX-2672 把控件槽拆成「数据层 + 独立图标层」之前，旧稿只有一层 kind:'slot'：
 * 图标配置写在数据层的 slotIcons 里；FX-2672~2682 之间的一些稿子则已经有独立图标层，
 * 但用户从数据层选图标时仍写进了数据层 slotIcons。两类统一兼容：
 *   · 数据层上的 slotIcons 合并进独立图标层（已有图标层优先，不覆盖用户更新的选择），
 *     并把数据层 slotIcons 清空；
 *   · 没有独立图标层的旧稿，就新建一个 iconOnly 图标层（保留原图标配置、显示/隐藏状态、
 *     字号/颜色/指标），按 Link 4px 间距摆在数据层左侧；
 *   · 数据层 slotShowIcon 统一成 false（与新建拆分数据层同形，面板开关仍由图标层可见性驱动）。
 * 幂等：数据层 slotIcons 清空后第二次调用原样返回同一对象。
 */
export function migrateSlotIconsToIconLayers(design: EditorDesign): EditorDesign {
  if (!design || typeof design !== 'object') return design;
  const migrateList = (list: Layer[]): {layers: Layer[]; changed: boolean} => {
    if (!Array.isArray(list) || !list.length) return {layers: list, changed: false};
    let next = list.slice();
    let changed = false;
    for (let i = 0; i < next.length; i += 1) {
      const layer = next[i];
      if (!layer || layer.kind !== 'slot' || layer.iconOnly === true) continue;
      /* 只迁简易编辑器新建的控件槽；官方导入层（sourceRef / 非 added）保持原绑定。 */
      if ((layer as any).sourceRef) continue;
      if (layer.added !== true && !/^slot(?:icon)?-\d{13}-\d+$/.test(String(layer.id || ''))) continue;
      const rawIcons = layer.slotIcons && typeof layer.slotIcons === 'object' && !Array.isArray(layer.slotIcons)
        ? layer.slotIcons
        : null;
      const hasIcons = Boolean(rawIcons && Object.keys(rawIcons).length);
      const needsFlagFix = layer.slotShowIcon !== false;
      if (!hasIcons && !needsFlagFix) continue;
      /* 只有数据层上没有图标且开关本来就已经是 false 才完全跳过；否则统一把
         slotShowIcon 归一成 false（图标显示由独立图标层 visible 表达）。 */
      changed = true;
      const dataLayer: Layer = {...layer, slotIcons: {}, slotShowIcon: false};
      const sibIdx = next.findIndex((l, j) => j !== i && l && l.kind === 'slot' && l.iconOnly === true);
      if (sibIdx >= 0) {
        const sib = next[sibIdx];
        const siblingIcons = sib.slotIcons && typeof sib.slotIcons === 'object' && !Array.isArray(sib.slotIcons)
          ? sib.slotIcons
          : {};
        const mergedIcons = hasIcons ? {...rawIcons, ...siblingIcons} : siblingIcons;
        const wantVisible = layer.slotShowIcon === true || layer.visible === false ? (layer.visible === false ? false : true) : sib.visible;
        next[i] = dataLayer;
        next[sibIdx] = {
          ...sib,
          slotIcons: mergedIcons,
          slotMetrics: Array.isArray(sib.slotMetrics) && sib.slotMetrics.length
            ? sib.slotMetrics
            : dataLayer.slotMetrics,
          slotPreview: sib.slotPreview || dataLayer.slotPreview || 'steps',
          ...(hasIcons || layer.slotShowIcon === true
            ? {visible: wantVisible, slotShowIcon: true}
            : null),
        };
        continue;
      }
      /* 没有独立图标层：旧单层控件槽 → 数据层 + 新独立图标层。 */
      next[i] = dataLayer;
      const createdBase = makeSlotIconLayer({...layer, slotShowIcon: false}, next.length + 1);
      const legacyVisible = layer.visible !== false && layer.slotShowIcon !== false;
      const created: Layer = {
        ...createdBase,
        id: `sloticon-${String(layer.id || `slot-${i}`)}`,
        visible: legacyVisible,
        slotShowIcon: true,
        slotIcons: hasIcons ? JSON.parse(JSON.stringify(rawIcons)) : {},
        slotMetrics: dataLayer.slotMetrics,
        slotPreview: dataLayer.slotPreview || createdBase.slotPreview,
        color: dataLayer.color || createdBase.color,
        fontSize: dataLayer.fontSize || createdBase.fontSize,
        y: dataLayer.y,
      };
      next.push(created);
      next = layoutSplitMetricPair(next, dataLayer.id, created.id, 'slot');
    }
    return {layers: changed ? next : list, changed};
  };
  const layers = migrateList(design.layers || []);
  const aod = design.aod && Array.isArray(design.aod.layers)
    ? (() => {
      const res = migrateList(design.aod.layers);
      return res.changed ? {...design.aod, layers: res.layers} : design.aod;
    })()
    : design.aod;
  if (layers.layers === design.layers && aod === design.aod) return design;
  return {
    ...design,
    layers: layers.layers,
    ...(aod !== design.aod ? {aod} : null),
  };
}

function migrateLayerList(layers: Layer[]): {layers: Layer[]; changed: boolean; migrated: Set<string>} {
  if (!Array.isArray(layers)) return {layers, changed: false, migrated: new Set()};
  let changed = false;
  const migrated = new Set<string>();
  const out = layers.map(layer => {
    if (!isSimpleDefaultSizeLayer(layer)) return layer;
    const fs = Number(layer.fontSize);
    if (!Number.isFinite(fs)) return layer;
    let nextFs = 0;
    if (layer.kind === 'text' && layer.textLocked === true) {
      if (String(layer.text || '').trim() === ':' && [72, 56].includes(fs)) nextFs = KIND_META.time.fontSize;
      else if (String(layer.text || '').trim() === '/' && [26, 22, 20, 40, 48].includes(fs)) nextFs = KIND_META.date.fontSize;
    } else {
      const legacy = LEGACY_DEFAULT_FONT_SIZES[layer.kind];
      if (legacy && legacy.includes(fs)) nextFs = KIND_META[layer.kind]?.fontSize || 0;
    }
    if (!nextFs || nextFs === fs) return layer;
    changed = true;
    if (layer.id) migrated.add(layer.id);
    return {...layer, fontSize: nextFs};
  });
  return {layers: out, changed, migrated};
}

/**
 * FX-2686：2026-12-21 之前保存的简易草稿里，时间 / 日期 / 星期 / 步数 / 心率 / 控件的默认字号
 * 仍是旧小号（72 / 26 / 36）。载入时只迁移「仍然是旧默认值」的添加层（用户手动调过字号的一律不动），
 * 同时按新字号重排拆分后的日期行、时间行、数据+图标盒，避免字号变大后互相压住。
 * 只跑一次（design.simpleDefaultSizeVersion = 2），幂等。
 */
export function migrateSimpleDefaultSizes(design: EditorDesign): EditorDesign {
  if (!design || typeof design !== 'object') return design;
  if ((design as any).simpleDefaultSizeVersion >= SIMPLE_DEFAULT_SIZE_VERSION) return design;

  const apply = (list: Layer[]): Layer[] => {
    const oldLayers = Array.isArray(list) ? list : [];
    const result = migrateLayerList(oldLayers);
    if (!result.changed) return oldLayers;
    let out = result.layers;
    const oldById = new Map(oldLayers.map(l => [String(l.id || ''), l]));
    const migrated = result.migrated;

    /* 1) 拆分日期行：按新字号重排（保留原行水平中心与每个部件自己的 y）。 */
    const dateIds = new Set([...migrated].filter(id => {
      const l = out.find(x => String(x.id || '') === id);
      if (!l) return false;
      return (l.kind === 'date' && (l.datePart === 'month' || l.datePart === 'day'))
        || l.kind === 'weekday' || (l.kind === 'text' && String(l.text || '').trim() === '/');
    }));
    if (dateIds.size) {
      let minLeft = Infinity;
      let maxRight = -Infinity;
      for (const id of dateIds) {
        const old = oldById.get(id);
        if (!old || !Number.isFinite(Number(old.x))) continue;
        const w = Number(old.w) > 0 ? Number(old.w) : 0.12;
        minLeft = Math.min(minLeft, Number(old.x) - w / 2);
        maxRight = Math.max(maxRight, Number(old.x) + w / 2);
      }
      const centerX = Number.isFinite(minLeft) && Number.isFinite(maxRight) ? (minLeft + maxRight) / 2 : 0.5;
      out = layoutSplitDateRow(out, dateIds, centerX, {preserveY: true});
    }

    /* 2) 拆分时间行：只在确实迁移了时/分/秒/冒号时重排（保留原中心与自定义字号差异）。 */
    const timeIds = new Set([...migrated].filter(id => {
      const l = out.find(x => String(x.id || '') === id);
      if (!l) return false;
      return l.kind === 'hours' || l.kind === 'minutes' || l.kind === 'seconds'
        || (l.kind === 'text' && String(l.text || '').trim() === ':');
    }));
    if (timeIds.size && out.some(l => l.kind === 'hours') && out.some(l => l.kind === 'minutes')) {
      const oldTimeParts = oldLayers.filter(l => timeIds.has(String(l.id || '')) && Number.isFinite(Number(l.x)));
      let centerX = 0.5;
      if (oldTimeParts.length) {
        const canvas = 466;
        const oldWidth = (l: Layer) => (l.kind === 'text'
          ? Math.max(8, (Number(l.fontSize) || 72) * 0.34)
          : Math.max(20, 2 * (Number(l.fontSize) || 72) * 0.58));
        let minLeft = Infinity;
        let maxRight = -Infinity;
        for (const l of oldTimeParts) {
          minLeft = Math.min(minLeft, Number(l.x) * canvas - oldWidth(l) / 2);
          maxRight = Math.max(maxRight, Number(l.x) * canvas + oldWidth(l) / 2);
        }
        if (Number.isFinite(minLeft) && Number.isFinite(maxRight)) centerX = (minLeft + maxRight) / 2 / canvas;
      }
      out = layoutSplitTimeRow(out, {rowCenterX: centerX, preserveY: true, syncFont: false});
    }

    /* 3) 拆分指标（数据层 + 独立图标层）：字号变大后盒宽同步放大，左缘/图标间隙保持。 */
    for (const kind of SPLIT_METRIC_KINDS) {
      const data = out.find(l => l.kind === kind && l.iconOnly !== true && migrated.has(String(l.id || '')));
      if (!data) continue;
      const oldData = oldById.get(String(data.id || ''));
      const newBox = splitMetricDataBox(kind, Number(data.fontSize) || 36);
      const oldW = Number(oldData?.w);
      const oldH = Number(oldData?.h);
      const dataX = Number.isFinite(oldW) && oldW > 0 ? Number(data.x) + (newBox.w - oldW) / 2 : Number(data.x);
      out = out.map(l => (l.id === data.id ? {
        ...l,
        w: newBox.w,
        h: Number.isFinite(oldH) && oldH > 0 ? Math.max(newBox.h, oldH) : newBox.h,
        x: Number.isFinite(dataX) ? dataX : l.x,
      } : l));
      const icon = out.find(l => l.kind === kind && l.iconOnly === true);
      if (icon && migrated.has(String(icon.id || ''))) {
        const oldIcon = oldById.get(String(icon.id || ''));
        const iconBox = splitMetricIconBox(kind, Number(icon.fontSize) || Number(data.fontSize) || 36);
        const oldIW = Number(oldIcon?.w);
        const side = iconBox.w;
        const sideSign = Number(icon.x) <= Number(data.x) ? -1 : 1;
        const iconX = Number.isFinite(oldIW) && oldIW > 0 ? Number(icon.x) + sideSign * (side - oldIW) / 2 : Number(icon.x);
        out = out.map(l => (l.id === icon.id ? {
          ...l,
          w: side,
          h: iconBox.h,
          x: Number.isFinite(iconX) ? iconX : l.x,
        } : l));
      }
    }
    return out;
  };

  const layers = apply(design.layers || []);
  const aod = design.aod && Array.isArray(design.aod.layers)
    ? {...design.aod, layers: apply(design.aod.layers)}
    : design.aod;
  return {
    ...design,
    layers,
    ...(aod && aod !== design.aod ? {aod} : null),
    ...( {simpleDefaultSizeVersion: SIMPLE_DEFAULT_SIZE_VERSION} as any),
  } as EditorDesign;
}

/**
 * FX-2783：修复「控件槽/指标独立图标被误拉成巨大图标」的旧稿。
 *
 * 背景：2026-12-28 前四角把手的 44×44 触摸区以选框角点为中心，小图标四个角一铺就把整个
 * 图标盖满 —— 用户想拖动，实际命中缩放，一路被拉成 0.39 屏宽（大迫杰.zip 的 ctl_hr 152×152，
 * 装到表上是一颗占掉 1/3 屏、下端还被表盘裁掉的大心形）。
 * 把手已改为只占角外区域；这里把已经被拉坏的旧稿收回合理尺寸：
 *   · 控件槽图标最大 1.25× 默认图标盒（字号 48 → 约 54px@390，与官方 37px 图标同量级）；
 *   · 步数 / 心率 / 卡路里图标最大 1.75× 默认盒；
 *   · 缩小时保持中心不动，并把中心夹回屏内，避免缩完仍挂在屏外被裁。
 * 幂等：没超限的图层原样返回（对象都不换）。
 */
export function repairOversizedIconLayers(design: EditorDesign): EditorDesign {
  if (!design || typeof design !== 'object') return design;
  const repairList = (list: Layer[]): {layers: Layer[]; changed: boolean} => {
    if (!Array.isArray(list) || !list.length) return {layers: list, changed: false};
    let changed = false;
    const out = list.map(layer => {
      if (!layer || layer.iconOnly !== true) return layer;
      const kind = String(layer.kind || '');
      if (!['slot', 'steps', 'heart', 'calories'].includes(kind)) return layer;
      const w = Number(layer.w);
      const h = Number(layer.h);
      if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) return layer;
      const fs = Math.max(8, Number(layer.fontSize) || KIND_META[kind as LayerKind]?.fontSize || 36);
      const base = splitMetricIconBox(kind as LayerKind, fs);
      const ratio = kind === 'slot' ? 1.25 : 1.75;
      const capW = Math.min(1, base.w * ratio);
      const capH = Math.min(1, base.h * ratio);
      if (w <= capW + 1e-6 && h <= capH + 1e-6) return layer;
      const nw = Math.min(w, capW);
      const nh = Math.min(h, capH);
      const rawX = Number(layer.x);
      const rawY = Number(layer.y);
      const cx = Number.isFinite(rawX) ? rawX : 0.5;
      const cy = Number.isFinite(rawY) ? rawY : 0.5;
      const nx = Math.min(1 - nw / 2, Math.max(nw / 2, cx));
      const ny = Math.min(1 - nh / 2, Math.max(nh / 2, cy));
      changed = true;
      return {...layer, w: nw, h: nh, x: nx, y: ny};
    });
    return changed ? {layers: out, changed: true} : {layers: list, changed: false};
  };
  const main = repairList(design.layers || []);
  const aodLayers = design.aod?.layers ? repairList(design.aod.layers) : null;
  if (!main.changed && !aodLayers?.changed) return design;
  return {
    ...design,
    ...(main.changed ? {layers: main.layers} : null),
    ...(aodLayers?.changed && design.aod ? {aod: {...design.aod, layers: aodLayers.layers}} : null),
  };
}
