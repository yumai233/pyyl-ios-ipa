import React from 'react';
import {StyleSheet, type ViewStyle} from 'react-native';
import {colors, radius} from '../design/tokens';
import {Icon, type IconName} from './Icon';
import {Pressable} from './Pressable';

type Props = {
  name: IconName;
  onPress: () => void;
  label: string;
  size?: number;
  iconSize?: number;
  color?: 'text' | 'accent' | 'onAccent' | 'muted';
  /** surface = 有底有描边（顶栏动作）；plain = 透明（编辑器工具条）。 */
  variant?: 'surface' | 'plain';
  style?: ViewStyle;
  disabled?: boolean;
  filled?: boolean;
};

/**
 * 全站唯一的图标按钮（视觉 36，触控靠 hitSlop 补到 44–48）。
 * 与 Button 同一套按压反馈；形状固定正圆，页面里不许再各写一份 headerBtn / circle。
 */
export function IconButton({
  name,
  onPress,
  label,
  size = 36,
  iconSize = 18,
  color = 'text',
  variant = 'surface',
  style,
  disabled,
  filled,
}: Props) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{disabled: Boolean(disabled)}}
      hitSlop={8}
      scaleTo={0.94}
      style={[
        styles.base,
        {width: size, height: size, borderRadius: radius.pill},
        variant === 'surface' ? styles.surface : null,
        disabled ? styles.disabled : null,
        style,
      ]}>
      <Icon name={name} size={iconSize} color={color} filled={filled} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {alignItems: 'center', justifyContent: 'center'},
  surface: {
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  disabled: {opacity: 0.45},
});

IconButton.displayName = 'AppIconButton';
