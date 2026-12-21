/**
 * RollingDigits.tsx — 数字滚轮（详情页安装/点赞数、安装屏进度共用）
 *
 * 2026-12-21 站长：「数字不要纯的跳，希望能上下滚动，然后带渐进式模糊。」
 *   · 每个数字位是一列 0–9 的滚轮，数值变化时用 withTiming 上下滑动（不是瞬间换字）；
 *   · 上下边缘用分段渐隐 + iOS 轻透 BlurView 做「渐进式模糊」；
 *     Android 不用 BlurView（FX-2191 实测会花屏），用分段透明带做柔化；
 *   · 非数字字符（% / , / 空格）原样静态显示。
 */
import React, {useEffect} from 'react';
import {StyleSheet, Text, View, type TextStyle, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {BlurView} from '@react-native-community/blur';
import {isIOS} from '../design/platform';
import {dur, easing} from '../design/motion';

type Props = {
  value: number | string;
  /** 数字字号；行高 = fontSize * 1.16（滚轮一格高度）。 */
  fontSize?: number;
  color?: string;
  weight?: TextStyle['fontWeight'];
  style?: StyleProp<TextStyle>;
  /** 容器对齐方式（默认居中）。 */
  containerStyle?: StyleProp<ViewStyle>;
  /** 渐隐/模糊边缘的底色；详情页用页面底色，安装屏可传深色。传 null 只用 iOS 模糊。 */
  edgeColor?: string | null;
  /** 边缘渐隐最大不透明度（默认 0.92；叠在封面图上时可降到 0.55 与遮罩同浓度）。 */
  edgeMaxAlpha?: number;
  /** 大号进度数字的柔和主色光晕（安装屏使用）。 */
  glow?: boolean;
  /** 滚动时长（ms）。 */
  duration?: number;
};

const EDGE_STRIPS = 4;

function EdgeFade({color, height, maxAlpha}: {color: string | null; height: number; maxAlpha: number}) {
  if (!color) return null;
  const stripH = Math.max(3, height * 0.22);
  const layers = Array.from({length: EDGE_STRIPS}, (_, index) => {
    const u = index / EDGE_STRIPS;
    const alpha = maxAlpha * (1 - u) * (1 - u);
    return {alpha, offset: index * (stripH / EDGE_STRIPS)};
  });
  const hexToRgba = (hex: string, alpha: number) => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return `rgba(255,248,239,${alpha})`;
    const v = parseInt(m[1], 16);
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
  };
  return (
    <>
      {layers.map(layer => (
        <View
          key={`t${layer.offset}`}
          pointerEvents="none"
          style={[
            styles.edgeStrip,
            {top: layer.offset, height: stripH / EDGE_STRIPS + 0.5, backgroundColor: hexToRgba(color, layer.alpha)},
          ]}
        />
      ))}
      {layers.map(layer => (
        <View
          key={`b${layer.offset}`}
          pointerEvents="none"
          style={[
            styles.edgeStrip,
            {bottom: layer.offset, height: stripH / EDGE_STRIPS + 0.5, backgroundColor: hexToRgba(color, layer.alpha)},
          ]}
        />
      ))}
    </>
  );
}

function DigitWheel({
  digit,
  fontSize,
  color,
  weight,
  duration,
  edgeColor,
  edgeMaxAlpha,
  glow,
}: {
  digit: string;
  fontSize: number;
  color: string;
  weight: TextStyle['fontWeight'];
  duration: number;
  edgeColor: string | null;
  edgeMaxAlpha: number;
  glow: boolean;
}) {
  const lineH = Math.max(fontSize + 2, Math.round(fontSize * 1.16));
  const width = Math.max(4, Math.round(fontSize * 0.64));
  const target = Number(digit);
  const pos = useSharedValue(target);
  useEffect(() => {
    pos.value = withTiming(target, {duration, easing: easing.decel});
  }, [target, duration, pos]);
  const wheelStyle = useAnimatedStyle(() => ({
    transform: [{translateY: -pos.value * lineH}],
  }));
  return (
    <View style={[styles.viewport, {width, height: lineH}]}>
      <Animated.View style={wheelStyle}>
        {Array.from({length: 10}, (_, n) => (
          <Text
            key={n}
            allowFontScaling={false}
            style={[
              styles.digit,
              {fontSize, lineHeight: lineH, height: lineH, color, fontWeight: weight, width},
              glow && styles.glow,
            ]}>
            {String(n)}
          </Text>
        ))}
      </Animated.View>
      {isIOS ? (
        <>
          <BlurView
            pointerEvents="none"
            style={[styles.edgeBlur, {top: 0, height: lineH * 0.3}]}
            blurType="ultraThinMaterialLight"
            blurAmount={6}
            reducedTransparencyFallbackColor="transparent"
          />
          <BlurView
            pointerEvents="none"
            style={[styles.edgeBlur, {bottom: 0, height: lineH * 0.3}]}
            blurType="ultraThinMaterialLight"
            blurAmount={6}
            reducedTransparencyFallbackColor="transparent"
          />
        </>
      ) : null}
      <EdgeFade color={edgeColor} height={lineH} maxAlpha={edgeMaxAlpha} />
    </View>
  );
}

export function RollingDigits({
  value,
  fontSize = 13,
  color = '#171311',
  weight = '700',
  style,
  containerStyle,
  edgeColor = null,
  edgeMaxAlpha = 0.92,
  glow = false,
  duration = dur.transition,
}: Props) {
  const text = String(value ?? '');
  const chars = Array.from(text);
  return (
    <View style={[styles.row, containerStyle]}>
      {chars.map((ch, index) => {
        if (!/[0-9]/.test(ch)) {
          return (
            <Text
              key={`s-${index}`}
              allowFontScaling={false}
              style={[styles.digit, {fontSize, lineHeight: Math.round(fontSize * 1.16), color, fontWeight: weight}, style]}>
              {ch}
            </Text>
          );
        }
        return (
          <DigitWheel
            key={`d-${index}`}
            digit={ch}
            fontSize={fontSize}
            color={color}
            weight={weight}
            duration={duration}
            edgeColor={edgeColor}
            edgeMaxAlpha={edgeMaxAlpha}
            glow={glow}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  viewport: {overflow: 'hidden', alignItems: 'center', justifyContent: 'flex-start'},
  digit: {textAlign: 'center', padding: 0, includeFontPadding: false, fontVariant: ['tabular-nums']},
  glow: {textShadowColor: 'rgba(255,90,31,0.32)', textShadowRadius: 14, textShadowOffset: {width: 0, height: 0}},
  edgeStrip: {position: 'absolute', left: 0, right: 0, zIndex: 3},
  edgeBlur: {position: 'absolute', left: 0, right: 0, zIndex: 2},
});

RollingDigits.displayName = 'RollingDigits';