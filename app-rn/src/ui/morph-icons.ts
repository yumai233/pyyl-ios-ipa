/**
 * morph-icons.ts — 项目自有图标（可形变），替代 App 里那一小撮 Google Material Symbols。
 *
 * 为什么不是 Material：站长 2026-12-09「整个网页/App 的图标不应该用 Google material，
 * 要用之前那款可动态变换的图标，元素到元素、图标到图标之间能形变」。
 *
 * 设计约束（与 morphicons 同一条思路，但这里是**纯数据 + 纯函数**，Hermes 能跑）：
 *   · 同一条 `template` 的两组数字 = 同一拓扑，可逐数字插值（真正的形状形变）；
 *   · 只靠旋转就能得到的（+ → ×、⌄ → ⌃）不复制第二份路径，记 rotation；
 *   · 覆盖不到的语义仍允许回退 Material（站长原话「没办法覆盖的话，再采用 material」）。
 *
 * 许可：本项目自有路径数据（手绘 24×24，圆角端点用 evenodd/填充模拟），无第三方来源。
 */

/** 一套 24×24 路径里的绘制样式（自家图标统一用填充；轮廓用 evenodd）。 */
export type MorphPaint = {
  d: string;
  fillRule?: 'evenodd' | 'nonzero';
};

/** 模板 + 数字：`M 11 4 H 13 …`，`template` 用 `$` 占位数字。 */
export type MorphShape = {
  template: string;
  values: number[];
};

const num = (value: number): string => String(Math.round(value * 1000) / 1000);

export function shapeToPath(shape: MorphShape): string {
  let index = 0;
  return shape.template.replace(/\$/g, () => num(shape.values[index++] ?? 0));
}

export function shapeFromPath(template: string, d: string): MorphShape {
  const values = (d.match(/-?\d*\.?\d+/g) ?? []).map(Number);
  return { template, values };
}

/** 两套同拓扑形状插值：只插数字，命令一个都不改。 */
export function lerpShape(a: MorphShape, b: MorphShape, t: number): MorphShape {
  const clamped = Math.min(1, Math.max(0, t));
  if (a.values.length !== b.values.length) return clamped < 0.5 ? a : b;
  return {
    template: a.template,
    values: a.values.map((value, index) => value + (b.values[index] - value) * clamped),
  };
}

export function lerpPath(a: MorphShape, b: MorphShape, t: number): string {
  return shapeToPath(lerpShape(a, b, clamped01(t)));
}

function clamped01(t: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
}

/* ------------------------------------------------------------
   1. 同拓扑可形变对（+ ↔ −；未来可再加 ✕ ↔ ✓ 之类）
   ------------------------------------------------------------ */

const PLUS_TEMPLATE = 'M $ $ H $ V $ H $ V $ H $ V $ H $ V $ H $ Z';

/** + 形：竖条 11–13，横条 11–13。 */
export const PLUS_SHAPE: MorphShape = {
  template: PLUS_TEMPLATE,
  values: [10.5, 4, 13.5, 10.5, 20, 13.5, 13.5, 20, 10.5, 13.5, 4, 10.5, 10.5],
};

/** − 形：把竖条的四个点压到同一高度（拓扑不变，形变连续）。 */
export const MINUS_SHAPE: MorphShape = {
  template: PLUS_TEMPLATE,
  values: [10.5, 10.5, 13.5, 10.5, 20, 13.5, 13.5, 10.5, 10.5, 10.5, 4, 10.5, 10.5],
};

/** × 形 = + 形整体转 45°（站长原话：旋转就能得到）。 */
export const CLOSE_ROTATION_DEG = 45;

/* ------------------------------------------------------------
   2. 自家图标路径（24×24）
   ------------------------------------------------------------ */

