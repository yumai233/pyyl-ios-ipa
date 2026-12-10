import React, {useEffect} from 'react';
import {StyleSheet} from 'react-native';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {easing, material, motionMs} from '../design/motion';

/**
 * Material 触控涟漪：从手指按下的坐标扩散，覆盖整个按钮后淡出。
 * 只负责那一圈；按钮负责裁剪（overflow: hidden + 同圆角）。
 * 减少动态 / iOS 不渲染（调用方决定）。
 */
export function MaterialRipple({
  x,
  y,
  size,
  color,
  onDone,
}: {
  x: number;
  y: number;
  /** 覆盖按钮所需直径（由按钮量自己宽高后传入）。 */
  size: number;
  color: string;
  onDone?: () => void;
}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(1, {duration: motionMs(material.ripple), easing: easing.decel}, finished => {
      if (finished && onDone) runOnJS(onDone)();
    });
  }, [progress, onDone]);

  const style = useAnimatedStyle(() => ({
    transform: [
      {translateX: x - size / 2},
      {translateY: y - size / 2},
      {scale: 0.18 + 0.82 * progress.value},
    ],
    opacity: 0.34 * (1 - progress.value),
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.dot,
        {width: size, height: size, borderRadius: size / 2, backgroundColor: color},
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  dot: {position: 'absolute', left: 0, top: 0},
});
