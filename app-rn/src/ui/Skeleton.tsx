import React, {useEffect, useState} from 'react';
import {StyleSheet, View, type DimensionValue, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {colors, radius} from '../design/tokens';
import {motionEnabled, motionMs} from '../design/motion';

type Props = {
  width?: DimensionValue;
  height?: number;
  style?: ViewStyle;
  borderRadius?: number;
};

/**
 * 骨架块：一条柔光从左扫到右（不是整块忽明忽暗）。
 *
 * 与网页 `.skel` 同一口径（`linear-gradient(100deg, base 40%, highlight 50%, base 60%)`）：
 * 网页靠 CSS 渐变拿柔边，RN 没有渐变就用 **三层同相位、不同透明度的亮带** 叠出柔边 ——
 * 核心一条、两侧各一条更淡更宽 ⇒ 看上去是一条渐隐的扫光，而不是一块白砖划过。
 *
 * 站长 2026-12-09：「扫光动画非常难看，必须解决」。
 */
export function Skeleton({width = '100%', height = 14, style, borderRadius = radius.sm}: Props) {
  const [w, setW] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!motionEnabled() || w <= 0) return;
    progress.value = 0;
    progress.value = withRepeat(withTiming(1, {duration: motionMs(1600)}), -1, false);
  }, [w, progress]);

  /* 从 -带宽 走到 宽度+带宽：首尾都在块外，循环时看不到跳回。 */
  const band = Math.max(48, Math.round(w * 0.42));
  /* FX-2237aw：worklet 里抛错在 iOS 上会跨 JSI 直接 abort —— 一律兜住，出错就静止。 */
  const sweepA = useAnimatedStyle(() => {
    try {
      return {transform: [{translateX: -band + band * 0.225 + progress.value * (w + band)}]};
    } catch {
      return {};
    }
  });
  const sweepB = useAnimatedStyle(() => {
    try {
      return {transform: [{translateX: -band * 1.5 + progress.value * (w + band)}]};
    } catch {
      return {};
    }
  });

  return (
    <View
      onLayout={e => setW(e.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{width, height, borderRadius, backgroundColor: colors.panel2, overflow: 'hidden'}, style]}>
      {/* 外圈：宽、淡，负责把核心亮带的边缘化开 */}
      <Animated.View style={[styles.bandSoft, {width: band, height, borderRadius}, sweepB]} />
      {/* 核心：窄、亮一点点，不刺眼 */}
      <Animated.View style={[styles.bandCore, {width: band * 0.55, height, borderRadius}, sweepA]} />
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
  bandSoft: {
    position: 'absolute',
    top: 0,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  bandCore: {
    position: 'absolute',
    top: 0,
    left: 0,
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
});