export const MORPH_PATHS: Record<string, MorphPaint> = {
  plus: { d: shapeToPath(PLUS_SHAPE) },
  minus: { d: shapeToPath(MINUS_SHAPE) },
  close: { d: shapeToPath(PLUS_SHAPE) },
  chevronDown: { d: 'M6.3 8.6 L12 14.3 L17.7 8.6 L19 9.9 L12 16.9 L5 9.9 Z' },
  chevronUp: { d: 'M6.3 15.4 L12 9.7 L17.7 15.4 L19 14.1 L12 7.1 L5 14.1 Z' },
  chevronRight: { d: 'M8.6 5 L14.3 12 L8.6 19 L9.9 20.3 L17.1 12 L9.9 3.7 Z' },
  play: { d: 'M8 5 L19 12 L8 19 Z' },
  pause: { d: 'M7 5 H10 V19 H7 Z M14 5 H17 V19 H14 Z' },
  menu: { d: 'M4 7 H20 V9 H4 Z M4 11 H20 V13 H4 Z M4 15 H20 V17 H4 Z' },
  dots: { d: 'M5 11 H8 V14 H5 Z M11 11 H14 V14 H11 Z M17 11 H20 V14 H17 Z' },
  check: { d: 'M9.2 16.3 L4.9 12 L3.5 13.4 L9.2 19.1 L20.5 7.8 L19.1 6.4 Z' },
  search: { d: 'M10.5 4 A6.5 6.5 0 1 0 10.5 17 A6.5 6.5 0 0 0 10.5 4 Z M10.5 6 A4.5 4.5 0 1 1 10.5 15 A4.5 4.5 0 0 1 10.5 6 Z M15.6 14.2 L20.6 19.2 L19.2 20.6 L14.2 15.6 Z', fillRule: 'evenodd' },
  pen: {
    d: 'M4 17.2 V20 H6.8 L17.5 9.3 L14.7 6.5 Z M15.9 5.3 L18.7 8.1 L20.2 6.6 C20.6 6.2 20.6 5.6 20.2 5.2 L18.8 3.8 C18.4 3.4 17.8 3.4 17.4 3.8 Z',
  },
  heart: {
    d: 'M12 20.2 L10.5 18.9 C5.6 14.5 2.5 11.7 2.5 8.3 C2.5 5.6 4.6 3.5 7.3 3.5 C8.8 3.5 10.2 4.2 12 6 C13.8 4.2 15.2 3.5 16.7 3.5 C19.4 3.5 21.5 5.6 21.5 8.3 C21.5 11.7 18.4 14.5 13.5 18.9 Z',
    fillRule: 'evenodd',
  },
  heartFilled: {
    d: 'M12 20.2 L10.5 18.9 C5.6 14.5 2.5 11.7 2.5 8.3 C2.5 5.6 4.6 3.5 7.3 3.5 C8.8 3.5 10.2 4.2 12 6 C13.8 4.2 15.2 3.5 16.7 3.5 C19.4 3.5 21.5 5.6 21.5 8.3 C21.5 11.7 18.4 14.5 13.5 18.9 Z',
  },
  star: {
    d: 'M12 3.2 L14.7 8.9 L20.9 9.8 L16.4 14.1 L17.5 20.3 L12 17.3 L6.5 20.3 L7.6 14.1 L3.1 9.8 L9.3 8.9 Z M12 6.6 L10.8 9.2 L8 9.6 L10 11.5 L9.5 14.3 L12 12.9 L14.5 14.3 L14 11.5 L16 9.6 L13.2 9.2 Z',
    fillRule: 'evenodd',
  },
  eye: {
    d: 'M12 5 C7 5 3.4 8.6 2 12 C3.4 15.4 7 19 12 19 C17 19 20.6 15.4 22 12 C20.6 8.6 17 5 12 5 Z M12 7.2 A4.8 4.8 0 1 0 12 16.8 A4.8 4.8 0 0 0 12 7.2 Z M12 9.6 A2.4 2.4 0 1 1 12 14.4 A2.4 2.4 0 0 1 12 9.6 Z',
    fillRule: 'evenodd',
  },
  starFilled: {
    d: 'M12 3.2 L14.7 8.9 L20.9 9.8 L16.4 14.1 L17.5 20.3 L12 17.3 L6.5 20.3 L7.6 14.1 L3.1 9.8 L9.3 8.9 Z',
  },
  eyeOff: {
    d: 'M3 4.3 L4.4 2.9 L21.1 19.6 L19.7 21 Z M12 5 C17 5 20.6 8.6 22 12 C21.2 14.1 19.9 16 18.2 17.4 L16.6 15.8 C17.9 14.7 18.9 13.4 19.6 12 C18.2 9.6 15.4 7.2 12 7.2 C11 7.2 10.1 7.4 9.2 7.7 L7.6 6.1 C8.9 5.4 10.4 5 12 5 Z M5.8 6.6 L7.4 8.2 C6.1 9.3 5.1 10.6 4.4 12 C5.8 14.4 8.6 16.8 12 16.8 C13 16.8 13.9 16.6 14.8 16.3 L16.4 17.9 C15.1 18.6 13.6 19 12 19 C7 19 3.4 15.4 2 12 C2.8 9.9 4.1 8 5.8 6.6 Z',
    fillRule: 'evenodd',
  },
};

