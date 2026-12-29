/**
 * SimpleHit.mjs — 简易编辑器画布命中/选框几何 + 交互纯函数（无 RN 依赖）。
 *
 * FX-2664（2026-12-20）：点选热区按内容估算、小面积优先。
 * FX-2750（2026-12-23 第一轮画布交互重构）：
 *   - 选框/拖动/缩放/吸附统一使用 `boxSizeOfLayer`（与引擎 componentOfLayer 的 box 同口径），
 *     不再拿估算命中尺寸反盖真实设计尺寸；`hitSizeOfLayer` 只负责触摸热区估算；
 *   - 普通平移只做位置吸附，彻底删除尺寸引导 `nearestDragSizeTarget`；
 *   - 位置吸附带滞回 + 目标锁定：X/Y 独立、每轴只保留真正生效的参考线；
 *   - 用户主动四角缩放仍保留同尺寸/边缘辅助（nearestSameSize），与普通平移隔离。
 */

/**
 * 2026-12-26：安全区几何直接复用 CorosLink 0.1.76（MIT）`watchfaceEditorSnapping.ts:197-213`
 * 的 `watchfaceSafeAreaBounds`（默认 10% 内缩，公式逐行一致）。放在 SimpleHit 内部是因为多个
 * 生产 Babel 手势回归把 SimpleHit 当无依赖模块单独 eval；`SafeArea.mjs` 再统一 re-export。
 */
export const DEFAULT_SAFE_AREA_INSET_PERCENT = 10;

export function watchfaceSafeAreaBounds(width, height, insetPercent = DEFAULT_SAFE_AREA_INSET_PERCENT) {
  'worklet';
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const pct = Number.isFinite(Number(insetPercent)) ? Number(insetPercent) : DEFAULT_SAFE_AREA_INSET_PERCENT;
  const diameter = Math.max(0, Math.min(w, h));
  const inset = diameter * (Math.max(0, Math.min(25, pct)) / 100);
  const radius = Math.max(0, diameter / 2 - inset);
  const centerX = w / 2;
  const centerY = h / 2;
  return {
    x0: centerX - radius,
    y0: centerY - radius,
    x1: centerX + radius,
    y1: centerY + radius,
  };
}

