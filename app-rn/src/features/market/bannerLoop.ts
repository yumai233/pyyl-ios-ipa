/**
 * 首页 Banner 无限循环的纯位置计算（2026-12-16）。
 *
 * [末页, 第 1 页, 第 2 页, …, 末页, 第 1 页]：
 *   · 第 1 页真身在 slot 1，末页真身在 slot N；
 *   · 末页向右滑到第 1 页副本（slot N+1）后瞬间无动画跳回 slot 1；
 *   · 第 1 页向左滑到末页副本（slot 0）后瞬间无动画跳回 slot N。
 * 这样用户看到的是从最后一页自然滑到第一页，而不是一路倒拖回去。
 */
export function bannerLoopList<T>(list: T[]): T[] {
  if (list.length <= 1) return list.slice();
  return [list[list.length - 1], ...list, list[0]];
}

/** 真实页在无限循环列表里的发展位置。 */
export function bannerSlotOf(index: number, count: number): number {
  if (count <= 1) return 0;
  const safe = ((Math.round(index) % count) + count) % count;
  return safe + 1;
}

/**
 * 松手后根据当前滚动位置（以页为单位）求：
 *   - 真实页码 index（用于小圆点 / 自动播放）
 *   - 应该静默落位的 slot（命中首尾副本时跳回真身）
 */
export function resolveBannerSlot(rawSlot: number, count: number): {index: number; slot: number} {
  if (count <= 1) return {index: 0, slot: 0};
  const raw = Math.max(0, Math.min(count + 1, Math.round(Number.isFinite(rawSlot) ? rawSlot : 0)));
  if (raw === 0) return {index: count - 1, slot: count};
  if (raw === count + 1) return {index: 0, slot: 1};
  return {index: raw - 1, slot: raw};
}

/**
 * 自动轮播的下一页应该滚到哪个 slot：
 * 从末页往下一页会滚到「第 1 页副本」（slot N+1），保持向前滑的方向，
 * 而不是滚回 slot 1 倒着穿过所有页。
 */
export function nextBannerSlot(index: number, count: number): {index: number; slot: number} {
  if (count <= 1) return {index: 0, slot: 0};
  const next = (Math.max(0, Math.round(index)) + 1) % count;
  if (index >= count - 1) return {index: 0, slot: count + 1};
  return {index: next, slot: next + 1};
}
