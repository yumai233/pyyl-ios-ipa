import React from 'react';
import {StyleSheet} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {easing, motionMs} from '../design/motion';

/**
 * FX-2237cm：创作中心的「轻入」——淡入 + 8px 上浮（只此一次，不跑循环）。
 * 单独一个文件，RootNavigator 本身保持零 reanimated（FX-2237bf 的纪律）。
 */
export function EnterFade({children}: {children: React.ReactNode}) {
  const p = useSharedValue(0);
  React.useEffect(() => {
    p.value = withTiming(1, {duration: motionMs(220), easing: easing.decel});
  }, [p]);
  const style = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{translateY: (1 - p.value) * 8}],
  }));
  return <Animated.View style={[styles.root, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({root: {flex: 1}});
