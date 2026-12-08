import {useEffect, useRef} from 'react';
import {useIsFocused, useNavigationState} from '@react-navigation/native';
import {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {distance, dur, easing, motionEnabled, motionMs} from './motion';

/**
 * Tab/页面进场：与网页用户端同一形态 —— 横向 18px + 淡入，180ms 减速曲线，
 * 方向跟底栏顺序（`viewInNext` / `viewInPrev`）。
 * bottom-tabs v6 没有 `animation` 选项，这里用 focus 事件驱动。
 */
export function useScreenFadeStyle() {
  const focused = useIsFocused();
  const index = useNavigationState(state => state?.index ?? 0);
  const prevIndex = useRef(index);
  const direction = useRef(1);
  const opacity = useSharedValue(1);
  const translateX = useSharedValue(0);

  useEffect(() => {
    if (index !== prevIndex.current) {
      direction.current = index > prevIndex.current ? 1 : -1;
      prevIndex.current = index;
    }
  }, [index]);

  useEffect(() => {
    if (!focused) return;
    if (!motionEnabled()) {
      opacity.value = 1;
      translateX.value = 0;
      return;
    }
    opacity.value = 0;
    translateX.value = distance.tab * direction.current;
    opacity.value = withTiming(1, {duration: motionMs(dur.normal), easing: easing.decel});
    translateX.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel});
  }, [focused, opacity, translateX]);

  return useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{translateX: translateX.value}],
  }));
}
