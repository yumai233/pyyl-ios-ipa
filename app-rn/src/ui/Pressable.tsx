import React from 'react';
import {StyleSheet} from 'react-native';
import {Pressable as RNPressable, type PressableProps, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import {motion} from '../design/motion';

type Props = PressableProps & {
  style?: StyleProp<ViewStyle>;
  /**
   * @deprecated 网页只有一档按压（0.965 / 100ms 进、200ms 弹簧出）。
   * 为满足「同一功能同一形态」，这里忽略旧调用点传的值，统一用 `motion.press`。
   */
  scaleTo?: number;
  children?: React.ReactNode;
};

/**
 * 唯一「可按」容器：按压动效与网页 FlexFX 一致（0.965 / 100ms / 200ms 弹簧）。
 * 任何卡片/按钮都复用它，不许各自写一套按下效果。
 */
export function Pressable({style, scaleTo, children, ...rest}: Props) {
  void scaleTo;
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({transform: [{scale: scale.value}]}));

  return (
    <RNPressable
      {...rest}
      onPressIn={e => {
        scale.value = motion.press.in();
        rest.onPressIn?.(e);
      }}
      onPressOut={e => {
        scale.value = motion.press.out();
        rest.onPressOut?.(e);
      }}>
      <Animated.View style={[styles.base, style, animatedStyle]}>{children}</Animated.View>
    </RNPressable>
  );
}

const styles = StyleSheet.create({
  base: {alignSelf: 'stretch'},
});
