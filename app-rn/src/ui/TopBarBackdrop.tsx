/**
 * TopBarBackdrop.tsx —— 平台原生样式的顶栏底板（替代原来的「渐进式模糊」）
 *
 * 2026-12-15 站长：「渐进式模糊似乎不太适合用在安卓上面……安卓一般用哪一种顶栏，
 * 然后重新设计一下安卓这边的顶栏，iOS 这边也看一下该怎么设计。渐进式模糊不太合适。」
 *
 * 按两端系统导航栏惯例：
 *   · Android：Material 3 顶栏 = 不透明 surface 实色 + 极细底部分隔线，不做模糊/渐变
 *     （Android 上 BlurView 既不稳也耗电，原生 App 也不会在顶栏做渐隐磨砂）。
 *   · iOS：标准 UINavigationBar 的均匀材质（ultraThinMaterialLight）+ 半透明暖色承托
 *     + 系统分隔细线；是整条均匀材质，不是从顶到底的渐隐。
 * 两层都在页面根节点里、顶栏内容之下（zIndex 2），顶栏内容悬浮 zIndex 3。
 */
import React from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import {BlurView} from '@react-native-community/blur';
import {colors} from '../design/tokens';

export function TopBarBackdrop({height}: {height: number}) {
  const total = Math.max(24, Math.round(height));
  if (Platform.OS === 'ios') {
    return (
      <View pointerEvents="none" style={[styles.bar, {height: total}]}>
        <BlurView
          blurType="ultraThinMaterialLight"
          blurAmount={20}
          reducedTransparencyFallbackColor={colors.bg}
          style={StyleSheet.absoluteFillObject}
        />
        <View style={styles.iosTint} />
        <View style={styles.iosHairline} />
      </View>
    );
  }
  return <View pointerEvents="none" style={[styles.bar, styles.androidBar, {height: total}]} />;
}

const styles = StyleSheet.create({
  bar: {position: 'absolute', left: 0, right: 0, top: 0, zIndex: 2, overflow: 'hidden'},
  iosTint: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(255,248,239,0.58)'},
  iosHairline: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(23,19,17,0.14)',
  },
  androidBar: {
    backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});
