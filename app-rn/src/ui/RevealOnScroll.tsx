import React, {useEffect, useRef} from 'react';
import {useWindowDimensions, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import {fadeInUp, motionMs} from '../design/motion';

/**
 * 淡入上移（Fade in up）—— 元素快进入屏幕时，从下方 30px、透明开始，
 * 往上回到原位并变清楚。参数在 `design/motion.ts` 的 `fadeInUp`：
 *   800ms / 30px / cubic-bezier(0.33, 1, 0.68, 1)
 *
 * 三条硬约束：
 *   ① 内容默认就是最终状态（opacity 1 / translateY 0），只有量到「在屏幕下方」后才藏；
 *   ② 系统开启「减少动态」时完全不藏、不播；
 *   ③ 量不到 / 观察器没跑时，兜底计时器会把内容恢复成最终状态，绝不长期藏内容。
 */
export function RevealOnScroll({
  children,
  scrollY,
  style,
}: {
  children: React.ReactNode;
  /** 外层 ScrollView 的滚动偏移（worklet 共享值）。 */
  scrollY: SharedValue<number>;
  style?: StyleProp<ViewStyle>;
}) {
  const {height} = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  /* worklet 里不能调用普通 JS 函数：时长和曲线在 JS 侧先取好。 */
  const duration = motionMs(fadeInUp.duration);
  const ease = fadeInUp.easing;
  const ref = useRef<any>(null);
  const startY = useSharedValue(0);
  const itemH = useSharedValue(0);
  const armed = useSharedValue(false);
  const shown = useSharedValue(false);
  const opacity = useSharedValue(1);
  const translateY = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion) {
      opacity.value = 1;
      translateY.value = 0;
      armed.value = false;
      shown.value = true;
      return;
    }
    let safety: ReturnType<typeof setTimeout> | null = null;
    const timer = setTimeout(() => {
      ref.current?.measureInWindow?.((_x: number, y: number, _w: number, h: number) => {
        startY.value = y + scrollY.value;
        itemH.value = h;
        const alreadyVisible = y < height - 40;
        opacity.value = 0;
        translateY.value = fadeInUp.distance;
        if (alreadyVisible) {
          /* 首屏已经露出来的：马上播，并在 1.5s 后强制回最终态（动画没跑也不会藏住）。 */
          shown.value = true;
          opacity.value = withTiming(1, {duration, easing: ease});
          translateY.value = withTiming(0, {duration, easing: ease});
          safety = setTimeout(() => {
            opacity.value = 1;
            translateY.value = 0;
          }, 1500);
        } else {
          armed.value = true;
          /* 观察器万一没跑（脚本异常 / 没滚动事件）：10s 后恢复可见。 */
          safety = setTimeout(() => {
            opacity.value = 1;
            translateY.value = 0;
            shown.value = true;
          }, 10000);
        }
      });
    }, 24);
    return () => {
      clearTimeout(timer);
      if (safety) clearTimeout(safety);
    };
  }, [reduceMotion, height, duration, ease, opacity, translateY, armed, shown, startY, itemH, scrollY]);

  useAnimatedReaction(
    () => scrollY.value,
    y => {
      if (!armed.value || shown.value) return;
      const top = startY.value - y;
      if (top < height - 40 && top + itemH.value > 0) {
        shown.value = true;
        opacity.value = withTiming(1, {duration, easing: ease});
        translateY.value = withTiming(0, {duration, easing: ease});
      }
    },
  );

  const anim = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{translateY: translateY.value}],
  }));

  return (
    <Animated.View ref={ref} collapsable={false} style={[style, anim]}>
      {children}
    </Animated.View>
  );
}
