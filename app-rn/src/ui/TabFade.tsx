import React, {useCallback} from 'react';
import {StyleSheet} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {useFocusEffect} from '@react-navigation/native';
import {colors} from '../design/tokens';
import {dur, easing, motionMs} from '../design/motion';

/**
 * FX-2237cm：切 Tab 的「轻入」——只做 opacity，不触发布局（FX-2191 的教训）。
 * 单独一个文件，RootNavigator 本身保持零 reanimated（FX-2237bf 的纪律）。
 */
export function TabFade({children}: {children: React.ReactNode}) {
  const opacity = useSharedValue(0.55);
  useFocusEffect(
    useCallback(() => {
      opacity.value = 0.55;
      opacity.value = withTiming(1, {duration: motionMs(dur.normal), easing: easing.decel});
    }, [opacity]),
  );
  const style = useAnimatedStyle(() => ({opacity: opacity.value}));
  return <Animated.View style={[styles.root, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
});
