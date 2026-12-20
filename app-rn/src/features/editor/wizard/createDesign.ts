import type {EditorDesign, Layer, LayerKind, WatchTarget} from '../../../domain/types';
import {WATCH_TARGETS} from '../../../domain/fixtures';
import {normalizeTargetId} from '../../../engine/targetId';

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
  time: {name: '时间', fontSize: 72, color: '#1A1A1A'},
  hours: {name: '小时', fontSize: 72, color: '#1A1A1A'},
  minutes: {name: '分钟', fontSize: 72, color: '#1A1A1A'},
  seconds: {name: '秒', fontSize: 56, color: '#1A1A1A'},
  /* FX-2631：动态数据默认字号按真表可读口径（原 18/20 在 416 上只有 15×21 px 帧，表上像噪点）。
     对应官方模板 800 母版 46–56（÷1.716 ≈ 27–33）；日期/电量 22–26。字重仍保持 400（FX-2267）。 */
  date: {name: '日期', fontSize: 26, color: '#6E675C'},
  steps: {name: '步数', fontSize: 36, color: '#1A1A1A'},
  calories: {name: '卡路里', fontSize: 36, color: '#FF5A1F'},
  weekday: {name: '星期', fontSize: 24, color: '#6E675C'},
  heart: {name: '心率', fontSize: 36, color: '#B3261E'},
  battery: {name: '电量', fontSize: 28, color: '#1A1A1A'},
  progress: {name: '进度', fontSize: 26, color: '#FF5A1F'},
  slot: {name: '控件槽', fontSize: 36, color: '#1A1A1A'},
  text: {name: '文字', fontSize: 22, color: '#1A1A1A'},
  shape: {name: '形状', fontSize: 22, color: '#FF5A1F'},
  image: {name: '图片', fontSize: 22, color: '#90897C'},
  bgImage: {name: '后景图', fontSize: 22, color: '#90897C'},
};

export const SINGLETON_KINDS: LayerKind[] = ['time', 'date', 'steps', 'heart', 'battery', 'slot'];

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
export function placeLayer(layers: Layer[], layer: Layer): Layer {
  const boxOf = (l: Layer) => {
    const text = String(l.text || l.name || '');
    const h =
      l.kind === 'image' || l.kind === 'bgImage' || l.kind === 'shape'
        ? l.h ?? 0.3
        : Math.min(0.3, Math.max(0.06, ((l.fontSize || 20) / 466) * 1.5));
    const w =
      l.kind === 'image' || l.kind === 'bgImage' || l.kind === 'shape'
        ? l.w ?? 0.3
        : Math.min(0.92, Math.max(0.14, (text.length * (l.fontSize || 20) * 0.55) / 466));
    return {x: l.x - w / 2, y: l.y - h / 2, w, h};
  };
  const overlapArea = (a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>) => {
    const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return x * y;
  };
  /* 四角都在圆内（留 0.5% 边），与网页 `boxInsideDial` 同一判据。 */
  const insideDial = (box: ReturnType<typeof boxOf>) => {
    const r = 0.5 - 0.005;
    return [
      [box.x, box.y],
      [box.x + box.w, box.y],
      [box.x, box.y + box.h],
      [box.x + box.w, box.y + box.h],
    ].every(([px, py]) => Math.hypot(px - 0.5, py - 0.5) <= r);
  };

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
    ...(kind === 'date' || kind === 'weekday' ? {dateLanguage: 'chinese'} : null),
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
        ? 'MM月DD日'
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
    aod: {mode: 'custom', backgroundColor: '#000000', layers: []},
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
export function layoutSplitTimeRow(layers: Layer[]): Layer[] {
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
  /* 冒号与数字同字号/同字体，才不会看起来「粘在数字上」。 */
  sorted = sorted.map(l =>
    l.kind === 'text'
      ? {
          ...l,
          fontSize: hoursSize,
          color: big?.color ?? l.color,
          fontFamily: big?.fontFamily ?? l.fontFamily,
          fontWeight: big?.fontWeight ?? l.fontWeight,
          officialFont: big?.officialFont ?? l.officialFont,
        }
      : l,
  );
  const widthOf = (l: Layer) =>
    l.kind === 'text'
      ? Math.max(8, (Number(l.fontSize) || hoursSize) * 0.34)
      : Math.max(20, 2 * (Number(l.fontSize) || hoursSize) * 0.58);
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

  let cursor = (CANVAS - total) / 2;
  const placed = new Map<string, {x: number; y: number; fontSize: number}>();
  for (const layer of sorted) {
    const w = widthOf(layer);
    placed.set(layer.id, {
      x: (cursor + w / 2) / CANVAS,
      y: 0.44,
      fontSize: Number(layer.fontSize) || hoursSize,
    });
    cursor += w + gap;
  }
  return layers.map(layer => (placed.has(layer.id) ? {...layer, ...placed.get(layer.id)} : layer));
}
