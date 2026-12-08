import type {EditorDesign, Layer, LayerKind, WatchTarget} from '../../../domain/types';
import {WATCH_TARGETS} from '../../../domain/fixtures';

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
  return WATCH_TARGETS.find(t => t.id === id) ?? WATCH_TARGETS[1];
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
    ...(kind === 'image' || kind === 'bgImage' ? {w: 0.3, h: 0.3, imageLayer: kind === 'bgImage' ? 'background' : 'foreground'} : null),
  };
}

export function createBlankDesign(targetId = 'pace-4'): EditorDesign {
  const target = targetById(targetId);
  return {
    id: `draft-${Date.now()}`,
    name: '未命名表盘',
    targetId: target.id,
    palette: ['#FBF8F2', '#EFE6D6'],
    backgroundGradient: {enabled: false, from: '#FBF8F2', to: '#EFE6D6', angle: 45, type: 'linear'},
    layers: [makeLayer('time', 1)],
    aod: {mode: 'follow', backgroundColor: '#000000', layers: []},
    updatedAt: new Date().toISOString(),
  };
}

export function initialLayers(): Layer[] {
  return [makeLayer('time', 1)];
}
