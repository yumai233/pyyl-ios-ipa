/* ============================================================
   FX-1185 · 拖动吸附（边缘 / 中心）
   ------------------------------------------------------------
   CorosLink 的编辑器有边缘/中心吸附参考线（`watchfaceEditorSnapping.ts`）。
   我们之前只有裸拖动：466 母版在手机上 ~335px，1px 的错位肉眼很难对准。
   本模块是**纯函数**（不碰 DOM），拖动时只算「把 dx/dy 修正到哪条线」。

   规则（与上游同口径）：
     · 参考线 = 画布左/中/右（上/中/下）+ **其它可见组件**的左/中/右（上/中/下）；
     · 被拖组件的左/中/右（上/中/下）分别去撞线，取最近的一条；
     · 只在 `snap` 设计像素内生效；没有命中的方向保持原样。
   ============================================================ */

/**
 * @param {{box:{x:number,y:number,w:number,h:number}, others?:Array<{box?:object,visible?:boolean}>, dx?:number, dy?:number, snap?:number, master?:number}} input
 * @returns {{dx:number, dy:number, guides:{v:number[], h:number[]}}}
 */
export function snapMove({ box, others = [], dx = 0, dy = 0, snap = 5, master = 466 } = {}) {
  const x = Number(box?.x) || 0;
  const y = Number(box?.y) || 0;
  const w = Math.max(1, Number(box?.w) || 1);
  const h = Math.max(1, Number(box?.h) || 1);
  const size = Number(master) > 0 ? Number(master) : 466;
  const threshold = Number(snap) > 0 ? Number(snap) : 5;

  const vLines = [0, size / 2, size];
  const hLines = [0, size / 2, size];
  for (const other of others) {
    const b = other?.box;
    if (!b || other?.visible === false) continue;
    if (!Number.isFinite(Number(b.x)) || !Number.isFinite(Number(b.y))) continue;
    const ox = Number(b.x), oy = Number(b.y), ow = Math.max(1, Number(b.w) || 1), oh = Math.max(1, Number(b.h) || 1);
    vLines.push(ox, ox + ow / 2, ox + ow);
    hLines.push(oy, oy + oh / 2, oy + oh);
  }

  const pick = (lines, candidates) => {
    let best = null;
    for (const line of lines) {
      for (const value of candidates) {
        const delta = line - value;
        if (Math.abs(delta) > threshold) continue;
        if (!best || Math.abs(delta) < Math.abs(best.delta)) best = { delta, line };
      }
    }
    return best;
  };

  const snapX = pick(vLines, [x + dx, x + dx + w / 2, x + dx + w]);
  const snapY = pick(hLines, [y + dy, y + dy + h / 2, y + dy + h]);
  return {
    dx: dx + (snapX ? snapX.delta : 0),
    dy: dy + (snapY ? snapY.delta : 0),
    guides: {
      v: snapX ? [snapX.line] : [],
      h: snapY ? [snapY.line] : [],
    },
  };
}
