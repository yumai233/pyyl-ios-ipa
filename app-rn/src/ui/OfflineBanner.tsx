import React from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {FadeInUp} from 'react-native-reanimated';
import {colors, space} from '../design/tokens';
import {dur, easing, motionMs} from '../design/motion';
import {Icon} from './Icon';
import {Text} from './Text';

/** 离线横幅：高度 32，warn 文字 + panel2 底（契约 §6.8）。 */
export function OfflineBanner({visible, text}: {visible: boolean; text?: string}) {
  if (!visible) return null;
  return (
    <Animated.View
      entering={FadeInUp.duration(motionMs(dur.normal)).easing(easing.standard)}
      style={styles.wrap}
      accessibilityRole="alert">
      <Icon name="offline" size={14} color="warn" />
      <Text variant="label" color="warn" style={styles.text}>
        {text ?? '离线 · 显示上次同步的内容'}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    height: 32,
    backgroundColor: colors.panel2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.m,
  },
  text: {marginLeft: space.s},
});
