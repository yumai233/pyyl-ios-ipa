import React, {useEffect} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useReducedMotion, useSharedValue, withTiming} from 'react-native-reanimated';
import {dur, easing, motionMs} from '../design/motion';

/**
 * Material 菜单形变：三条线段 ↔ 叉。
 * 不是换图标，是同一组线段在动；关闭态三条横线，打开态上下两条转 45°、中间淡出。
 */
export function MenuMorphIcon({
  open,
  size = 20,
  color = '#171311',
}: {
  open: boolean;
  size?: number;
  color?: string;
}) {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    if (reduceMotion) {
      progress.value = open ? 1 : 0;
      return;
    }
    progress.value = withTiming(open ? 1 : 0, {duration: motionMs(dur.normal), easing: easing.standard});
  }, [open, progress, reduceMotion]);

  const span = Math.max(10, size - 4);
  const gap = Math.round(size * 0.32);
  const bar = Math.max(1.5, Math.round(size * 0.1));

  const top = useAnimatedStyle(() => ({
    transform: [{translateY: gap * progress.value}, {rotate: `${45 * progress.value}deg`}],
  }));
  const middle = useAnimatedStyle(() => ({
    opacity: 1 - progress.value,
    transform: [{scaleX: 1 - 0.35 * progress.value}],
  }));
  const bottom = useAnimatedStyle(() => ({
    transform: [{translateY: -gap * progress.value}, {rotate: `${-45 * progress.value}deg`}],
  }));

  return (
    <View style={[styles.root, {width: size, height: size}]}>
      <Animated.View style={[styles.bar, {width: span, height: bar, backgroundColor: color}, top]} />
      <Animated.View style={[styles.bar, {width: span, height: bar, backgroundColor: color}, middle]} />
      <Animated.View style={[styles.bar, {width: span, height: bar, backgroundColor: color}, bottom]} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {alignItems: 'center', justifyContent: 'center'},
  bar: {position: 'absolute', borderRadius: 999},
});
