/**
 * progressMotion.ts（运行时）—— 用 Reanimated 在 UI 线程给进度条做补间。
 *
 * 以前 Button / DownloadProgressBar 都用 RN Animated.timing + 固定 dur.accent：
 *   · 跨度再大也只补那么一小段，肉眼就是「啪」一下跳过去；
 *   · 而且跑在 JS 线程（useNativeDriver:false），主线程一忙（比如正在解析/渲染）就顿一下。
 * 现在换成 Reanimated：时长随跨度走（公式在 design/progressMotion.ts），在 UI 线程补间。
 * 下游拿到的仍是真实进度值，不造假。
 */
import {withTiming} from 'react-native-reanimated';
import {easing, motionMs} from '../design/motion';
import {progressDuration} from '../design/progressMotion';

export {isProgressReset, progressDuration} from '../design/progressMotion';

/** 把进度 shared value 补到 to（内部按 from→to 的跨度算时长）。曲线用动效真源的减速曲线。 */
export function animateProgress(value: {value: number}, from: number, to: number) {
  const clamped = Math.max(0, Math.min(1, to));
  value.value = withTiming(clamped, {
    duration: motionMs(progressDuration(from, clamped)),
    easing: easing.decel,
  });
}