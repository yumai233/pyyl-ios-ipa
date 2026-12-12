import React from 'react';
import {StyleSheet, type ViewStyle} from 'react-native';
import Animated from 'react-native-reanimated';
import {colors, radius, space} from '../design/tokens';
import {chipPop} from '../design/motion';
import {usePopOnChange} from './Motion';
import {Pressable} from './Pressable';
import {Text} from './Text';

type Props = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  style?: ViewStyle;
  tone?: 'default' | 'quiet';
  icon?: React.ReactNode;
};

/** 唯一 Chip：选中 accent 底 + onAccent 字。 */
export function Chip({label, selected = false, onPress, style, tone = 'default', icon}: Props) {
  const popStyle = usePopOnChange(selected, chipPop);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{selected}}
      onPress={onPress}
      scaleTo={0.96}
      style={[
        styles.chip,
        tone === 'quiet' && styles.quiet,
        selected && styles.selected,
        style,
      ]}>
      <Animated.View style={[styles.content, popStyle]}>
        {icon}
        <Text
          variant="caption"
          weight="600"
          color={selected ? 'onAccent' : tone === 'quiet' ? 'muted' : 'text'}
          style={icon ? styles.labelWithIcon : undefined}>
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 32,
    paddingHorizontal: space.m,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quiet: {backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.line2},
  selected: {backgroundColor: colors.accent, borderColor: colors.accent},
  content: {flexDirection: 'row', alignItems: 'center'},
  labelWithIcon: {marginLeft: space.xs},
});

Chip.displayName = 'AppChip';
