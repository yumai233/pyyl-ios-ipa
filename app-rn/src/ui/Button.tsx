import React, {useCallback, useState} from 'react';
import {ActivityIndicator, StyleSheet, View, type TextStyle, type ViewStyle} from 'react-native';
import {colors, radius, space} from '../design/tokens';
import {isAndroid} from '../design/platform';
import {useReducedMotion} from 'react-native-reanimated';
import {MaterialRipple} from './MaterialRipple';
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
}: Props) {
  const isDisabled = disabled || loading;
  const palette = VARIANTS[isDisabled && variant === 'primary' ? 'disabled' : variant];
  const reduceMotion = useReducedMotion();
  const [ripple, setRipple] = useState<{key: number; x: number; y: number} | null>(null);
  const [box, setBox] = useState({w: 0, h: 0});
  /* Material：波纹只在 Android 的实心/描边按钮上出现；ghost 不铺底色，不扩散。 */
  const rippleEnabled = isAndroid && !reduceMotion && !isDisabled && variant !== 'ghost';
  const clearRipple = useCallback(() => setRipple(null), []);
  const rippleColor = variant === 'primary' ? 'rgba(255,255,255,0.75)' : 'rgba(255,90,31,0.55)';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{disabled: isDisabled, busy: loading}}
      accessibilityHint={accessibilityHint}
      disabled={isDisabled}
      onPress={onPress}
      onLayout={e => setBox({w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height})}
      onPressIn={e => {
        if (!rippleEnabled) return;
        const {locationX, locationY} = e.nativeEvent;
        setRipple({key: Date.now(), x: locationX, y: locationY});
      }}
      scaleTo={0.985}
      style={[
        styles.base,
        size === 'small' && styles.small,
        palette.container,
        full && styles.full,
        style,
      ]}>
      {ripple && box.w > 0 ? (
        <MaterialRipple
          key={ripple.key}
          x={ripple.x}
          y={ripple.y}
          size={Math.ceil(Math.hypot(box.w, box.h))}
          color={rippleColor}
          onDone={clearRipple}
        />
      ) : null}
      {loading ? (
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
  icon: {marginRight: space.s},
});
