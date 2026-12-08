/**
 * typography.ts —— 6 档字号 + 行高 + 字重。
 * 字号档位来自 APK-UI-CONTRACT §4.2：28 / 22 / 17 / 15 / 13 / 11。
 */
import {StyleSheet, type TextStyle} from 'react-native';
import {colors, fontSize} from './tokens';

export const type = {
  title: {fontSize: fontSize.title, lineHeight: 34, fontWeight: '700'},
  headline: {fontSize: fontSize.headline, lineHeight: 28, fontWeight: '700'},
  body: {fontSize: fontSize.body, lineHeight: 24, fontWeight: '400'},
  secondary: {fontSize: fontSize.secondary, lineHeight: 22, fontWeight: '400'},
  caption: {fontSize: fontSize.caption, lineHeight: 19, fontWeight: '400'},
  label: {fontSize: fontSize.label, lineHeight: 15, fontWeight: '600'},
} as const satisfies Record<string, TextStyle>;

export type TypeName = keyof typeof type;

export const textStyles = StyleSheet.create({
  title: {...type.title, color: colors.text},
  headline: {...type.headline, color: colors.text},
  body: {...type.body, color: colors.text},
  secondary: {...type.secondary, color: colors.text},
  caption: {...type.caption, color: colors.muted},
  label: {...type.label, color: colors.muted},
});
