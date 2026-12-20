/**
 * progressMotion.ts（纯函数，无原生依赖）—— 进度条补间时长（2026-12-18 站长）：
 * 「不管从 0 直接到 80 还是 90，中间一定要丝滑地过渡过去」。
 * 时长随跨度走：Δ=0.05 → ~267ms；Δ=0.5 → ~510ms；Δ=0.85 → ~700ms；封顶 900ms、最少 240ms。
 */
export function progressDuration(from: number, to: number): number {
  const delta = Math.abs(to - from);
  return Math.round(Math.max(240, Math.min(900, 240 + delta * 540)));
}

/** 进度往下跳（新任务从 0 开始）直接归位，不播「倒放」动画。 */
export function isProgressReset(from: number, to: number): boolean {
  return to < from - 0.05;
}