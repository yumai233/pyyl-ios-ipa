/* ============================================================
   控件槽的双值时间（运动时长 / 日出 / 日落）—— 唯一几何与样例
   ------------------------------------------------------------
   站长 2026-12-04：「控件槽里日出日落、运动时长这种带时和分的，
   中间要加冒号，机制跟内核完全一致；冒号一定不能叠在两种之上。」

   CorosLink 的做法（watchfaceStudio.ts `splitControlRectForDigits` /
   `splitControlRect` + `renderSelectableColonSprite`）：
     · 把值盒按「时 / 分」切成两段，中间留半格宽的 gap；
     · 时数字右对齐到时段的右缘，分数字左对齐到分段的左缘；
     · 冒号图标画在两段中点（`(hour.x1 + minute.x0) / 2`），与数字同高。
   这里把这条几何抽成一份纯函数，预览 / 编译 / 测试共用，不再各写一套。
   ============================================================ */

/** 控件槽里真正带「时:分」的指标（与 DESIGN_CONTROL_METRICS 的 split 一致）。 */
export const CONTROL_TIME_METRICS = Object.freeze(["exercise", "sunrise", "sunset"]);

export function isControlTimeMetric(id) {
  return CONTROL_TIME_METRICS.includes(String(id || ""));
}

const pad2 = (n) => String(Math.max(0, Math.trunc(Number(n) || 0))).padStart(2, "0");

/**
 * 样例值 → 显示的「时:分」。
 * exercise 的 sample 是**分钟数**（45 → 0:45；Link 的 84 → 1:24）；
 * sunrise / sunset 是当天分钟数（372 → 6:12）。
 */
export function controlTimeText(id, sample) {
  const mins = Math.max(0, Math.trunc(Number(sample) || 0));
  return `${Math.floor(mins / 60)}:${pad2(mins % 60)}`;
}

/**
 * 导入稿自带的控件槽两段矩形（`binding.controlSlots[].partRects`）。
 * 有就用源包的值（与编译 `slot.partRects` 同一份），没有返回 null 交给调用方按盒切分。
 */
export function controlSlotParts(binding, preview, { scale = 1, mode = "bright", aod = false } = {}) {
  const slots = Array.isArray(binding?.controlSlots) ? binding.controlSlots : [];
  const slot = slots.find((item) => item && String(item.id) === String(preview));
  /* FX-1933：息屏预览用源包的 aodPartRects，不能拿亮屏两段硬画。 */
  const useAod = aod === true || String(mode || "").toLowerCase() === "aod";
  const parts = useAod
    ? (slot && slot.aodPartRects && typeof slot.aodPartRects === "object" ? slot.aodPartRects : null)
    : null;
  const brightParts = slot && slot.partRects && typeof slot.partRects === "object" ? slot.partRects : null;
  const chosen = parts || brightParts;
  const k = Number(scale) > 0 ? Number(scale) : 1;
  const box = (r) => {
    if (!r || !Number.isFinite(Number(r.x)) || !Number.isFinite(Number(r.y))) return null;
    return {
      x: Number(r.x) * k,
      y: Number(r.y) * k,
      w: Math.max(1, Number(r.w) * k),
      h: Math.max(1, Number(r.h) * k),
      align: r.align,
      alignV: r.alignV,
    };
  };
  return {
    hour: box(chosen?.hour) || box(brightParts?.hour),
    minute: box(chosen?.minute) || box(brightParts?.minute),
  };
}

/**
 * FX-2655：控件槽值冒号的几何（对齐内核 `renderControlColonIcon` / `renderSelectableColonSprite`）。
 * 冒号整体高度 = 数字字模格高（不是槽盒高，也不是用错坐标系的 fontSize）；
 * 宽 = 半格数字宽；圆点半径 = min(宽×0.3, 高×0.08)；两圆点在 0.32 / 0.72 高度（相对中心 ±0.18 高）。
 * @param {number} cellHeight 数字格高（画布 px）
 * @returns {{radius:number, offset:number, height:number}}
 */
export function controlColonMetrics(cellHeight) {
  const h = Math.max(3, Number(cellHeight) || 0);
  const w = Math.max(3, h * 0.5);
  return {
    height: h,
    radius: Math.max(1, Math.min(w * 0.3, h * 0.08)),
    offset: h * 0.18,
  };
}

/**
 * FX-2655：源包里的 `langFonts[*].fontSize` / `controlSlots[*].fontSize` 记的是**源机型 px**
 * （ImportCorosPackage 取源帧高，没随设计稿放大到 800 母版）。换到目标母版坐标：
 * 编辑器 466 传 `targetMaster=466`，设计稿 800 传 `targetMaster=800`。
 */
export function sourceFontSizeInMaster(fontSize, sourceScreen, targetMaster = 800) {
  const size = Number(fontSize) || 0;
  if (!(size > 0)) return 0;
  const src = Number(sourceScreen) > 0 ? Number(sourceScreen) : 800;
  const dst = Number(targetMaster) > 0 ? Number(targetMaster) : 800;
  return Math.round(size * (dst / src) * 100) / 100;
}

/**
 * 把控件槽的值盒切成时 / 分两段，中间留出冒号的位置。
 * @param {{x:number,y:number,w:number,h:number}} box
 * @param {{gap?:number}} [options] gap = 冒号两侧各自让出的宽度（母版 px）
 * @returns {{hour:object,minute:object,colonX:number,gap:number}}
 */
export function controlValueSplit(box, { gap = 0 } = {}) {
  const x = Number(box?.x) || 0;
  const y = Number(box?.y) || 0;
  const w = Math.max(3, Number(box?.w) || 3);
  const h = Math.max(1, Number(box?.h) || 1);
  /* 内核的 gap 是「半格数字宽」；手绘稿没有字模宽度，就按字高换算，
     并限制在值盒宽度的 18% 以内，避免把两段压没。 */
  const wanted = Number.isFinite(Number(gap)) && Number(gap) > 0 ? Number(gap) : h * 0.28;
  const g = Math.max(2, Math.min(Math.round(w * 0.18), Math.round(wanted)));
  const mid = x + w / 2;
  return {
    gap: g,
    colonX: mid,
    hour: { x, y, w: Math.max(1, mid - g - x), h },
    minute: { x: Math.min(x + w - 1, mid + g), y, w: Math.max(1, x + w - Math.min(x + w - 1, mid + g)), h },
  };
}
