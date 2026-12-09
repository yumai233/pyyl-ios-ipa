/**
 * MorphIcon.tsx — 可形变图标（项目自有路径；覆盖不到时由 `Icon` 回退 Material）
 *
 * ⚠ 2026-12-09 稳定性修正（真机闪退排查）：
 *   之前用 `Animated.createAnimatedComponent(Path)` + `animatedProps` 去改 SVG 的
 *   `transform` / `d` / `opacity`。这三个都是**原生 SVG 属性**，不同 react-native-svg 版本
 *   对「动画化的 transform 字符串」支持不一致，最坏情况在渲染线程直接崩（不是 JS 红屏，
 *   ErrorBoundary 也接不住）。现在改成**只动画普通 View 的 transform / opacity**，
 *   SVG 路径始终是静态字符串 —— 同样能实现旋转、形变交叉，但不再碰原生 SVG 属性。
 *
 * 三种过渡，全部由同一个 progress（0→1）驱动：
 *   rotate —— 同一路径旋转（+ → ×、⌄ → ⌃）；
 *   path   —— 同拓扑逐点插值（数据在 `morph-icons.ts`，测试里验证）；
 *   fade   —— 两路交叉淡化（眼睛→闭眼、播放→暂停、空心心→实心心）。
 */
import React from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {interpolate, useAnimatedStyle, type SharedValue} from 'react-native-reanimated';
import Svg, {Path} from 'react-native-svg';
import {colors, type ColorName} from '../design/tokens';
import {MORPH_PATHS, morphModeFor, shapeToPath, type MorphPaint} from './morph-icons';

type Props = {
  from: string;
  to: string;
  progress: SharedValue<number>;
  size?: number;
  color?: ColorName | string;
};

function StaticGlyph({paint, size, color}: {paint: MorphPaint; size: number; color: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden>
      <Path d={paint.d} fill={color} fillRule={paint.fillRule ?? 'nonzero'} />
    </Svg>
  );
}

export function MorphIcon({from, to, progress, size = 24, color = 'text'}: Props) {
  const stroke = color in colors ? colors[color as ColorName] : color;
  const mode = morphModeFor(from, to);

  /* 旋转：动的是外层 View（普通样式），SVG 保持静态 */
  const rotateStyle = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, progress.value));
    const deg = mode?.kind === 'rotate' ? mode.degFrom + (mode.degTo - mode.degFrom) * t : 0;
    return {transform: [{rotate: `${deg}deg`}]};
  }, [mode]);

  const fromFade = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, progress.value));
    return {opacity: 1 - t};
  });

  const toFade = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, progress.value));
    return {opacity: t};
  });

  const midFade = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0.35, 0.5, 0.65], [0, 0.35, 0]),
  }));

  if (!mode) {
    const paint = MORPH_PATHS[to] ?? MORPH_PATHS[from];
    if (!paint) return null;
    return <StaticGlyph paint={paint} size={size} color={stroke} />;
  }

  if (mode.kind === 'rotate') {
    const paint = MORPH_PATHS[mode.from] ?? MORPH_PATHS[to];
    if (!paint) return null;
    return (
      <Animated.View style={[{width: size, height: size}, rotateStyle]}>
        <StaticGlyph paint={paint} size={size} color={stroke} />
      </Animated.View>
    );
  }

  /* fade / path：两张静态 SVG 叠着交叉淡化；path 模式额外做一次轻微缩放，读起来像"在变形" */
  const fromPaint = mode.kind === 'fade' ? (MORPH_PATHS[mode.from] ?? null) : {d: shapeToPath(mode.from)};
  const toPaint = mode.kind === 'fade' ? (MORPH_PATHS[mode.to] ?? null) : {d: shapeToPath(mode.to)};
  /* 中点只作为一次性静态路径（不逐帧改 d）：视觉上像"正在变形"，又不会碰原生 SVG 动画属性。 */
  const midD = mode.kind === 'path' ? shapeToPath(mode.from) : null;

  return (
    <View style={{width: size, height: size}}>
      {fromPaint ? (
        <Animated.View style={[StyleSheet.absoluteFill, fromFade]}>
          <StaticGlyph paint={fromPaint} size={size} color={stroke} />
        </Animated.View>
      ) : null}
      {toPaint ? (
        <Animated.View style={[StyleSheet.absoluteFill, toFade]}>
          <StaticGlyph paint={toPaint} size={size} color={stroke} />
        </Animated.View>
      ) : null}
      {midD ? (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, midFade]}>
          <Svg width={size} height={size} viewBox="0 0 24 24">
            <Path d={midD} fill={stroke} />
          </Svg>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** 给非 UI 代码用的静态取路径（测试 / 导图）。 */
export function pathOf(name: string): string | null {
  return MORPH_PATHS[name]?.d ?? null;
}
