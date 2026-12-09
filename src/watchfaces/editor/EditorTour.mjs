/* ============================================================
   FX-1271 · 新手导览（纯逻辑：步骤 / 位置 / 看过标记）
   ------------------------------------------------------------
   上游口径：`WatchfaceStudioTour.tsx` + `watchfaceStudioTourLayout.ts`
     · 每步指向编辑器里的一个目标，卡片放在目标旁边；目标放不下就居中；
     · 卡片从不贴边：GAP=14，MARGIN=16；
     · 跳过/走完都写「看过」，下次不再自动弹；可以手动再看。

   我们只做 4 步（加元素 / 拖动 / 属性 / 发布），全部是**自绘浮层**，不引第三方。
   `placeTourCard` 与上游同一算法：按 order 找第一个放得下的方向，再夹进视口。
   ============================================================ */

export const TOUR_SEEN_KEY = "fe.tour.v1";

export const TOUR_GAP = 14;
export const TOUR_MARGIN = 16;

/** 4 步：文案写「怎么用」，不讲实现。target 是壳层的选择器。 */
export const TOUR_STEPS = Object.freeze([
  {
    id: "add",
    target: "#feAdd",
    order: ["bottom", "right", "left", "top"],
    title: "先把元素放上去",
    body: "点「添加元素」挑时间、日期、数字、文字或图片。放上去以后，在画布上拖就能挪。",
  },
  {
    id: "drag",
    target: "#feCanvas",
    order: ["right", "bottom", "left", "top"],
    title: "拖动和缩放",
    body: "拖元素移动；四个角可以缩放，顶部圆点旋转。拖的时候会吸附到别的元素，按 Alt 暂时不吸。",
  },
  {
    id: "props",
    target: "#feProps",
    order: ["left", "bottom", "top"],
    title: "在这里改样式",
    body: "选中元素后，右边能改字体、字号、颜色、对齐和描边。没选中时会显示整表的背景与配色。",
  },
  {
    id: "publish",
    target: "#fePublish",
    order: ["bottom", "left", "top"],
    title: "最后发布",
    body: "确认画面后点「发布」生成分享链接。草稿只存在这台设备上，发布前记得先保存。",
  },
]);

export function normalizeTourSeen(value) {
  return value === "done";
}

/** 没有存储时按「已看过」处理 —— 不能在每次打开时弹（上游同口径）。 */
export function tourSeen(storage) {
  try {
    if (!storage || typeof storage.getItem !== "function") return true;
    const raw = storage.getItem(TOUR_SEEN_KEY);
    return raw === null || raw === undefined ? false : normalizeTourSeen(raw);
  } catch {
    return true;
  }
}

export function markTourSeen(storage) {
  try {
    storage?.setItem?.(TOUR_SEEN_KEY, "done");
  } catch {
    /* 存不了就本次会话内不再弹（壳层自己记）。 */
  }
}

/** 高亮框：目标外扩 pad，再夹进视口。 */
export function tourSpot(box, viewport, pad = 8) {
  if (!box || !(box.width > 0) || !(box.height > 0)) return null;
  const m = TOUR_MARGIN;
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  const right = Math.min(viewport.width, box.x + box.width + pad);
  const bottom = Math.min(viewport.height, box.y + box.height + pad);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), margin: m };
}

/**
 * 卡片位置：按 order 找第一个能整块放下的方向；都不行就居中。
 * @returns {{x:number,y:number,placement:"right"|"left"|"bottom"|"top"|"center"}}
 */
export function placeTourCard(target, card, viewport, order = ["bottom"]) {
  const width = Math.max(1, Number(card?.width) || 320);
  const height = Math.max(1, Number(card?.height) || 200);
  const vw = Math.max(1, Number(viewport?.width) || 360);
  const vh = Math.max(1, Number(viewport?.height) || 640);
  const maxX = Math.max(TOUR_MARGIN, vw - TOUR_MARGIN - width);
  const maxY = Math.max(TOUR_MARGIN, vh - TOUR_MARGIN - height);
  const clampX = (x) => Math.min(Math.max(x, TOUR_MARGIN), maxX);
  const clampY = (y) => Math.min(Math.max(y, TOUR_MARGIN), maxY);
  const centered = {
    x: clampX((vw - width) / 2),
    y: clampY((vh - height) / 2),
    placement: "center",
  };
  if (!target) return centered;
  const centerX = target.x + target.width / 2 - width / 2;
  const centerY = target.y + target.height / 2 - height / 2;
  for (const side of Array.isArray(order) ? order : []) {
    if (side === "right") {
      const x = target.x + target.width + TOUR_GAP;
      if (x + width <= vw - TOUR_MARGIN) return { x, y: clampY(centerY), placement: "right" };
    } else if (side === "left") {
      const x = target.x - TOUR_GAP - width;
      if (x >= TOUR_MARGIN) return { x, y: clampY(centerY), placement: "left" };
    } else if (side === "bottom") {
      const y = target.y + target.height + TOUR_GAP;
      if (y + height <= vh - TOUR_MARGIN) return { x: clampX(centerX), y, placement: "bottom" };
    } else if (side === "top") {
      const y = target.y - TOUR_GAP - height;
      if (y >= TOUR_MARGIN) return { x: clampX(centerX), y, placement: "top" };
    }
  }
  return centered;
}

/** 下一个/上一个的下标（越界返回 -1，壳层据此收尾）。 */
export function tourStepIndex(index, delta, total = TOUR_STEPS.length) {
  const next = Number(index) + Number(delta);
  return next >= 0 && next < total ? next : -1;
}
