import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors} from '../design/tokens';

/**
 * Tab 场景壳（2026-12-16 · FX-2329，对齐 C-LINK iOS 原生 TabView）。
 *
 * 原生 `UITabBarController` / SwiftUI `TabView` 切页是即时换页，不给整屏再做
 * opacity 动画。以前这里每次 focus 都把整屏从 0.94 淡到 1（120ms）——大列表上
 * 这会重新合成整屏图层，体感就是「点一下先卡一下才过去」。
 * 现在保持同名壳（调用点不变），只提供不透明实底，切页完全即时。
 */
export function TabFade({children}: {children: React.ReactNode}) {
  return <View style={styles.root}>{children}</View>;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
});
