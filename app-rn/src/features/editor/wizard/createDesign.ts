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
  date: {name: '日期', fontSize: 18, color: '#6E675C'},
  steps: {name: '步数', fontSize: 20, color: '#1A1A1A'},
  calories: {name: '卡路里', fontSize: 20, color: '#FF5A1F'},
  weekday: {name: '星期', fontSize: 18, color: '#6E675C'},
  heart: {name: '心率', fontSize: 20, color: '#B3261E'},
  battery: {name: '电量', fontSize: 18, color: '#1A1A1A'},
  progress: {name: '进度', fontSize: 18, color: '#FF5A1F'},
  slot: {name: '控件槽', fontSize: 20, color: '#1A1A1A'},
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

/* FX-2178：新增元素时找一个不与现有元素重叠的位置（网页 placeNewComponentBox 同一口径：
   5×5 候选点、按离圆心距离排序、取重叠面积最小的位置）。 */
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

  /* 网页是 ±120 / ±60 / 0 母版像素（466 母版）；这里换成归一化。 */
  const step = 60 / 466;
  const offsets = [-2, -1, 0, 1, 2].map(n => n * step);
  const spots: {x: number; y: number}[] = [];
  for (const dy of offsets) for (const dx of offsets) spots.push({x: 0.5 + dx, y: 0.5 + dy});
  spots.sort((a, b) => Math.hypot(a.x - 0.5, a.y - 0.5) - Math.hypot(b.x - 0.5, b.y - 0.5));
  /* 大组件（时间）优先留在中轴上，避免把表盘切得乱七八糟。 */
  const large = layer.kind === 'time' || layer.kind === 'hours' || layer.kind === 'minutes';
  const ordered = large
    ? [{x: 0.5, y: 0.44}, {x: 0.5, y: 0.3}, {x: 0.5, y: 0.6}, ...spots]
    : spots;

  const others = layers.map(boxOf);
  let best = layer;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const spot of ordered) {
    const probe = {...layer, x: Math.min(0.92, Math.max(0.08, spot.x)), y: Math.min(0.92, Math.max(0.08, spot.y))};
    const box = boxOf(probe);
    const cost = others.reduce((sum, other) => sum + overlapArea(box, other), 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = probe;
      if (cost === 0) break;
    }
  }
  return best;
}

export function makeLayer(kind: LayerKind, index: number): Layer {
  const meta = KIND_META[kind];
  return {
    id: `${kind}-${Date.now()}-${index}`,
    kind,
    name: `${meta.name}${index > 1 ? ` ${index}` : ''}`,
    x: 0.5,
    y: 0.4 + Math.min(index, 4) * 0.08,
    scale: 1,
    rotation: 0,
    opacity: 1,
    visible: true,
    fontSize: meta.fontSize,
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
  const time = {...makeLayer('time', 1), color: '#FFFFFF'};
  return {
    id: `draft-${Date.now()}`,
    name: '未命名表盘',
    targetId: target.id,
    /* FX-2178：默认黑底（网页同款），需要别的颜色在「选壁纸」里改。 */
    palette: ['#000000', '#000000'],
    backgroundGradient: {enabled: false, from: '#000000', to: '#000000', angle: 45, type: 'linear'},
    layers: [time],
    aod: {mode: 'follow', backgroundColor: '#000000', layers: []},
    updatedAt: new Date().toISOString(),
  };
}

export function initialLayers(): Layer[] {
  return [makeLayer('time', 1)];
}
