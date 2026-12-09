/**
 * hero.ts —— 卡片 → 详情的共享元素位置接力。
 *
 * 站长 2026-12-09 / 12-11：「点表盘必须自然放大覆盖全屏，不能突然弹出来」。
 *
 * 分工（2026-12-09 重做后）：
 *   1. 卡片按下时 `setHeroFrame(封面窗口坐标)`（只交坐标，不画任何东西）；
 *   2. 导航；
 *   3. 详情挂载时 `takeHeroFrame()`，**整页**从这块矩形长到全屏，返回时缩回去。
 * 为什么只交坐标：真正的动画必须由目标页自己画（否则会被 native-stack 的原生页面盖住）；
 * 详见 `docs/APP-HERO-TRANSITION.md`。
 */
export type HeroFrame = {
  x: number;
  y: number;
  w: number;
  h: number;
  coverUrl?: string;
  palette?: [string, string];
  seed?: string;
  /** 什么时候量的（毫秒）。导航被打断时旧帧不能拿去用。 */
  at?: number;
};

/** 2 秒还没被取走，就当这次导航没发生（避免下一次从错误的位置长出来）。 */
const HERO_FRAME_TTL_MS = 2000;

let pending: HeroFrame | null = null;

export function setHeroFrame(frame: HeroFrame | null) {
  pending = frame;
}

export function takeHeroFrame(): HeroFrame | null {
  const frame = pending;
  pending = null;
  if (!frame) return null;
  if (frame.at && Date.now() - frame.at > HERO_FRAME_TTL_MS) return null;
  return frame;
}
