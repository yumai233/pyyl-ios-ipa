/**
 * devFlags.ts —— 开发开关（PROMPT 05 要求三种空态可被看到）。
 * 入口：在市场页长按「市场」大标题，底部出现一行开关。
 * 这是刻意留在 release 里的验收入口，不是业务逻辑。
 */
export type MarketEmptyMode = 'off' | 'none' | 'search' | 'offline';

export const devFlags = {
  emptyMode: 'off' as MarketEmptyMode,
};

export function cycleEmptyMode(current: MarketEmptyMode): MarketEmptyMode {
  const order: MarketEmptyMode[] = ['off', 'none', 'search', 'offline'];
  const i = order.indexOf(current);
  return order[(i + 1) % order.length];
}
