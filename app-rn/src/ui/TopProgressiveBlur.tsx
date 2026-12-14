/**
 * TopProgressiveBlur.tsx — 顶部「渐进式模糊」（iOS）
 *
 * 站长 2026-12-14：「整个界面的最上面，未来我希望是渐进式模糊，就像网页端那样。」
 *
 * 实现说明：
 *   · `BlurView` 只支持整块材质，没有渐变遮罩；这里用「一层系统材质模糊 + 向下淡出的白色渐变」
 *     近似网页端 `backdrop-filter` 顶栏的效果（内容滚到顶部会逐渐化开）。
 *   · **只在 iOS 渲染**：Android 保持原样（FX-2191 实测 BlurView 在安卓会白块/花屏）。
 *   · `pointerEvents="none"`：只做视觉，不吃任何触摸。
 */
import React from 'react';
import {Platform, StyleSheet, View} from 'react-native';
import {BlurView} from '@react-native-community/blur';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

/** 状态栏以下额外的模糊高度。 */
const EXTRA = 64;
const STRIPS = 12;

export function TopProgressiveBlur() {
  const insets = useSafeAreaInsets();
  if (Platform.OS !== 'ios') return null;
  const height = insets.top + EXTRA;
  const strip = height / STRIPS;
  return (
    <View pointerEvents="none" style={[styles.root, {height}]}>
      <BlurView
        style={StyleSheet.absoluteFill}
        blurType="chromeMaterialLight"
        blurAmount={16}
        reducedTransparencyFallbackColor="rgba(255,250,244,0.85)"
      />
      {Array.from({length: STRIPS}).map((_, index) => {
        const t = index / (STRIPS - 1);
        /* 顶部最实、底部完全透明 —— 视觉上就是「逐渐化开」。 */
        const alpha = 0.52 * (1 - t) * (1 - t);
        return <View key={index} style={{height: strip, backgroundColor: `rgba(255,250,244,${alpha.toFixed(3)})`}} />;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden', zIndex: 30},
});

TopProgressiveBlur.displayName = 'TopProgressiveBlur';
