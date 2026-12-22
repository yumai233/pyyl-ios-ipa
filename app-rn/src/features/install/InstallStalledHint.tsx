/**
 * InstallStalledHint.tsx —— 进度停滞时的动效提示（FX-2702）。
 * 只做 UI 线程的轻呼吸（Reanimated），告诉用户仍在努力；不伪造下一阶段进度。
 */
import React, {useEffect} from 'react';
import {StyleSheet, type StyleProp, View, type ViewStyle} from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {colors} from '../../design/tokens';
import {easing, motionEnabled, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';

export function InstallStalledHint({
  label,
  style,
}: {
  label: string;
  style?: StyleProp<ViewStyle>;
}) {
  const pulse = useSharedValue(1);

  useEffect(() => {
    try {
      cancelAnimation(pulse);
      if (!motionEnabled()) {
        pulse.value = 1;
        return;
      }
      pulse.value = withRepeat(
        withSequence(
          withTiming(0.35, {duration: motionMs(520), easing: easing.standard}),
          withTiming(1, {duration: motionMs(520), easing: easing.standard}),
        ),
        -1,
        false,
      );
    } catch {
      pulse.value = 1;
    }
    return () => {
      try {
        cancelAnimation(pulse);
      } catch {
        /* 卸载时动画引擎不可用不影响页面 */
      }
    };
  }, [pulse]);

  const alphaStyle = useAnimatedStyle(() => ({opacity: 0.55 + 0.45 * pulse.value}));

  return (
    <Animated.View
      style={[styles.row, style, alphaStyle]}
      accessibilityRole="text"
      accessibilityLiveRegion="polite">
      <View style={styles.dot} />
      <Text variant="label" weight="700" color="accent" align="center">
        {label}
      </Text>
      <View style={styles.dot} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: colors.accent,
  },
});
