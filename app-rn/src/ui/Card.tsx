import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, shadow, space} from '../design/tokens';
import {shape} from '../design/platform';
import type {ViewStyle} from 'react-native';
import {textChildren} from './Text';

type Props = {
  children?: React.ReactNode;
  style?: ViewStyle | ViewStyle[];
  /** 一层面板，不许卡片里套卡片（契约 §3）。 */
  padded?: boolean;
  raised?: boolean;
};

/** 全站唯一面板：圆角取 shape.card，与市场卡片同一角色（两端同形）。 */
export function Card({children, style, padded = true, raised = false}: Props) {
  return (
    <View style={[styles.card, padded && styles.padded, raised && shadow.float, style]}>
      {textChildren(children)}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.panel,
    borderRadius: shape.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  padded: {padding: space.l},
});

Card.displayName = 'AppCard';
