/**
 * SimpleHit.mjs — 简易编辑器画布命中几何（FX-2664，纯函数，无 RN 依赖）。
 *
 * 站长 2026-12-20：
 *   「我们对于图标的选定非常的糟糕，经常都会出现点击对应的元素没办法选中它……
 *     未来我希望我的手指点哪里，那个选定框就会锁定到谁身上。」
 *   「对齐按钮未来我希望说开启之后，它能够元素大小也能够对齐。我能够比方拖动分针，
 *     我未来希望说拖动跟时针一样的话，它就能引导我去把两个尺寸调为一致。」
 *
 * 以前简易画布的点选热区对非方框层固定用 0.22 × 字号：时间/日期/文字一长，
 * 两侧都在热区外，手指点在字上却穿到底下变成取消选择；同时所有层热区同权、
 * 按图层顺序让大面积透明框把小的全接走。这里把「真实内容盒子」与「小面积优先」
 * 的命中规则收敛到一处，EditorCanvas 的热区/选框/吸附共用同一套数。
 */

function clamp01(v) {
  return Math.max(0.01, Math.min(1, v));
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
 * 图层命中盒（归一化 0~1，中心 = layer.x/y）。
 * · 方框层（图片 / 后景图 / 形状）：沿用 w/h，缺省 0.3 × 0.12；
 * · 显式带 w/h 的层：直接用（与引擎 component.box 同口径）；
 * · 新建/缺 w/h 的动态文字与数据层：按真实字号 + 文案长度估算，不再固定 0.22。
 */
export function hitSizeOfLayer(layer) {
  const kind = String((layer && layer.kind) || '');
  const isBox = kind === 'image' || kind === 'bgImage' || kind === 'shape';
  const rawW = Number(layer && layer.w);
  const rawH = Number(layer && layer.h);
  const hasW = Number.isFinite(rawW) && rawW > 0;
  const hasH = Number.isFinite(rawH) && rawH > 0;
  if (isBox) return {w: hasW ? clamp01(rawW) : 0.3, h: hasH ? clamp01(rawH) : 0.12};
  if (hasW && hasH) return {w: clamp01(rawW), h: clamp01(rawH)};
  const fs = Math.max(4, Number(layer && layer.fontSize) || 20);
  /* FX-2672：拆出的独立图标层缺 w/h 时按方形图标盒估（电量 2:1）。 */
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
 * 每层的触摸层级（Android/iOS 的 zIndex 同时决定叠放与触摸派发顺序）：
 * 手指落点同时覆盖多个热区时，**面积更小的元素优先**（与完整编辑器 scene.hitTest 同一口径），
 * 同面积按原图层顺序（后画的在上）。大面积底/时间长盒不再把上面的小图标、小数字抢走。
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
  /* 从低到高：背景(rank 0)永远垫底 → 普通层 → 前景(rank 2)；同 rank 大面积先挂（低）、
     小元素后挂（高）；同面积按图层顺序（后画的在上）。 */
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

/**
 * 拖动期「同尺寸引导」：当被拖元素靠近/对齐另一个可见元素、且宽高已接近它（在 sizeThreshold 内），
 * 返回应吸附到的目标宽高与参考线（画布 px）。
 * 例：拖分针靠近时针 → 分针宽高吸附成与时针一致；松手由 EditorCanvas 落盘 w/h/fontSize。
 */
export function nearestDragSizeTarget(boxes, excludeId, cx, cy, w, h, posThreshold, sizeThreshold) {
  'worklet';
  let best = null;
  let bestScore = Infinity;
  const gapAllow = posThreshold * 2;
  for (let i = 0; i < boxes.length; i += 1) {
    const b = boxes[i];
    if (!b || b.id === excludeId) continue;
    const gapX = Math.max(0, Math.abs(b.cx - cx) - (b.w + w) / 2);
    const gapY = Math.max(0, Math.abs(b.cy - cy) - (b.h + h) / 2);
    const edgeX = Math.min(
      Math.abs((b.cx - b.w / 2) - (cx - w / 2)),
      Math.abs((b.cx + b.w / 2) - (cx + w / 2)),
    );
    const edgeY = Math.min(
      Math.abs((b.cy - b.h / 2) - (cy - h / 2)),
      Math.abs((b.cy + b.h / 2) - (cy + h / 2)),
    );
    const nearX = gapX <= gapAllow || Math.abs(b.cx - cx) <= posThreshold || edgeX <= posThreshold;
    const nearY = gapY <= gapAllow || Math.abs(b.cy - cy) <= posThreshold || edgeY <= posThreshold;
    if (!nearX || !nearY) continue;
    const dw = b.w - w;
    const dh = b.h - h;
    const snapW = Math.abs(dw) <= sizeThreshold;
    const snapH = Math.abs(dh) <= sizeThreshold;
    if (!snapW && !snapH) continue;
    const score = Math.abs(dw) + Math.abs(dh);
    if (score < bestScore) {
      bestScore = score;
      best = {
        id: b.id,
        cx: b.cx,
        cy: b.cy,
        w: snapW ? b.w : w,
        h: snapH ? b.h : h,
        snapW,
        snapH,
        changed: (snapW && Math.abs(dw) >= 1) || (snapH && Math.abs(dh) >= 1),
        gv: nearX ? b.cx : -1,
        gh: nearY ? b.cy : -1,
      };
    }
  }
  return best;
}
