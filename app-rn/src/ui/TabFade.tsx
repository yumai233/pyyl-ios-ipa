import React, {useCallback} from 'react';
import {StyleSheet} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {useFocusEffect} from '@react-navigation/native';
import {colors} from '../design/tokens';
import {dur, easing, motionMs} from '../design/motion';

/**
 * 切 Tab 的「轻入」——只做 opacity，不触发布局（FX-2191 的教训）。
 *
 * 2026-12-14（站长：「tab 之间切换要卡一下才过去」）：旧值从 0.55 起淡入 ——
 * 每次切页都先明显变暗一下再亮，看起来像闪了一下/卡了一下。
 * 现在只做 0.94 → 1 的轻微收尾（120ms），接近主流 App 的「立即切换」。
 */
export function TabFade({children}: {children: React.ReactNode}) {
  const opacity = useSharedValue(0.94);
  useFocusEffect(
    useCallback(() => {
      opacity.value = 0.94;
      opacity.value = withTiming(1, {duration: motionMs(dur.fast), easing: easing.decel});
    }, [opacity]),
  );
  const style = useAnimatedStyle(() => ({opacity: opacity.value}));
  return <Animated.View style={[styles.root, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
});
