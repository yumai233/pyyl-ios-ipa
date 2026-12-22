/**
 * HeaderPill —— App 顶栏 / 抽屉标题右侧的统一胶囊按钮（返回 / 关闭 / 选择 / 回表盘页）。
 * 与 BackButton 同一形状：36px 高、胶囊、面板底、细描边、label 13/600。
 * 全 App 的返回 / 关闭 / 选择 / 顶栏动作只许用这一个形态，不再各写一套尺寸和字号。
 */
import React from 'react';
import {StyleSheet} from 'react-native';
import {colors, radius} from '../design/tokens';
import {Pressable} from './Pressable';
import {Text} from './Text';
import {Icon, type IconName} from './Icon';

type Props = {
  label: string;
  onPress: () => void;
  icon?: IconName;
  tone?: 'normal' | 'danger';
  onDark?: boolean;
  accessibilityLabel?: string;
  accessibilityRole?: 'button';
  disabled?: boolean;
};

export function HeaderPill({label, onPress, icon, tone = 'normal', onDark = false, accessibilityLabel, accessibilityRole = 'button', disabled}: Props) {
  const textColor = onDark ? 'onAccent' : tone === 'danger' ? 'err' : 'text';
  const iconColor = onDark ? 'onAccent' : tone === 'danger' ? 'err' : 'text';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      scaleTo={0.94}
      style={[styles.btn, onDark && styles.btnOnDark, disabled && styles.disabled]}>
      {icon ? <Icon name={icon} size={15} color={iconColor} /> : null}
      <Text variant="label" weight="600" color={textColor} style={icon ? styles.text : undefined}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  btnOnDark: {
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderColor: 'rgba(255,255,255,0.28)',
  },
  text: {lineHeight: 16},
  disabled: {opacity: 0.45},
});

HeaderPill.displayName = 'AppHeaderPill';