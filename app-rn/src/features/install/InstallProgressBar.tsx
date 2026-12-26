/**
 * InstallProgressBar.tsx —— 安装流程「唯一一条」0–100% 丝滑进度条（FX-2698）。
 *
 * 只画轨道 + 填充；百分比/「安装中」由调用方按同一份 installProgress 状态显示。
 * 填充使用 Reanimated 在 UI 线程平滑补间；等待真实阶段到上限时在条内做一条内部微光，
 * 不往前伪造进度。
 */
import React, {useEffect} from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {colors} from '../../design/tokens';
import {easing, motionEnabled, motionMs} from '../../design/motion';

export function InstallProgressBar({
  percent,
  shimmer = false,
  height = 8,
  style,
}: {
  percent: number;
  /** 到当前阶段上限/等待真实动作时传 true：只在填充内部做轻微微光。 */
  shimmer?: boolean;
  height?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const target = Math.max(0, Math.min(1, (Number.isFinite(percent) ? percent : 0) / 100));
  const fill = useSharedValue(target);
  const sweep = useSharedValue(0);

  useEffect(() => {
    try {
      /* 百分比本身已是平滑逐格推进；线性短补间顺着接上，不再每次更新都重启缓动曲线造成小抖动。 */
      fill.value = withTiming(target, {duration: motionMs(120), easing: easing.linear});
    } catch {
      fill.value = target;
    }
  }, [fill, target]);

  useEffect(() => {
    cancelAnimation(sweep);
    if (!shimmer || !motionEnabled()) {
      sweep.value = 0;
      return;
    }
    sweep.value = withRepeat(
      withTiming(1, {duration: motionMs(1100), easing: easing.linear}),
      -1,
      false,
    );
    return () => cancelAnimation(sweep);
  }, [shimmer, sweep]);

  const fillStyle = useAnimatedStyle(() => ({width: `${Math.max(0, Math.min(1, fill.value)) * 100}%`}));
  const sweepStyle = useAnimatedStyle(() => ({transform: [{translateX: -56 + sweep.value * 336}]}));

  return (
    <View style={[styles.track, {height, borderRadius: height / 2}, style]} accessibilityRole="progressbar">
      <Animated.View style={[styles.fill, {height, borderRadius: height / 2}, fillStyle]}>
        {shimmer ? (
          <Animated.View pointerEvents="none" style={[styles.sweep, {height}, sweepStyle]} />
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    width: '100%',
    backgroundColor: colors.panel2,
    overflow: 'hidden',
  },
  fill: {
    backgroundColor: colors.accent,
    overflow: 'hidden',
  },
  sweep: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 56,
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
});
