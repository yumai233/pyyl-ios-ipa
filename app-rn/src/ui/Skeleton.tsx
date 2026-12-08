import React, {useEffect} from 'react';
import {StyleSheet, View, type DimensionValue, type ViewStyle} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {colors, radius} from '../design/tokens';
import {dur, motionEnabled, motionMs} from '../design/motion';

type Props = {
  width?: DimensionValue;
  height?: number;
  style?: ViewStyle;
  borderRadius?: number;
};

/** 骨架块：1.2s 循环微光（withRepeat），只在加载态出现。 */
export function Skeleton({width = '100%', height = 14, style, borderRadius = radius.sm}: Props) {
  const pulse = useSharedValue(0.45);

  useEffect(() => {
    if (!motionEnabled()) {
      pulse.value = 0.7;
      return;
    }
    const half = Math.round(motionMs(dur.shimmer) / 2);
    pulse.value = withRepeat(
      withSequence(withTiming(1, {duration: half}), withTiming(0.45, {duration: half})),
      -1,
      false,
    );
  }, [pulse]);

  const animated = useAnimatedStyle(() => ({opacity: pulse.value}));

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{width, height, borderRadius, backgroundColor: colors.bg2}, animated, style]}
    />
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
});
