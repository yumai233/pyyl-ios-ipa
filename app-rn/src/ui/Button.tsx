import React, {useEffect, useRef} from 'react';
import {ActivityIndicator, Animated, StyleSheet, View, type TextStyle, type ViewStyle} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {dur} from '../design/motion';
import {Pressable} from './Pressable';
import {Text} from './Text';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

type Props = {
  label: string;
  onPress?: () => void;
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  style?: ViewStyle;
  full?: boolean;
  size?: 'normal' | 'small';
  accessibilityHint?: string;
  /** FX-2237i：按钮内嵌进度（0..1）；null = 不确定态。传了它就不再弹全局浮层。 */
  progress?: number | null;
};

/** 全站唯一主按钮。主色实心只留给「一个主操作」（契约 §3）。 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  icon,
  style,
  full = false,
  size = 'normal',
  accessibilityHint,
  progress,
}: Props) {
  const isDisabled = disabled || (loading && progress === undefined);
  const palette = VARIANTS[isDisabled && variant === 'primary' ? 'disabled' : variant];
  const showProgress = progress !== undefined;
  const percent = progress == null ? null : Math.round(progress * 100);
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    if (!showProgress || progress != null) {
      pulse.setValue(0.45);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {toValue: 1, duration: dur.pulse, useNativeDriver: true}),
        Animated.timing(pulse, {toValue: 0.35, duration: dur.pulse, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [showProgress, progress, pulse]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{disabled: isDisabled, busy: loading || showProgress}}
      accessibilityHint={accessibilityHint}
      disabled={isDisabled}
      onPress={onPress}
      scaleTo={0.985}
      style={[
        styles.base,
        size === 'small' && styles.small,
        palette.container,
        full && styles.full,
        style,
      ]}>
      {showProgress ? (
        <>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.progressFill,
              {width: percent == null ? '36%' : `${Math.max(3, percent)}%`},
              percent == null && {opacity: pulse},
            ]}
          />
          <View style={styles.content}>
            <Text
              variant={size === 'small' ? 'caption' : 'secondary'}
              weight="600"
              style={[palette.text, size === 'small' && styles.smallText]}>
              {percent == null ? label : `${label} ${percent}%`}
            </Text>
          </View>
        </>
      ) : loading ? (
        <ActivityIndicator size="small" color={palette.text.color} />
      ) : (
        <View style={styles.content}>
          {icon ? <View style={styles.icon}>{icon}</View> : null}
          <Text
            variant={size === 'small' ? 'caption' : 'secondary'}
            weight="600"
            style={[palette.text, size === 'small' && styles.smallText]}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const VARIANTS = {
  primary: {
    container: {backgroundColor: colors.accent} as TextStyle,
    text: {color: colors.onAccent} as TextStyle,
  },
  secondary: {
    container: {backgroundColor: colors.panel2} as TextStyle,
    text: {color: colors.text} as TextStyle,
  },
  ghost: {
    container: {backgroundColor: 'transparent'} as TextStyle,
    text: {color: colors.accent} as TextStyle,
  },
  danger: {
    container: {backgroundColor: colors.panel2} as TextStyle,
    text: {color: colors.err} as TextStyle,
  },
  disabled: {
    container: {backgroundColor: colors.panel3} as TextStyle,
    text: {color: colors.muted2} as TextStyle,
  },
} as const satisfies Record<string, {container: ViewStyle; text: TextStyle}>;

const styles = StyleSheet.create({
  base: {
    height: 52,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
    overflow: 'hidden',
  },
  small: {height: 36, paddingHorizontal: space.l},
  smallText: {fontSize: 13},
  full: {alignSelf: 'stretch'},
  content: {flexDirection: 'row', alignItems: 'center'},
  progressFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(255,255,255,0.30)',
    borderRadius: radius.pill,
  },
  icon: {marginRight: space.s},
});

Button.displayName = 'AppButton';