function clampEngine01(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

/** 单字宽度估算（em）：CJK 1，数字/字母 0.58，冒号 0.34，空格 0.22，分隔符 0.42。 */
export function textEmOfChar(ch) {
  if (/[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(ch)) return 1;
  if (ch === ':') return 0.34;
  if (/\s/.test(ch)) return 0.22;
  if (/[\/\-.]/.test(ch)) return 0.42;
  return 0.58;
}

/** 日期层总宽度估算（em）：与 designFromEditor.componentsOfLayer 拆字口径一致。 */
export function dateFormatEm(layer) {
  const fmt = String((layer && layer.dateFormat) || '').trim() || 'MM/DD';
  if (fmt === 'weekday') return 2.15;
  let em = 0;
  for (let i = 0; i < fmt.length;) {
    if (fmt.startsWith('YYYY', i)) { em += 2.4; i += 4; continue; }
    if (fmt.startsWith('MM', i)) { em += 1.32; i += 2; continue; }
    if (fmt.startsWith('DD', i)) { em += 1.32; i += 2; continue; }
    if (fmt[i] === ' ') { em += 0.35; i += 1; continue; }
    em += textEmOfChar(fmt[i]);
    i += 1;
  }
  if (layer && layer.showWeekday) em += 0.35 + 2.15;
  return em > 0 ? em : 4.64;
}

/**
 * 图层真实设计盒（归一化 0~1，中心 = layer.x/y）。
 * 与 `designFromEditor.componentOfLayer` 的 box 口径逐项一致：
 *   w = max(0.01, clamp01(layer.w, fallback 0.3))
 *   h = max(0.01, clamp01(layer.h, fallback 0.12))
 * 选框、拖动盒、四角缩放、吸附与提交都必须走这里，不能再用估算值。
 */
export function boxSizeOfLayer(layer) {
  return {
    w: Math.max(0.01, clampEngine01(layer && layer.w, 0.3)),
    h: Math.max(0.01, clampEngine01(layer && layer.h, 0.12)),
  };
}

/**
 * 图层触摸热区估算（归一化 0~1，中心 = layer.x/y）。
 * 只用于「手指是否点到」的排序/热区扩大，不用于选框/缩放/提交的真实几何。
 */
export function hitSizeOfLayer(layer) {
  const kind = String((layer && layer.kind) || '');
  const isBox = kind === 'image' || kind === 'bgImage' || kind === 'shape';
  const rawW = Number(layer && layer.w);
  const rawH = Number(layer && layer.h);
  const hasW = Number.isFinite(rawW) && rawW > 0;
  const hasH = Number.isFinite(rawH) && rawH > 0;
  const clamp01 = (v) => Math.max(0.01, Math.min(1, v));
  if (isBox) return {w: hasW ? clamp01(rawW) : 0.3, h: hasH ? clamp01(rawH) : 0.12};
  if (hasW && hasH) return {w: clamp01(rawW), h: clamp01(rawH)};
  const fs = Math.max(4, Number(layer && layer.fontSize) || 20);
  if (layer && layer.iconOnly === true) {
    if (kind === 'battery') return {w: 0.075, h: 0.0375};
    const side = clamp01((fs * 1.08) / 466);
    return {w: side, h: side};
  }
  let em = 2.4;
  if (kind === 'text') {
    const text = String((layer && layer.text) ?? '文字');
    em = 0;
    for (const ch of text) em += textEmOfChar(ch);
    em = Math.max(0.3, em);
  } else if (kind === 'time') {
    em = layer && layer.showSeconds ? 4.16 : 2.62;
  } else if (kind === 'hours' || kind === 'minutes' || kind === 'seconds') {
    em = 1.16;
  } else if (kind === 'weekday') {
    em = 2.15;
  } else if (kind === 'date') {
    em = dateFormatEm(layer);
  } else if (
    kind === 'steps' || kind === 'calories' || kind === 'heart' ||
    kind === 'battery' || kind === 'slot' || kind === 'progress'
  ) {
    em = 3.6;
  }
  const estW = Math.max(0.06, (em * fs) / 466);
  const estH = Math.max(0.08, fs / 466);
  return {w: hasW ? clamp01(rawW) : clamp01(estW), h: hasH ? clamp01(rawH) : clamp01(estH)};
}

/**
 * 每层的触摸层级（面积更小的元素优先，同面积按图层先后）。
 * 只决定触摸派发顺序，与真实选框几何无关。
 */
export function hitZIndexOf(layers, rankOf) {
  const rank = typeof rankOf === 'function' ? rankOf : () => 1;
  const list = (Array.isArray(layers) ? layers : [])
    .map((layer, index) => {
      const hit = hitSizeOfLayer(layer);
      return {
        id: String((layer && layer.id) || ''),
        area: Math.max(1e-6, hit.w * hit.h),
        rank: Number(rank(layer)) || 0,
        index,
      };
    })
    .filter(item => item.id);
  list.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const byArea = b.area - a.area;
    if (Math.abs(byArea) > 1e-12) return byArea;
    return a.index - b.index;
  });
  const out = {};
  const base = 20;
  list.forEach((item, i) => {
    out[item.id] = base + i;
  });
  return out;
}

/** 交互阶段（互斥所有权）：供手势状态机与回归测试共用。 */
export const INTERACTION_PHASE = Object.freeze({
  IDLE: 0,
  PRESSED: 1,
  SELECTED: 2,
  DRAGGING: 3,
  RESIZING: 4,
  TRANSFORMING: 5,
  SETTLING: 6,
  CANCELLED: 7,
});

/** 普通拖动启动阈值（dp）：3~5dp；松手/取消恢复上一状态。 */
export const DRAG_ACTIVATE_DP = 4;
/** 位置吸附进入阈值（dp）：约 3~5dp。 */
export const SNAP_ENTER_DP = 4;
/** 位置吸附释放阈值（dp）：约 7~10dp（滞回，防止边界抖动）。 */
export const SNAP_RELEASE_DP = 8;

