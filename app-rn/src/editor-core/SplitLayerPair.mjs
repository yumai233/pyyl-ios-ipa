/**
 * SplitLayerPair.mjs — FX-2812
 *
 * 拆分指标 / 控件槽默认拆成「数据层 + 独立图标层」两半。删除其中一块时只能配对删掉
 * **当前这一套**的另一半，绝不能把所有同 kind 层一起清掉（多套控件槽/菜单按钮会被误删）。
 */
export function pairedSplitMetricLayer(layers, one, splitKinds) {
  if (!one || !one.id || !Array.isArray(layers) || !Array.isArray(splitKinds) || !splitKinds.includes(one.kind)) return null;
  const opposite = layers.filter(l => l && l.id !== one.id && l.kind === one.kind && Boolean(l.iconOnly) !== Boolean(one.iconOnly));
  if (!opposite.length) return null;
  const refKey = (l) => {
    const ref = l && l.sourceRef;
    if (!ref || typeof ref !== 'object') return '';
    return String(ref.key || (ref.mode != null && ref.index != null ? `${ref.mode}:${ref.index}:${JSON.stringify(String(ref.id ?? ''))}` : ''));
  };
  const oneKey = refKey(one);
  if (oneKey) {
    const sameRef = opposite.find(l => refKey(l) === oneKey);
    if (sameRef) return sameRef;
  }
  if (opposite.length === 1) return opposite[0];
  const dist2 = (l) => {
    const dx = (Number(l.x) || 0) - (Number(one.x) || 0);
    const dy = (Number(l.y) || 0) - (Number(one.y) || 0);
    return dx * dx + dy * dy;
  };
  return opposite.slice().sort((a, b) => dist2(a) - dist2(b))[0] || null;
}
