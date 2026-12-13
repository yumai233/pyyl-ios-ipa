/**
 * BackButton —— 全站唯一的「返回上一层」按钮（FX-2237bs）
 *
 * 站长 2026-12-13：「参照网页端的设计，左上角还是放一个返回的按钮合理一些」。
 * 网页端（`src/web/styles/ui-buttons.css` 的 `.ui-back`）就是一个 36px 高的小胶囊：
 * 箭头 + 「返回」。App 以前每个页面各画一个圆钮 —— 这里统一成同一个形态，
 * 以后新页面**只许用这一个**，不要再自己画第二个「返回」。
 */
import React from 'react';
import {StyleSheet} from 'react-native';
import {colors, radius} from '../design/tokens';
import {Pressable} from './Pressable';
import {Text} from './Text';
import {Icon} from './Icon';

export function BackButton({onPress, label = '返回', onDark = false}: {onPress: () => void; label?: string; onDark?: boolean}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      scaleTo={0.94}
      style={[styles.btn, onDark && styles.btnOnDark]}>
      <Icon name="back" size={16} color={onDark ? 'onAccent' : 'text'} />
      <Text variant="label" weight="600" color={onDark ? 'onAccent' : 'text'}>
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
});