/** 普通移动提交：只输出 x/y 的归一化值；不做任何强制居中、不改尺寸/缩放/角度。 */
export function movePatchFromCanvas(xPx, yPx, size) {
  'worklet';
  const safeSize = Math.max(1, Number(size) || 1);
  const nx = Number(xPx) / safeSize;
  const ny = Number(yPx) / safeSize;
  return {
    x: Math.min(1, Math.max(0, Number.isFinite(nx) ? nx : 0)),
    y: Math.min(1, Math.max(0, Number.isFinite(ny) ? ny : 0)),
  };
}

/** 松手时是否形成可见移动：零位移/轻触不写撤销栈。 */
export function shouldCommitMove(startX, startY, endX, endY, minMovePx = 0.5) {
  'worklet';
  const dx = Math.abs(Number(endX) - Number(startX));
  const dy = Math.abs(Number(endY) - Number(startY));
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.max(dx, dy) >= minMovePx;
}

/** 主动缩放/旋转提交：只输出 scale/rotation，不触碰位置与尺寸盒。 */
export function transformPatchFromValues(scale, rotation) {
  'worklet';
  const s = Number(scale);
  const r = Number(rotation);
  return {
    scale: Number.isFinite(s) ? Math.min(3, Math.max(0.5, s)) : 1,
    rotation: Number.isFinite(r) ? r : 0,
  };
}

/**
 * 位置吸附目标（画布 px）：画布边/中线 + 其它可见层真实盒子的左/中/右、上/中/下。
 * 排除自身与无效盒；同坐标的目标值等价，不会改变吸附结果。
 */
export function snapTargetsFor(boxes, excludeId, size, safeAreaInsetPercent = DEFAULT_SAFE_AREA_INSET_PERCENT) {
  'worklet';
  const safeSize = Number(size) || 0;
  const vLines = [safeSize / 2, 0, safeSize];
  const hLines = [safeSize / 2, 0, safeSize];
  /* 2026-12-26：对齐 CorosLink `watchfaceSafeAreaBounds` 的 safe-area 吸附 —— 安全区左右边进竖线、
     上下边进横线；nearestSnapWithHysteresis 会把图层左/右边（上/下边）分别贴到 x0/x1（y0/y1）。 */
  const safeArea = watchfaceSafeAreaBounds(safeSize, safeSize, safeAreaInsetPercent);
  vLines.push(safeArea.x0, safeArea.x1);
  hLines.push(safeArea.y0, safeArea.y1);
  const widths = [];
  const heights = [];
  const list = Array.isArray(boxes) ? boxes : [];
  for (let i = 0; i < list.length; i += 1) {
    const b = list[i];
    if (!b || b.id === excludeId) continue;
    if (!Number.isFinite(b.cx) || !Number.isFinite(b.cy)) continue;
    if (!Number.isFinite(b.w) || !Number.isFinite(b.h) || b.w <= 0 || b.h <= 0) continue;
    vLines.push(b.cx - b.w / 2, b.cx, b.cx + b.w / 2);
    hLines.push(b.cy - b.h / 2, b.cy, b.cy + b.h / 2);
    widths.push(b.w);
    heights.push(b.h);
  }
  return {vLines, hLines, widths, heights};
}

/**
 * 带滞回 + 目标锁定的位置吸附（单轴，纯函数）。
 *
 * - 当前已锁定 `lockLine / lockEdge`（edge: 0=左/上边，1=中心，2=右/下边）时，
 *   只要原始位置离锁定线不超过 `releaseThreshold`，就继续贴住它；
 *   超过释放阈值才解锁并重新搜索，防止相邻目标争夺导致参考线乱跳。
 * - 未锁定时只搜索距离 <= `enterThreshold` 的最近目标。
 * - 返回 `delta` 供 worklet 直接加到原始中心坐标；不改写起始值、不累积。
 */
