/**
 * DownloadProgressBar.tsx —— 下载 / 打包进度浮层（唯一一份 UI）
 *
 * 出现在：下载表盘 ZIP/BIN、打包编译表盘、选网页字体、发布/装表前准备字库、官方字模取帧。
 * 不挡操作（pointerEvents none），结束 320ms 后自动收起。
 * 只显示百分比（或不确定态）。
 */
import React, {useEffect, useRef} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {Text} from '../ui/Text';
import {colors, radius, space} from '../design/tokens';
import {dur, easing, motionEnabled, motionMs} from '../design/motion';
import {animateProgress, isProgressReset} from '../ui/progressMotion';
import {useDownloadProgress} from '../data/local/downloadProgress';

export function DownloadProgressBar() {
  const {active, label, ratio} = useDownloadProgress();
  /* FX-2662（真机闪退）：这里的 Animated.View 是 Reanimated 的，以前不确定态把
     RN 的 `new RNAnimated.Value(0.45)` 直接塞进 style.opacity —— Reanimated 不认 RN 的
     Animated.Value，原样过给原生属性 opacity，Android 把它读成 ReadableNativeMap，
     崩在 `FloatPropSetter … cannot be cast to java.lang.Double`。
     现在脉冲和填充都用 Reanimated 自己的 sharedValue + useAnimatedStyle，同一个驱动。 */
  const pulse = useSharedValue(0.45);
  const fill = useSharedValue(0);
  const fillTarget = useRef(0);

  useEffect(() => {
    cancelAnimation(pulse);
    if (!active || ratio != null || !motionEnabled()) {
      pulse.value = ratio != null ? 0.45 : (active ? 0.7 : 0.45);
      return;
    }
    const one = motionMs(dur.pulse);
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, {duration: one, easing: easing.standard}),
        withTiming(0.35, {duration: one, easing: easing.standard}),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(pulse);
  }, [active, ratio, pulse]);

  const percent = ratio == null ? null : Math.round(ratio * 100);
  useEffect(() => {
    if (!active) {
      fill.value = 0;
      fillTarget.current = 0;
      return;
    }
    if (percent == null) return;
    /* 2026-12-18（站长）：0→80/90 这种大跨度也要丝滑补过去（UI 线程补间，时长随跨度走）。 */
    const to = Math.max(0.03, Math.min(1, percent / 100));
    const from = fillTarget.current;
    fillTarget.current = to;
    if (isProgressReset(from, to)) {
      fill.value = to;
      return;
    }
    if (Math.abs(to - from) < 0.0005) return;
    animateProgress(fill, from, to);
  }, [active, percent, fill]);
  const fillStyle = useAnimatedStyle(() => ({width: `${Math.max(0, Math.min(1, fill.value)) * 100}%`}));
  const pulseStyle = useAnimatedStyle(() => ({opacity: pulse.value}));

  /* 2026-12-14（真机闪退）：
     `IllegalStateException: SafeAreaProvider contains null child at index 2 …` ——
     本组件就挂在 SafeAreaProvider 的直接子层，过去 `if (!active) return null` 会让
     **原生子视图从 3 个变成 2 个**；Android 15/16 在一次绘制中删子视图会直接抛这个异常。
     现在外层容器**永远挂载**（隐藏时 0×0、透明、不接事件），只切换里面的内容。 */
  return (
    <View pointerEvents="none" style={active ? styles.wrap : styles.hiddenHost} accessibilityLiveRegion="polite">
      {active ? (
        <View style={styles.card}>
          <View style={styles.head}>
            <Text variant="caption" weight="700" numberOfLines={1} style={styles.label}>
              {label || '正在下载'}
            </Text>
            <Text variant="label" color="muted2" style={styles.percent}>
              {percent == null ? '处理中…' : `${percent}%`}
            </Text>
          </View>
          <View style={styles.track}>
            {percent == null ? (
              <Animated.View style={[styles.fill, styles.fillPulse, pulseStyle]} />
            ) : (
              <Animated.View style={[styles.fill, fillStyle]} />
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hiddenHost: {
    position: 'absolute',
    width: 0,
    height: 0,
    opacity: 0,
    overflow: 'hidden',
  },
  wrap: {
    position: 'absolute',
    left: space.l,
    right: space.l,
    bottom: 96,
    zIndex: 999,
    elevation: 12,
  },
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 4},
  },
  head: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: 6},
  label: {flex: 1, minWidth: 0},
  percent: {minWidth: 56, textAlign: 'right'},
  track: {height: 6, borderRadius: 3, backgroundColor: 'transparent', overflow: 'hidden'},
  fill: {height: 6, borderRadius: 3, backgroundColor: colors.accent},
  fillPulse: {width: '36%'},
});
