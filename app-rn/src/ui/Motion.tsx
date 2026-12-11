import React, {useEffect, useRef} from 'react';
import {type StyleProp, type ViewStyle} from 'react-native';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import {distance, dur, easing, motionDelay, motionEnabled, motionMs} from '../design/motion';
import {textChildren} from './Text';

type FadeUpProps = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** 错峰延迟（网页卡片 28ms/张，封顶 200ms）。 */
  delay?: number;
  /** 默认 --dur-3（260ms）。 */
  duration?: number;
  /** 默认 --fx-rise（8px）；视图级可用 6px。 */
  distanceY?: number;
  /** 网页 cardIn 带 scale(.985)；不需要时传 1。 */
  scaleFrom?: number;
};

/**
 * 唯一进场容器：淡入 + 上移 + 轻微放大，参数与网页 `cardIn` / `viewIn` 同一套。
 * 列表用 `enterDelay(index)` 生成错峰，不允许每处自己写 delay 字面量。
 */
export function FadeUp({
  children,
  style,
  delay = 0,
  duration = dur.accent,
  distanceY = distance.rise,
  scaleFrom = 0.985,
}: FadeUpProps) {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = 0;
    progress.value = withDelay(
      motionDelay(delay),
      withTiming(1, {duration: motionMs(duration), easing: easing.standard}),
    );
  }, [progress, delay, duration]);

  const anim = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      {translateY: (1 - progress.value) * distanceY},
      {scale: 1 - (1 - progress.value) * (1 - scaleFrom)},
    ],
  }));

  return <Animated.View style={[style, anim]}>{textChildren(children)}</Animated.View>;
}

/**
 * 顶部 Tab 内容切换：淡入 + 10px 上移 + 0.995 缩放，`--motion-decel` 非线性曲线。
 * 最低透明度 0.4，不会露黑底（与整屏 fade 不是一回事）。
 */
export function TabPanel({
  activeKey,
  children,
  style,
}: {
  activeKey: string | number;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const progress = useSharedValue(1);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!motionEnabled()) {
      progress.value = 1;
      return;
    }
    progress.value = 0;
    progress.value = withTiming(1, {duration: motionMs(dur.accent), easing: easing.decel});
  }, [activeKey, progress]);

  const anim = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0.4, 1]),
    transform: [
      {translateY: interpolate(progress.value, [0, 1], [10, 0])},
      {scale: interpolate(progress.value, [0, 1], [0.995, 1])},
    ],
  }));

  return <Animated.View style={[style, anim]}>{textChildren(children)}</Animated.View>;
}

/** 选中态反馈（网页 chipPop）：触发值变化时弹一下。 */
export function usePopOnChange(trigger: unknown, pop: () => number) {  const scale = useSharedValue(1);
  const first = useRef(true);
  const popRef = useRef(pop);
  popRef.current = pop;

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    scale.value = popRef.current();
  }, [trigger, scale]);

  return useAnimatedStyle(() => ({transform: [{scale: scale.value}]}));
}