export function nearestSnapWithHysteresis(
  rawCenter,
  halfSize,
  lines,
  lockLine,
  lockEdge,
  enterThreshold,
  releaseThreshold,
) {
  'worklet';
  const center = Number(rawCenter);
  const half = Math.max(0, Number(halfSize) || 0);
  const list = Array.isArray(lines) ? lines : [];
  if (!Number.isFinite(center)) return {delta: 0, line: -1, edge: -1, locked: false};
  const lockedLine = Number(lockLine);
  const lockedEdge = Number(lockEdge);
  if (Number.isFinite(lockedLine) && lockedLine >= 0 && (lockedEdge === 0 || lockedEdge === 1 || lockedEdge === 2)) {
    const lockedOffset = lockedEdge === 0 ? -half : lockedEdge === 2 ? half : 0;
    const candidate = center + lockedOffset;
    const delta = lockedLine - candidate;
    if (Math.abs(delta) <= releaseThreshold) {
      return {delta, line: lockedLine, edge: lockedEdge, locked: true};
    }
  }
  let bestAbs = enterThreshold + 1;
  let bestDelta = 0;
  let bestLine = -1;
  let bestEdge = -1;
  for (let edge = 0; edge < 3; edge += 1) {
    const offset = edge === 0 ? -half : edge === 2 ? half : 0;
    const candidate = center + offset;
    for (let i = 0; i < list.length; i += 1) {
      const line = list[i];
      if (!Number.isFinite(line)) continue;
      const delta = line - candidate;
      const abs = delta < 0 ? -delta : delta;
      if (abs <= enterThreshold && abs < bestAbs) {
        bestAbs = abs;
        bestDelta = delta;
        bestLine = line;
        bestEdge = edge;
      }
    }
  }
  return bestLine >= 0
    ? {delta: bestDelta, line: bestLine, edge: bestEdge, locked: true}
    : {delta: 0, line: -1, edge: -1, locked: false};
}

/**
 * FX-2804：与 nearestSnapWithHysteresis 同一判定口径，但输入是按数值升序的
 * sortedLines：每帧用二分定位阈值区间，只检查区间内几条候选线（O(log N)），
 * 不再每个拖动帧线性扫全部图层的 6N 条线并分配中间数组 —— 元素越多越卡
 * 的根因就在这里。调用方只在 snapInfo（图层/边界）变化时排序一次。
 */
export function nearestSnapWithHysteresisSorted(
  rawCenter,
  halfSize,
  sortedLines,
  lockLine,
  lockEdge,
  enterThreshold,
  releaseThreshold,
) {
  'worklet';
  const center = Number(rawCenter);
  const half = Math.max(0, Number(halfSize) || 0);
  const list = Array.isArray(sortedLines) ? sortedLines : [];
  if (!Number.isFinite(center)) return {delta: 0, line: -1, edge: -1, locked: false};
  const lockedLine = Number(lockLine);
  const lockedEdge = Number(lockEdge);
  if (Number.isFinite(lockedLine) && lockedLine >= 0 && (lockedEdge === 0 || lockedEdge === 1 || lockedEdge === 2)) {
    const lockedOffset = lockedEdge === 0 ? -half : lockedEdge === 2 ? half : 0;
    const candidate = center + lockedOffset;
    const delta = lockedLine - candidate;
    if (Math.abs(delta) <= releaseThreshold) {
      return {delta, line: lockedLine, edge: lockedEdge, locked: true};
    }
  }
  let bestAbs = enterThreshold + 1;
  let bestDelta = 0;
  let bestLine = -1;
  let bestEdge = -1;
  const count = list.length;
  for (let edge = 0; edge < 3; edge += 1) {
    const offset = edge === 0 ? -half : edge === 2 ? half : 0;
    const candidate = center + offset;
    const low = candidate - enterThreshold;
    const high = candidate + enterThreshold;
    /* lower_bound：第一条 >= low 的线 */
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const value = Number(list[mid]);
      if (value < low) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < count; i += 1) {
      const line = Number(list[i]);
      if (!Number.isFinite(line)) continue;
      if (line > high) break;
      const delta = line - candidate;
      const abs = delta < 0 ? -delta : delta;
      if (abs <= enterThreshold && abs < bestAbs) {
        bestAbs = abs;
        bestDelta = delta;
        bestLine = line;
        bestEdge = edge;
      }
    }
  }
  return bestLine >= 0
    ? {delta: bestDelta, line: bestLine, edge: bestEdge, locked: true}
    : {delta: 0, line: -1, edge: -1, locked: false};
}

