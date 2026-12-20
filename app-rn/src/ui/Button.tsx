import React, {useEffect, useRef} from 'react';
import {ActivityIndicator, StyleSheet, View, type TextStyle, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import {colors, radius, space} from '../design/tokens';
import {Pressable} from './Pressable';
import {Text} from './Text';
import {animateProgress, isProgressReset} from './progressMotion';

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
  /* FX-2318：进度条只给「真正读取/发送到」的那一段上色，没到的地方保持透明不着色；
     2026-12-18（站长）：跨度再大也要丝滑补过去 —— Reanimated 在 UI 线程按跨度补间（见 progressMotion）。 */
  const fill = useSharedValue(0);
  const fillTarget = useRef(0);
  const ratio = progress == null ? 0 : Math.max(0, Math.min(1, progress));
  useEffect(() => {
    if (!showProgress) {
      fill.value = 0;
      fillTarget.current = 0;
      return;
    }
    const from = fillTarget.current;
    fillTarget.current = ratio;
    if (isProgressReset(from, ratio)) {
      fill.value = ratio;
      return;
    }
    if (Math.abs(ratio - from) < 0.0005) return;
    animateProgress(fill, from, ratio);
  }, [showProgress, ratio, fill]);
  const fillStyle = useAnimatedStyle(() => ({width: `${Math.max(0, Math.min(1, fill.value)) * 100}%`}));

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
        showProgress ? styles.progressTrack : palette.container,
        full && styles.full,
        style,
      ]}>
      {showProgress ? (
        <>
          <Animated.View
            pointerEvents="none"
            style={[styles.progressFill, fillStyle]}
          />
          <View style={styles.content}>
            <Text
              variant={size === 'small' ? 'caption' : 'secondary'}
              weight="600"
              style={[palette.text, styles.progressText, size === 'small' && styles.smallText]}>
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
  /* 未读取区域透明（不涂色），只有填充段用主色。 */
  progressTrack: {
    backgroundColor: 'transparent',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: 'hidden',
  },
  progressFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
  },
  progressText: {color: colors.text},
  icon: {marginRight: space.s},
});

Button.displayName = 'AppButton';
