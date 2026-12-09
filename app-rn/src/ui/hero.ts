/**
 * hero.ts —— 卡片 → 详情的「一镜到底」共享封面
 *
 * 站长 2026-12-09：按 ColorOS / SharedView Kit 的逻辑 —— **从哪来到哪去**，
 * 不能靠目标页自己缩放（那一层必然闪/卡）。现在的做法：
 *
 *   1. 卡片按下：先在**当前页**上一张封面图从卡片矩形长到全屏；
 *   2. 动画结束：才导航到详情（详情本身是普通不透明页，`animation:'none'`）；
 *   3. 返回：先把同一张封面图铺满屏幕，再 `goBack()`，然后缩回卡片矩形；
 *   4. 全程导航都发生在「封面已经盖住整屏」的那一帧，所以看不到闪屏。
 *
 * 这里只存状态 + 通知，不画任何东西；绘制在 `ui/HeroTransitionHost.tsx`。
 */
export type HeroFrame = {
  x: number;
  y: number;
  w: number;
  h: number;
  coverUrl?: string;
  palette?: [string, string];
  seed?: string;
  at?: number;
};

export type HeroPhase = 'idle' | 'opening' | 'closing';

export type HeroState = {
  phase: HeroPhase;
  frame: HeroFrame | null;
};

const HERO_FRAME_TTL_MS = 2000;

let frame: HeroFrame | null = null;
let target: HeroFrame | null = null;
let state: HeroState = {phase: 'idle', frame: null};
let onFinish: (() => void) | null = null;
const listeners = new Set<(next: HeroState) => void>();
const targetListeners = new Set<(next: HeroFrame | null) => void>();

function emit(next: HeroState) {
  state = next;
  for (const listener of listeners) listener(state);
}

export function subscribeHero(listener: (next: HeroState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

/** 详情页自己的封面矩形（转场终点 / 返回起点）。 */
export function setHeroTarget(next: HeroFrame | null) {
  target = next;
  for (const listener of targetListeners) listener(target);
}

export function getHeroTarget(): HeroFrame | null {
  return target;
}

export function subscribeHeroTarget(listener: (next: HeroFrame | null) => void): () => void {
  targetListeners.add(listener);
  listener(target);
  return () => {
    targetListeners.delete(listener);
  };
}

export function getHeroFrame(): HeroFrame | null {
  if (!frame) return null;
  if (frame.at && Date.now() - frame.at > HERO_FRAME_TTL_MS) return null;
  return frame;
}

/** 卡片按下时调用：记录起点矩形。 */
export function setHeroFrame(next: HeroFrame | null) {
  frame = next;
}

/**
 * 开始「卡片 → 全屏」的展开；`navigate` 在封面铺满屏幕后才执行。
 * 如果已经在动画中，直接执行 navigate，避免叠动画。
 */
export function playHeroOpen(next: HeroFrame, navigate: () => void) {
  frame = next;
  target = null;
  for (const listener of targetListeners) listener(null);
  if (state.phase !== 'idle') {
    navigate();
    return;
  }
  onFinish = null;
  emit({phase: 'opening', frame: next});
  /* 先把封面画在当前页上，再导航；目标页挂载后会报上自己的封面矩形。 */
  requestAnimationFrame(() => requestAnimationFrame(navigate));
}

/**
 * 开始「全屏 → 卡片」的收回；`back`（通常是 nav.goBack）在封面铺满屏幕后执行。
 */
export function playHeroClose(back: () => void) {
  const current = getHeroFrame();
  if (!current || state.phase !== 'idle') {
    back();
    return;
  }
  onFinish = back;
  emit({phase: 'closing', frame: current});
}

/** 由 Host 在动画节点调用：先执行导航，再延时收掉封面。 */
export function runHeroFinish() {
  const fn = onFinish;
  onFinish = null;
  fn?.();
}

export function finishHero() {
  onFinish = null;
  emit({phase: 'idle', frame: null});
}
