import React from 'react';
import {StyleSheet, View, type ViewStyle} from 'react-native';
import {colors} from '../design/tokens';

export function Divider({style, inset = 0}: {style?: ViewStyle; inset?: number}) {
  return <View style={[styles.line, {marginHorizontal: inset}, style]} />;
}

const styles = StyleSheet.create({
  line: {height: StyleSheet.hairlineWidth, backgroundColor: colors.line, alignSelf: 'stretch'},
});
