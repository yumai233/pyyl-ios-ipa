/* ============================================================
   FX-1363 · 指标图标的「让位」几何（预览 / 烘焙 / 编译三方共用）
   ------------------------------------------------------------
   站长 2026-11-18：「点某个组件的『显示图标』，图标跟字体叠在一起 —— 这是目前最大的问题」。

   根因：图标画在盒子**左侧**（`box.x + 2`），而数字/文字仍然在**整个盒子**里排版
   （居中或左对齐）⇒ 两者必然重叠。发布时图标被烘进背景、文字是固件按 rect 画的，
   所以修复必须同时改三处，且**用同一份几何**：
     · 预览（DesignRenderPainters）：文字盒子右移；
     · 烘焙（DesignRenderIcons.drawDesignIcons）：图标仍画在原盒子左侧；
     · 编译（DesignCorosCompile.addNumber）：rect 也从右移后的文字盒子算。
   否则"预览对、表上叠"或反过来。

   本模块只做算术，不碰 DOM / canvas。单位与 `drawMetricIcon` 完全一致：
     尺寸 = min(盒高 × 0.72, 盒宽 × 0.28) × iconScale，最小 4
     位置 = 盒左 + 2 + dx，垂直居中 + dy
   ============================================================ */

/**
 * 图标缩放区间（唯一真源）。
 * FX-1604（站长 2026-11-25）：「电池图标太小了，哪怕拉到 200% 都仍然很小」——
 * 上游 CorosLink 的同一个控件（Icon scale）最小 0.1、**没有上限**；我们给到 8 倍。
 * `min` 仍是 0.5：老稿里存过的 50% 原样能读。
 */
export const ICON_SCALE_RANGE = Object.freeze({ min: 0.5, max: 8 });

/** 把任意写进 `style.iconScale` 的数夹进上面那一份区间（预览/烘焙/编译/导出共用）。 */
export function clampIconScale(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(ICON_SCALE_RANGE.min, Math.min(ICON_SCALE_RANGE.max, n)) : 1;
}

const clampScale = clampIconScale;

/**
 * 图标槽（设备 px；调用方自己保证 `boxPx` 已按 scale 放大）。
 * @param {{x:number,y:number,w:number,h:number}} boxPx
 * @param {{iconScale?:number, dx?:number, dy?:number}} [options]
 */
export function metricIconSlot(boxPx, options = {}) {
  const box = boxPx || { x: 0, y: 0, w: 0, h: 0 };
  const size = Math.max(4, Math.min(Number(box.h) * 0.72, Number(box.w) * 0.28) * clampScale(options.iconScale));
  return {
    size,
    x: Number(box.x) + 2 + (Number(options.dx) || 0),
    y: Number(box.y) + (Number(box.h) - size) / 2 + (Number(options.dy) || 0),
  };
}

/** FX-2672：Link `nativeDataParts` 默认 icon 36×48、value x=40 ⇒ 图标右缘到文字左缘 = 4 母版 px。 */
export const LINK_ICON_TEXT_GAP_MASTER = 4;

/**
 * 图标之后还剩多少给文字（左边界 = 图标右缘 + 间距）。
 * 间距按 Link 口径固定 4 母版 px（`options.scale` = 当前画布 px / 800，默认 1 = 800 母版）。
 */
export function textBoxAfterIcon(boxPx, slot, options = {}) {
  const box = boxPx || { x: 0, y: 0, w: 0, h: 0 };
  const size = Math.max(4, Number(slot?.size) || 4);
  const scale = Number(options && options.scale) > 0 ? Number(options.scale) : 1;
  const gap = Math.max(1, Math.round(LINK_ICON_TEXT_GAP_MASTER * scale));
  const left = Math.min(Number(box.x) + Number(box.w) - 1, (Number(slot?.x) || Number(box.x)) + size + gap);
  return {
    x: left,
    y: Number(box.y),
    w: Math.max(1, Number(box.x) + Number(box.w) - left),
    h: Number(box.h),
  };
}

/* ============================================================
   FX-1620 · 图标放大后「自动加宽盒子」（纯函数，浏览器 + 单测共用）
   ------------------------------------------------------------
   站长 2026-11-26（队列 S06）：图标拉到 300% / 500% 时会压住右边的数字。
   规则（与 `metricIconSlot` 同一份几何，不另算一套）：
     · 图标 size = min(盒高 × 0.72, 盒宽 × 0.28) × iconScale（最小 4）；
     · 图标宽不许超过盒宽 **45%**；图标 + 间距 + 最小文字宽（半个盒高，至少 8）也不许超过盒宽。
   解**不动点**：盒宽一旦 ≥ 2.571×盒高，图标就只由盒高决定（0.72h），
   所以 need 是有限值 ⇒ 同一次放大再算一次 `next === w`（**幂等**、不会无限循环）。
   只放大不缩：100% 或本来就够宽 ⇒ 返回 null（保持用户自己的排版）。
   ============================================================ */
export const ICON_BOX_MAX_RATIO = 0.45;

/**
 * @param {{box:{x:number,y:number,w:number,h:number}, iconScale:number,
 *          minTextWidth?:number, maxIconRatio?:number, maxWidth?:number}} input
 * @returns {{from:number, w:number, icon:number, needText:number}|null}
 */
export function autoExpandIconBox({ box, iconScale, minTextWidth = null, maxIconRatio = ICON_BOX_MAX_RATIO, maxWidth = 0 } = {}) {
  const b = box || { x: 0, y: 0, w: 0, h: 0 };
  const s = clampIconScale(iconScale);
  if (!(s > 1)) return null;                       /* 100% 及以下 → 不动用户排版 */
  const w = Math.max(1, Number(b.w) || 1);
  const h = Math.max(1, Number(b.h) || 1);
  const ratio = Math.min(1, Math.max(0.05, Number(maxIconRatio) || ICON_BOX_MAX_RATIO));
  /* 盒宽 ≥ 2.571h 之后，min(0.72h, 0.28w) = 0.72h（图标不再随宽增长）⇒ 就按这个上界解。 */
  const iconMax = 0.72 * h * s;
  const gap = Math.max(2, Math.round(iconMax * 0.22));
  const minText = Number.isFinite(Number(minTextWidth)) && Number(minTextWidth) > 0
    ? Number(minTextWidth)
    : Math.max(8, h * 0.5);
  const need = Math.max(
    h * (0.72 / 0.28) + 1,       /* 让「0.28w ≥ 0.72h」成立，图标尺寸才稳定 */
    iconMax / ratio,             /* 图标宽 ≤ 盒宽 45% */
    iconMax + gap + minText,     /* 图标 + 间距 + 最小文字宽 */
  );
  let next = Math.max(w, Math.ceil(need));
  if (Number(maxWidth) > 0) next = Math.min(next, Math.floor(Number(maxWidth)));
  if (!(next > w + 0.5)) return null;
  return { from: w, w: next, icon: iconMax, needText: minText };
}

/**
 * 这个组件会不会在盒子左侧画一个**静态指标图标**（要烘进背景的那种）。
 * 与 `paintIcon` / `drawDesignIcons` 的分支一一对应：
 *   · 状态图标（status_*）有自己的一套，不在这里；
 *   · 天气 / 日出日落是固件按独立位置键画的，不在盒子左侧；
 *   · 控件槽 / 图表页没有静态图标。
 *
 * ⚠ 判据本体放在 `DesignRenderIcons.mjs`（那里有 `iconKindFor`，避免双向 import 成环）。
 */