/** 用户主动四角缩放时的同尺寸辅助（只用于 resize，不允许普通平移调用）。 */
export function nearestSameSize(proposed, sizes, threshold) {
  'worklet';
  const list = Array.isArray(sizes) ? sizes : [];
  let best = 0;
  let bestAbs = threshold + 1;
  for (let i = 0; i < list.length; i += 1) {
    const diff = list[i] - proposed;
    const abs = diff < 0 ? -diff : diff;
    if (abs <= threshold && abs < bestAbs) {
      bestAbs = abs;
      best = list[i];
    }
  }
  return best;
}

/**
 * 字体缩放时的「与另一个字体同字号」吸附（纯函数，UI 线程 worklet 直接调用）。
 * - 返回 matched + 目标字体（字号完全对齐；写回现有 fontSize 字段，不另造字号系统）；
 * - 未命中时也给出最近字体与百分比，供拖动手势像 AI / PS 一样实时提示「当前字号是对方的百分之多少」；
 * - lockedId 提供松手前的滞回：已吸住的字体在释放阈值内不来回跳。
 */
export function nearestFontMatch(
  proposed,
  fonts,
  excludeId = '',
  lockedId = '',
  options = {},
) {
  'worklet';
  const p = Number(proposed);
  const list = Array.isArray(fonts) ? fonts : [];
  const opt = options && typeof options === 'object' ? options : {};
  const enterRatio = Number(opt.enterRatio) > 0 ? Number(opt.enterRatio) : 0.025;
  const releaseRatio = Number(opt.releaseRatio) > 0 ? Number(opt.releaseRatio) : 0.06;
  const minEnterPx = Number(opt.minEnterPx) > 0 ? Number(opt.minEnterPx) : 1.5;
  const minReleasePx = Number(opt.minReleasePx) > 0 ? Number(opt.minReleasePx) : 3;
  const out = {
    matched: false,
    id: '',
    name: '',
    fontSize: 0,
    nearestId: '',
    nearestName: '',
    nearestFontSize: 0,
    percent: 0,
  };
  if (!Number.isFinite(p) || p <= 0) return out;
  let locked = null;
  let nearest = null;
  let nearestRelative = Infinity;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item) continue;
    const id = String(item.id || '');
    const target = Number(item.fontSize);
    if (!id || id === String(excludeId) || !Number.isFinite(target) || target <= 0) continue;
    if (lockedId && id === String(lockedId)) locked = item;
    const relative = Math.abs(target - p) / target;
    if (relative < nearestRelative) {
      nearestRelative = relative;
      nearest = item;
    }
  }
  if (nearest) {
    out.nearestId = String(nearest.id || '');
    out.nearestName = String(nearest.name || nearest.id || '');
    out.nearestFontSize = Number(nearest.fontSize);
    out.percent = Math.max(1, Math.round((p / Number(nearest.fontSize)) * 100));
  }
  const within = (candidate, release) => {
    const target = Number(candidate.fontSize);
    const diff = Math.abs(target - p);
    const tol = release
      ? Math.max(minReleasePx, target * releaseRatio)
      : Math.max(minEnterPx, target * enterRatio);
    return diff <= tol;
  };
  const matched = locked && within(locked, true)
    ? locked
    : (nearest && within(nearest, false) ? nearest : null);
  if (matched) {
    out.matched = true;
    out.id = String(matched.id || '');
    out.name = String(matched.name || matched.id || '');
    out.fontSize = Number(matched.fontSize);
  }
  return out;
}