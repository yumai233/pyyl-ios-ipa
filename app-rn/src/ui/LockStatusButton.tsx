import React from 'react';
import {StyleSheet, type ViewStyle} from 'react-native';
import {colors, radius} from '../design/tokens';
import {Icon} from './Icon';
import {Pressable} from './Pressable';
import {Text} from './Text';

type Props = {
  locked: boolean;
  onPress: () => void;
  /** 列表行 / 顶部导轨里的紧凑尺寸；文案与状态保持一致。 */
  compact?: boolean;
  style?: ViewStyle;
};

/**
 * 元素锁定状态按钮（唯一形态）：
 * 选中元素后直接显示「未上锁 / 已上锁」，点一下切换解锁 / 上锁。
 * 用于：完整编辑器属性面板抬头、顶部当前对象导轨、已添加元素列表。
 */
export function LockStatusButton({locked, onPress, compact = false, style}: Props) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={locked ? '已上锁，点击解锁' : '未上锁，点击上锁'}
      accessibilityState={{selected: locked}}
      onPress={onPress}
      hitSlop={6}
      style={[styles.base, compact && styles.compact, locked ? styles.locked : styles.unlocked, style]}>
      <Icon name="lock" size={compact ? 12 : 14} color={locked ? 'accent' : 'muted2'} />
      <Text variant="label" weight="700" color={locked ? 'accent' : 'muted2'}>
        {locked ? '已上锁' : '未上锁'}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 9,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  compact: {minHeight: 26, paddingHorizontal: 7, gap: 3},
  unlocked: {borderColor: colors.line},
  locked: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
});
