/* ============================================================
   FX-1261 · 框选（marquee）纯逻辑
   ------------------------------------------------------------
   CorosLink 的手机/桌面编辑器在空白处拖拽 = 框选（`startMarqueeSelection` /
   `finishMarqueeSelection`，见 `WatchfaceEditor.tsx`）。我们之前只有“点空白 =
   取消选择”，拖也只会取消——手感差一截。

   这里只做两件纯事（不碰 DOM，方便单测）：
     · marqueeRect(a, b)       两个设计坐标点 → 规范化矩形
     · marqueeHitIds(items, r) 矩形与各层 bounds **相交**的 id 列表
   ============================================================ */

/** 两个点 → `{x0,y0,x1,y1}`（左上/右下，永远 x0<=x1）。 */
export function marqueeRect(a, b) {
  const ax = Number(a?.x) || 0;
  const ay = Number(a?.y) || 0;
  const bx = Number(b?.x) || 0;
  const by = Number(b?.y) || 0;
  return {
    x0: Math.min(ax, bx),
    y0: Math.min(ay, by),
    x1: Math.max(ax, bx),
    y1: Math.max(ay, by),
  };
}

/**
 * 与矩形**相交**（不是“完全包含”）的层 id —— 与 CorosLink 同口径：
 * 只要层的外接矩形碰到框选范围就算选中，手指不用把每个元素完整圈住。
 * @param {Array<{id:string, box?:{x:number,y:number,w:number,h:number}, visible?:boolean}>} items
 * @param {{x0:number,y0:number,x1:number,y1:number}} rect
 */
export function marqueeHitIds(items, rect) {
  const r = marqueeRect({ x: rect?.x0, y: rect?.y0 }, { x: rect?.x1, y: rect?.y1 });
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.id !== "string" || !item.id) continue;
    if (item.visible === false) continue;
    const b = item.box;
    if (!b || ![b.x, b.y, b.w, b.h].every((v) => Number.isFinite(Number(v)))) continue;
    const x0 = Number(b.x), y0 = Number(b.y);
    const x1 = x0 + Math.max(0, Number(b.w));
    const y1 = y0 + Math.max(0, Number(b.h));
    if (x1 >= r.x0 && x0 <= r.x1 && y1 >= r.y0 && y0 <= r.y1) out.push(item.id);
  }
  return out;
}

/** 拖动距离是否到了“真的在框选”（低于阈值当点击，松开仍按取消选择处理）。 */
export function marqueeMoved(a, b, threshold = 3) {
  const dx = (Number(b?.x) || 0) - (Number(a?.x) || 0);
  const dy = (Number(b?.y) || 0) - (Number(a?.y) || 0);
  const t = Number(threshold) > 0 ? Number(threshold) : 3;
  return Math.abs(dx) >= t || Math.abs(dy) >= t;
}
