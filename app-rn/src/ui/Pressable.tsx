import React from 'react';
import {Platform, StyleSheet} from 'react-native';
import {Pressable as RNPressable, type PressableProps, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import {motion} from '../design/motion';
import {colors} from '../design/tokens';
import {textChildren} from './Text';

type Props = PressableProps & {
  style?: StyleProp<ViewStyle>;
  /** 外层容器样式：需要裁剪 ripple 圆角时用（Android） */
  containerStyle?: StyleProp<ViewStyle>;
  /** Android 原生水波纹：可点的卡片/行/胶囊用它，代替缩放；iOS 不受影响 */
  ripple?: boolean;
  /**
   * @deprecated 网页只有一档按压（0.965 / 100ms 进 → 200ms 弹簧出）。
   * 为满足「同一功能同一形态」，这里忽略旧调用点传的值，统一用 `motion.press`。
   */
  scaleTo?: number;
  children?: React.ReactNode;
};

/**
 * 唯一「可按」容器。两种反馈，按平台分工：
 *   · iOS：缩放（0.965 / 100ms / 200ms 弹簧，与网页 FlexFX 一致）；
 *   · Android：系统水波纹（`android_ripple`），不再额外做 transform ——
 *     这既是 Android 用户预期的反馈，也省掉每个可点元素一层变换/合成。
 */
export function Pressable({style, containerStyle, ripple, scaleTo, children, ...rest}: Props) {
  void scaleTo;
  const scale = useSharedValue(1);
  const useRipple = Platform.OS === 'android' && ripple === true;
  const animatedStyle = useAnimatedStyle(() => {
    try {
      return {transform: [{scale: scale.value}]};
    } catch {
      return {};
    }
  });

  return (
    <RNPressable
      {...rest}
      style={containerStyle}
      android_ripple={
        useRipple ? {color: colors.ripple, borderless: false, foreground: false} : undefined
      }
      onPressIn={e => {
        if (!useRipple) scale.value = motion.press.in();
        rest.onPressIn?.(e);
      }}
      onPressOut={e => {
        if (!useRipple) scale.value = motion.press.out();
        rest.onPressOut?.(e);
      }}>
      <Animated.View style={[styles.base, style, useRipple ? null : animatedStyle]}>{textChildren(children)}</Animated.View>
    </RNPressable>
  );
}

const styles = StyleSheet.create({
  base: {alignSelf: 'stretch'},
});

Pressable.displayName = 'AppPressable';
