/**
 * motion.ts —— 唯一动效真源：完全对齐网页用户端（`src/web/styles/user-page.css`
 * 的 `--dur-1..5` / `--motion-*` 与 `components/motion-fx.js`）。
 *
 * 网页口径（逐字）：
 *   --dur-1:120ms  --dur-2:180ms  --dur-3:260ms  --dur-4:380ms  --dur-5:520ms
 *   --detail-dur:200ms
 *   --motion-decel:cubic-bezier(.22,.9,.26,1)
 *   --motion-std:cubic-bezier(.2,.7,.3,1)
 *   --motion-spring:cubic-bezier(.34,1.32,.64,1)
 *   --motion-spring-soft:cubic-bezier(.24,.7,.3,1)
 *   --fx-rise:8px  --view-rise:6px
 *   按钮按压：0.965 / 100ms 标准曲线，抬起 1 / 200ms 弹簧
 *   卡片进场：translateY(8px) + scale(.985)，260ms 标准
 *   视图切换：横向 18px，180ms 减速
 *   底部浮起：translateY(26px) + 淡入，200ms 弹簧
 *
 * 兼容 shim：`motion.spring` / `motion.press` / `motion.fadeUp` 保留给旧调用点。
 * 新增动效只许从这里取值，禁止再写字面量时长/曲线。
 */
import {
  Easing,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
  type WithSpringConfig,
} from 'react-native-reanimated';

export const dur = {
  /** --dur-1：快速交互 */
  fast: 120,
  /** --dur-2：普通状态变化 */
  normal: 180,
  /** --dur-3：卡片/视图进场 */
  accent: 260,
  /** --dur-4：较大区域 */
  transition: 380,
  /** 大面板 */
  big: 260,
  /** 整页 */
  page: 380,
  /** --dur-5：全屏浮层 */
  sheet: 520,
  /** --detail-dur：详情浮层 */
  detail: 200,
  /** 按钮按压（web FlexFX 100/200） */
  pressIn: 100,
  pressOut: 200,
  /** 图标旋转 / 骨架 shimmer */
  spinner: 900,
  shimmer: 1200,
  /** 按钮/进度条脉冲（不确定态） */
  pulse: 620,
  /** 扫描环慢呼吸 */
  scanPulse: 1800,
  /** 创作页加载环一圈 */
  spinFast: 1100,
  /** 连接成功的礼花（一次性） */
  confetti: 1100,
  /** 扫描虚线环转一圈 */
  spin: 9000,
  /** FX-2689：安装屏屏孔内水位表面两层水波（后层慢、前层快） */
  waterBack: 1700,
  waterFront: 1150,
} as const;

export const easing = {
  /** --motion-decel：入场 */
  decel: Easing.bezier(0.22, 0.9, 0.26, 1).factory(),
  /** --motion-std：状态变化（旧代码叫 standard） */
  standard: Easing.bezier(0.2, 0.7, 0.3, 1).factory(),
  /** --motion-spring：轻微过冲（9.5%） */
  spring: Easing.bezier(0.34, 1.32, 0.64, 1).factory(),
  /** --motion-spring-soft：轻反冲（2.8%） */
  springSoft: Easing.bezier(0.24, 0.7, 0.3, 1).factory(),
  linear: Easing.linear,
  /** 兼容旧名 */
  emphasized: Easing.bezier(0.22, 0.9, 0.26, 1).factory(),
  exit: Easing.bezier(0.4, 0, 1, 1).factory(),
} as const;

/** 位移上限（网页 `--fx-rise` / `--view-rise` / sheetUp / Tab 横移）。 */
export const distance = {
  rise: 8,
  view: 6,
  sheet: 26,
  tab: 18,
  toast: 8,
} as const;

/** 淡入上移（Fade in up）：站长 2026-12-10 指定的 800ms / 30px / cubic-bezier(0.33, 1, 0.68, 1)。 */
export const fadeInUp = {
  duration: 800,
  distance: 30,
  easing: Easing.bezier(0.33, 1, 0.68, 1).factory(),
} as const;

