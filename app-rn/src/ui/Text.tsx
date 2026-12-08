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
