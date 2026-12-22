/**
 * 完整编辑器平移组件：只改 x/y（画布目标像素 → 母版 800 坐标），
 * 原样保留 w/h/flags，避免平移把组件尺寸带到目标屏整数像素后缩一圈。
 */
export function movedBoxBy(box, dx, dy, target) {
  const scale = 800 / Math.max(1, Number(target) || 800);
  const round4 = value => Math.round(value * 10000) / 10000;
  return {
    ...box,
    x: round4((Number(box?.x) || 0) + dx * scale),
    y: round4((Number(box?.y) || 0) + dy * scale),
  };
}