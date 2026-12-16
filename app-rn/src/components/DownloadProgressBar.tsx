/**
 * DownloadProgressBar.tsx —— 下载 / 打包进度浮层（唯一一份 UI）
 *
 * 出现在：下载表盘 ZIP/BIN、打包编译表盘、选网页字体、发布/装表前准备字库、官方字模取帧。
 * 不挡操作（pointerEvents none），结束 320ms 后自动收起。
 * 只显示百分比（或不确定态）。
 */
import React, {useEffect, useRef} from 'react';
import {Animated, StyleSheet, View} from 'react-native';
import {Text} from '../ui/Text';
import {colors, radius, space} from '../design/tokens';
import {dur, easing} from '../design/motion';
import {useDownloadProgress} from '../data/local/downloadProgress';

export function DownloadProgressBar() {
  const {active, label, ratio} = useDownloadProgress();
  const pulse = useRef(new Animated.Value(0.45)).current;
  const fill = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!active || ratio != null) {
      pulse.setValue(0.45);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {toValue: 1, duration: dur.pulse, easing: easing.standard, useNativeDriver: true}),
        Animated.timing(pulse, {toValue: 0.35, duration: dur.pulse, easing: easing.standard, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, ratio, pulse]);

  const percent = ratio == null ? null : Math.round(ratio * 100);
  useEffect(() => {
    if (percent == null) return;
    Animated.timing(fill, {
      toValue: Math.max(0.03, percent / 100),
      duration: dur.accent,
      easing: easing.decel,
      useNativeDriver: false,
    }).start();
  }, [percent, fill]);
  const fillWidth = fill.interpolate({inputRange: [0, 1], outputRange: ['0%', '100%']});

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
            <Animated.View
              style={[
                styles.fill,
                percent == null ? {width: '36%', opacity: pulse} : {width: fillWidth},
              ]}
            />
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
});
