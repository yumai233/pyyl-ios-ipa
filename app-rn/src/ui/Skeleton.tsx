import React, {useEffect, useState} from 'react';
import {StyleSheet, View, type DimensionValue, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {colors, radius} from '../design/tokens';
import {dur, motionEnabled, motionMs} from '../design/motion';

type Props = {
  width?: DimensionValue;
  height?: number;
  style?: ViewStyle;
  borderRadius?: number;
};

/**
 * 骨架块：一条高光从左扫到右（不是整块忽明忽暗）。
 * 站长 2026-12-09：「骨架图要有扫光」。宽度要等布局出来才知道，所以用 onLayout 拿宽度。
 */
export function Skeleton({width = '100%', height = 14, style, borderRadius = radius.sm}: Props) {
  const [w, setW] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!motionEnabled() || w <= 0) return;
    progress.value = 0;
    progress.value = withRepeat(withTiming(1, {duration: motionMs(dur.shimmer)}), -1, false);
  }, [w, progress]);

  const sweep = useAnimatedStyle(() => ({
    transform: [{translateX: -w * 0.45 + progress.value * (w * 1.45)}],
  }));

  return (
    <View
      onLayout={e => setW(e.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{width, height, borderRadius, backgroundColor: colors.bg2, overflow: 'hidden'}, style]}>
      <Animated.View style={[styles.band, sweep]} />
    </View>
  );
}

export function SkeletonDial({size = 140}: {size?: number}) {
  return (
    <View style={styles.dialWrap}>
      <Skeleton width={size} height={size} borderRadius={size / 2} />
    </View>
  );
}

const styles = StyleSheet.create({
  dialWrap: {alignItems: 'center'},
  band: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '42%',
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
});