/** Material 3 明快动效（Android 优先；iOS 能复用就复用）。 */
export const material = {
  /** 触控涟漪：从点击坐标扩散到覆盖按钮。 */
  ripple: 420,
  /** 居中弹层：微缩放 + 淡入。 */
  dialog: 180,
  /** 通知叠层：进入/收起。 */
  notification: 220,
  /** 背景有机色块：一个完整呼吸周期。 */
  blob: 16000,
  /** 弹层起始缩放（0.96 = 轻微放大感，不是从 0 弹）。 */
  dialogScale: 0.96,
} as const;

/** 旧调用点仍用 withSpring(spring)；数值与网页弹簧视觉一致。 */
export const spring: WithSpringConfig = {
  damping: 18,
  stiffness: 180,
  mass: 0.9,
};

/* ---------------- 动效强度（设置 → 动效） ---------------- */

export type MotionLevel = 'standard' | 'minimal' | 'off';

let motionLevel: MotionLevel = 'standard';

export function setMotionLevel(level: MotionLevel): void {
  motionLevel = level;
}

export function getMotionLevel(): MotionLevel {
  return motionLevel;
}

export function motionEnabled(): boolean {
  return motionLevel !== 'off';
}

/** web `minimal` = 时长 ×0.7；`off` = 0（不演）。 */
export function motionMs(ms: number): number {
  if (motionLevel === 'off') return 0;
  return motionLevel === 'minimal' ? Math.round(ms * 0.7) : ms;
}

export function motionDelay(ms: number): number {
  return motionLevel === 'off' ? 0 : ms;
}

export const timing = {
  fast: (to: number) => withTiming(to, {duration: motionMs(dur.fast), easing: easing.standard}),
  normal: (to: number) => withTiming(to, {duration: motionMs(dur.normal), easing: easing.standard}),
  accent: (to: number) => withTiming(to, {duration: motionMs(dur.accent), easing: easing.decel}),
  transition: (to: number) =>
    withTiming(to, {duration: motionMs(dur.transition), easing: easing.decel}),
};

export const motion = {
  spring: (to: number) => withSpring(to, spring),
  /** 网页按钮：按下 0.965/100ms，抬起 1/200ms 弹簧。 */
  press: {
    in: () => withTiming(0.965, {duration: motionMs(dur.pressIn), easing: easing.standard}),
    out: () => withTiming(1, {duration: motionMs(dur.pressOut), easing: easing.spring}),
  },
  /** 列表进场：淡入 + 上移 8（网页 `--fx-rise`）。 */
  fadeUp: {
    translateY: distance.rise,
    opacity: 0,
  },
};

/** web `chipPop`：1 → 1.14 → 1，180ms 弹簧。 */
export function chipPop() {
  if (!motionEnabled()) return withTiming(1, {duration: 0});
  return withSequence(
    withTiming(1.14, {duration: motionMs(81), easing: easing.spring}),
    withTiming(1, {duration: motionMs(99), easing: easing.spring}),
  );
}

/** web `likePop`：1 → 1.32 → .94 → 1，260ms 弹簧。 */
export function likePop() {
  if (!motionEnabled()) return withTiming(1, {duration: 0});
  return withSequence(
      withTiming(1.08, {duration: motionMs(90), easing: easing.spring}),
      withTiming(1, {duration: motionMs(110), easing: easing.spring}),
    );
}

/** 详情点赞 / 收藏 / 分享的轻微弹动：1 → 1.2 → 1（260ms 弹簧，只弹图标不抖布局）。 */
export function reactionPop() {
  if (!motionEnabled()) return withTiming(1, {duration: 0});
  return withSequence(
    withTiming(1.2, {duration: motionMs(90), easing: easing.spring}),
    withTiming(1, {duration: motionMs(dur.accent - 90), easing: easing.spring}),
  );
}

/** 进场延迟：网页卡片网格 28ms 一档、封顶 200ms。 */
export function enterDelay(index: number, step = 28, max = 200): number {
  return motionDelay(Math.min(index * step, max));
}

/** 通用带延迟 timing（FadeUp 用）。 */
export function enterTiming(to: number, duration: number, delay = 0) {
  return withDelay(motionDelay(delay), withTiming(to, {duration: motionMs(duration), easing: easing.decel}));
}
