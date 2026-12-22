/**
 * DynamicBrand —— 顶栏品牌文字（2026-12-22 站长定稿）。
 *
 * 站长：「去掉动态 logo 这个机制，永远就显示引力表盘这几个字。
 *       设备页、我的页、表盘页、社区都要有，随时随地用户都能看到引力表盘这几个字。」
 *
 * 所以这里不再读站点品牌图 / 不再做流光扫光，任何页面调用都只渲染同一行静态文字。
 * 保留组件名与 `brand` / `height` 入参，避免各页面调用点大面积改名；入参不再影响显示内容。
 */
import React from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import {colors} from '../design/tokens';
import {Text} from './Text';

export const BRAND_TEXT = '引力表盘';

type Props = {
  brand?: unknown;
  /** 兼容旧调用；现在只作为顶栏占位高度，不缩放字号。 */
  height?: number;
  align?: 'left' | 'center' | 'right';
  style?: StyleProp<ViewStyle>;
};

export function DynamicBrand({height = 34, align = 'left', style}: Props) {
  return (
    <View
      style={[
        styles.wrap,
        {height: Math.max(24, Math.min(120, Number(height) || 34))},
        align === 'center' ? styles.center : align === 'right' ? styles.right : styles.left,
        style,
      ]}
      accessibilityRole="header"
      accessibilityLabel={BRAND_TEXT}>
      <Text variant="headline" weight="800" color="accent" numberOfLines={1}>
        {BRAND_TEXT}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {justifyContent: 'center'},
  left: {alignItems: 'flex-start'},
  center: {alignItems: 'center'},
  right: {alignItems: 'flex-end'},
});

/* 保留导出名给外部常量引用（如果有）；颜色仍走设计 token。 */
export const BRAND_COLOR = colors.accent;