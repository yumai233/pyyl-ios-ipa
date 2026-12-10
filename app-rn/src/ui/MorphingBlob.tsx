import React, {useEffect} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {colors} from '../design/tokens';
import {easing, material, motionMs} from '../design/motion';

/**
 * Material 背景：柔和、缓慢呼吸的有机色块。
 * 只是背景，pointerEvents 永远 none；减少动态时停在中间帧，不做循环。
 */
export function MorphingBlob() {
  const reduceMotion = useReducedMotion();
  const p = useSharedValue(0.35);

  useEffect(() => {
    if (reduceMotion) {
      p.value = 0.35;
      return;
    }
    p.value = withRepeat(
      withTiming(1, {duration: motionMs(material.blob), easing: easing.standard}),
      -1,
      true,
    );
  }, [reduceMotion, p]);

  const one = useAnimatedStyle(() => ({
    transform: [{translateX: -18 + 36 * p.value}, {translateY: 10 - 20 * p.value}, {scale: 0.92 + 0.16 * p.value}],
  }));
  const two = useAnimatedStyle(() => ({
    transform: [{translateX: 16 - 30 * p.value}, {translateY: -8 + 18 * p.value}, {scale: 1.04 - 0.12 * p.value}],
  }));
  const three = useAnimatedStyle(() => ({
    transform: [{translateX: -10 + 20 * p.value}, {translateY: -14 + 24 * p.value}, {scale: 0.96 + 0.1 * p.value}],
  }));

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[styles.blob, styles.one, one]} />
      <Animated.View style={[styles.blob, styles.two, two]} />
      <Animated.View style={[styles.blob, styles.three, three]} />
    </View>
  );
}

const styles = StyleSheet.create({
  blob: {position: 'absolute', borderRadius: 999, opacity: 0.5},
  one: {width: 260, height: 260, left: -90, top: 40, backgroundColor: colors.accentSoft},
  two: {width: 220, height: 220, right: -70, top: 220, backgroundColor: colors.glow, opacity: 0.16},
  three: {width: 300, height: 300, left: 40, bottom: -120, backgroundColor: colors.brandGold, opacity: 0.07},
});
