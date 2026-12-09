/* ============================================================
   FX-1271 · 基线对齐 / 文字等高（纯几何）
   ------------------------------------------------------------
   上游口径：`watchfaceGlyphLayout.ts`
     glyphBaselineMovements(items)：
       · 参考项 = **墨迹最高**（bottom-top 最大）的非冒号项；
       · 普通项把 bottom 移到参考项的 bottom（dy = 参考 bottom − 自己 bottom）；
       · 冒号项在两行之间垂直居中：dy = (参考 top + 参考 bottom − 自己 top − 自己 bottom) / 2。
   `WatchfaceEditor.tsx` 的 matchStatusIconHeights：把选中的图标按**最高的一段墨**等比放大/缩小。

   我们这一侧只有**烘焙文字**（type=text）能给出字形墨迹；
   时间/数字/心率/日期/电量是固件逐帧贴字模，画面上没有可回写的字形坐标
   （也没有任何 rotation/基线键）⇒ 不提供，界面写明。
   ============================================================ */

export const BASELINE_TYPES = Object.freeze(["text"]);

export function baselineEligible(component) {
  return Boolean(component) && BASELINE_TYPES.includes(String(component.type || ""));
}

/** 上游同一算法；items: [{id, top, bottom, colon?}]。 */
export function glyphBaselineMovements(items) {
  const list = (Array.isArray(items) ? items : []).filter((item) =>
    item && String(item.id || "") && Number.isFinite(Number(item.top)) && Number.isFinite(Number(item.bottom)));
  const reference = list
    .filter((item) => !item.colon)
    .sort((a, b) => (Number(b.bottom) - Number(b.top)) - (Number(a.bottom) - Number(a.top)))[0];
  if (!reference) return {};
  const refTop = Number(reference.top);
  const refBottom = Number(reference.bottom);
  const out = {};
  for (const item of list) {
    const top = Number(item.top);
    const bottom = Number(item.bottom);
    out[String(item.id)] = {
      dx: 0,
      dy: item.colon
        ? Math.round(((refTop + refBottom - top - bottom) / 2) * 1000) / 1000
        : Math.round((refBottom - bottom) * 1000) / 1000,
    };
  }
  return out;
}

/**
 * 文字等高：每一段墨按「最高的一段」等比缩放字号。
 * @returns {Record<string, {scale:number, fontSize:number}>}
 */
export function heightMatchScales(items, { minFontSize = 8, maxFontSize = 320 } = {}) {
  const list = (Array.isArray(items) ? items : []).filter((item) =>
    item && String(item.id || "") && Number(Number(item.height)) > 0
      && Number.isFinite(Number(item.fontSize)));
  if (list.length < 2) return {};
  const target = Math.max(...list.map((item) => Number(item.height)));
  const out = {};
  for (const item of list) {
    const scale = target / Math.max(0.001, Number(item.height));
    const fontSize = Math.max(minFontSize, Math.min(maxFontSize, Math.round(Number(item.fontSize) * scale)));
    out[String(item.id)] = { scale: Math.round(scale * 1000) / 1000, fontSize };
  }
  return out;
}
