/**
 * 隐藏开发者入口手势：
 *  · 连续点「关于」至少 5 下，再长按「关于」才能进入；
 *  · 只点 3 下（或不足 5 下）长按不生效；
 *  · 两次点击间隔超过 DEV_TAP_WINDOW_MS 会重新计数，避免误触累积。
 */
export const DEV_TAP_MIN_COUNT = 5;
export const DEV_TAP_WINDOW_MS = 4000;

export type DevTapState = {count: number; lastTapAt: number};

export function recordDevTap(state: DevTapState, now = Date.now()): DevTapState {
  if (!state || state.count <= 0 || now - state.lastTapAt > DEV_TAP_WINDOW_MS) {
    return {count: 1, lastTapAt: now};
  }
  return {count: state.count + 1, lastTapAt: now};
}

export function canEnterDeveloperMode(state: DevTapState, now = Date.now()): boolean {
  return Boolean(state && state.count >= DEV_TAP_MIN_COUNT && now - state.lastTapAt <= DEV_TAP_WINDOW_MS);
}