/** 形变方式：path = 同拓扑插值；rotate = 同一路径转角度；fade = 两路交叉淡化。 */
export type MorphMode =
  | { kind: 'path'; from: MorphShape; to: MorphShape }
  | { kind: 'rotate'; from: string; to: string; degFrom: number; degTo: number }
  | { kind: 'fade'; from: string; to: string };

/**
 * 已登记的形变对（键 = `from->to`）。**不许乱加**：path 模式必须同拓扑，
 * 否则 `lerpShape` 会退化成半程跳变（测试会判红）。
 */
export const MORPH_PAIRS: Record<string, MorphMode> = {
  'plus->minus': {kind: 'path', from: PLUS_SHAPE, to: MINUS_SHAPE},
  'minus->plus': {kind: 'path', from: MINUS_SHAPE, to: PLUS_SHAPE},
  'plus->close': {kind: 'rotate', from: 'plus', to: 'plus', degFrom: 0, degTo: CLOSE_ROTATION_DEG},
  'close->plus': {kind: 'rotate', from: 'plus', to: 'plus', degFrom: CLOSE_ROTATION_DEG, degTo: 0},
  'chevronDown->chevronUp': {kind: 'rotate', from: 'chevronDown', to: 'chevronDown', degFrom: 0, degTo: 180},
  'chevronUp->chevronDown': {kind: 'rotate', from: 'chevronDown', to: 'chevronDown', degFrom: 180, degTo: 0},
  'chevronRight->chevronDown': {kind: 'rotate', from: 'chevronRight', to: 'chevronRight', degFrom: 0, degTo: 90},
  'heart->heartFilled': {kind: 'fade', from: 'heart', to: 'heartFilled'},
  'heartFilled->heart': {kind: 'fade', from: 'heartFilled', to: 'heart'},
  'star->starFilled': {kind: 'fade', from: 'star', to: 'star'},
  'eye->eyeOff': {kind: 'fade', from: 'eye', to: 'eyeOff'},
  'eyeOff->eye': {kind: 'fade', from: 'eyeOff', to: 'eye'},
  'play->pause': {kind: 'fade', from: 'play', to: 'pause'},
  'pause->play': {kind: 'fade', from: 'pause', to: 'play'},
  'pen->close': {kind: 'fade', from: 'pen', to: 'close'},
  'close->pen': {kind: 'fade', from: 'close', to: 'pen'},
};

export function morphModeFor(from: string, to: string): MorphMode | null {
  return MORPH_PAIRS[`${from}->${to}`] ?? null;
}

export function customPaintFor(name: string, filled = false): MorphPaint | null {
  if (filled) {
    if (name === 'heart') return MORPH_PATHS.heartFilled;
    if (name === 'star') return MORPH_PATHS.starFilled;
  }
  return MORPH_PATHS[name] ?? null;
}
