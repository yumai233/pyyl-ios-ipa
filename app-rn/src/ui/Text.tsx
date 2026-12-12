import React from 'react';
import {StyleSheet, Text as RNText, type TextProps, type TextStyle} from 'react-native';
import {colors, type ColorName} from '../design/tokens';
import {type as typeScale, type TypeName} from '../design/typography';

export type AppTextProps = TextProps & {
  variant?: TypeName;
  color?: ColorName;
  weight?: TextStyle['fontWeight'];
  align?: TextStyle['textAlign'];
  /** 字距只允许 0（契约禁止大写拉开字距）。 */
};

/** 全站唯一文字组件：只能从 6 档 token 取字号。 */
export function Text({
  variant = 'body',
  color = 'text',
  weight,
  align,
  style,
  ...rest
}: AppTextProps) {
  return (
    <RNText
      {...rest}
      style={[
        typeScale[variant],
        {color: colors[color], fontVariant: ['tabular-nums']},
        weight ? {fontWeight: weight} : null,
        align ? {textAlign: align} : null,
        style,
      ]}
    />
  );
}

export const textStyles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center'},
});

/**
 * FX-2189：把字符串/数字子节点包进 `<Text>`。
 *
 * RN 的硬约束：非文本宿主（View / Modal 内容 / Pressable…）里出现字符串子节点会
 * 直接抛「Text strings must be rendered within a <Text> component」，整页崩掉。
 * 我们的共享壳层（Card / FieldRow / Sheet / Motion / Pressable）都代管 children，
 * 统一在这里过一遍 —— 误传一个字面量不会再炸整页。
 */
export function textChildren(children: React.ReactNode): React.ReactNode {
  if (children == null || typeof children === 'boolean') return children;
  return React.Children.map(children, child =>
    typeof child === 'string' || typeof child === 'number' ? <Text>{child}</Text> : child,
  );
}

Text.displayName = 'AppText';
