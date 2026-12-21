/**
 * RollingDigits.tsx — 渐进式模糊数字滚动（Progressive Blur Number Rolling Animation）
 *
 * FX-2689（站长：旧版上下有一圈阴影叠层，很糟；换成 Apple 式极简数字滚动）：
 *   · 每一位数字独立成一列；只有数值变化的那一位参与滚动，没变的位保持静止清晰；
 *   · 旧数字向上滚出：逐步模糊（锐利层 → 高斯模糊层交叉过渡）+ 不透明度降低；
 *   · 新数字从下方滚入：逐步清晰（模糊 → 锐利）+ 不透明度提高；
 *   · 模糊强度与数字离行中心的距离动态关联：越靠近中心越清晰，越靠上下边缘越模糊；
 *   · 整列再罩一层纵向渐变遮罩（顶部/底部透明、中心实心），边缘自然消隐；
 *   · 百分号 / 逗号等非数字字符由调用方静态渲染，这里只动画数字本身；
 *   · 不画进度条 / 圆环 / 发光 / 阴影叠层；数字列固定等宽，避免跳动。
 */
import React, {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View, type TextStyle, type StyleProp, type ViewStyle} from 'react-native';
import Animated, {
  useAnimatedProps,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, {
  Defs,
  FeGaussianBlur,
  Filter,
  G,
  LinearGradient,
  Mask,
  Rect,
  Stop,
  Text as SvgText,
} from 'react-native-svg';
import {dur, easing} from '../design/motion';

type Props = {
  value: number | string;
  /** 数字字号；行高 = fontSize * 1.16。 */
  fontSize?: number;
  color?: string;
  weight?: TextStyle['fontWeight'];
  style?: StyleProp<TextStyle>;
  /** 容器对齐方式（默认居中）。 */
  containerStyle?: StyleProp<ViewStyle>;
  /** 滚动时长（ms）。 */
  duration?: number;
  /**
   * 固定保留的数字位数（例如安装百分比用 3 位：000%）。
   * 百分号在组件外保持静止，位数不足时由空位占宽，避免 9% → 10% 时百分号左右跳动。
   */
  reserveDigits?: number;
  /** @deprecated FX-2689：不再叠底色边缘条；保留字段兼容旧调用但不产生任何阴影层。 */
  edgeColor?: string | null;
  /** @deprecated 同上。 */
  edgeMaxAlpha?: number;
  /** @deprecated FX-2689：不再加主色光晕/阴影。 */
  glow?: boolean;
  /** FX-2697：可选数字阴影（安装百分比等深色底上需要）。 */
  shadowColor?: string;
  shadowOpacity?: number;
  shadowOffsetY?: number;
  shadowBlur?: number;
};

const AnimatedSvgText = Animated.createAnimatedComponent(SvgText);
let rollingIdSeq = 0;

type Cell = {
  key: string;
  char: string;
  kind: 'digit' | 'static';
};

function buildCells(text: string, reserveDigits?: number): Cell[] {
  const chars = Array.from(text);
  const cells: Cell[] = [];
  let place = 0;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i];
    if (/[0-9]/.test(ch)) {
      cells.unshift({key: `d-${place}`, char: ch, kind: 'digit'});
      place += 1;
    } else {
      cells.unshift({key: `s-${i}-${ch}`, char: ch, kind: 'static'});
    }
  }
  const minDigits = Math.max(0, Number(reserveDigits) || 0);
  while (place < minDigits) {
    cells.unshift({key: `d-${place}`, char: '', kind: 'digit'});
    place += 1;
  }
  return cells;
}

export function RollingDigits({
  value,
  fontSize = 13,
  color = '#171311',
  weight = '700',
  style,
  containerStyle,
  duration = dur.transition,
  reserveDigits,
  shadowColor,
  shadowOpacity = 0,
  shadowOffsetY = 0,
  shadowBlur = 0,
}: Props) {
  const text = String(value ?? '');
  const cells = buildCells(text, reserveDigits);
  const lineH = Math.max(fontSize + 2, Math.round(fontSize * 1.16));
  return (
    <View
      style={[styles.row, containerStyle]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={text}>
      {cells.map(cell => {
        if (cell.kind === 'static') {
          return (
            <Text
              key={cell.key}
              allowFontScaling={false}
              style={[
                styles.staticChar,
                {fontSize, lineHeight: lineH, color, fontWeight: weight},
                style,
              ]}>
              {cell.char}
            </Text>
          );
        }
        return (
          <RollingDigit
            key={cell.key}
            digit={cell.char}
            fontSize={fontSize}
            color={color}
            weight={weight}
            duration={duration}
            lineH={lineH}
            shadowColor={shadowColor}
            shadowOpacity={shadowOpacity}
            shadowOffsetY={shadowOffsetY}
            shadowBlur={shadowBlur}
          />
        );
      })}
    </View>
  );
}

function RollingDigit({
  digit,
  fontSize,
  color,
  weight,
  duration,
  lineH,
  shadowColor,
  shadowOpacity,
  shadowOffsetY,
  shadowBlur,
}: {
  digit: string;
  fontSize: number;
  color: string;
  weight: TextStyle['fontWeight'];
  duration: number;
  lineH: number;
  shadowColor?: string;
  shadowOpacity: number;
  shadowOffsetY: number;
  shadowBlur: number;
}) {
  const [uid] = useState(() => `rd${++rollingIdSeq}`);
  const [from, setFrom] = useState(digit);
  const [to, setTo] = useState(digit);
  const previous = useRef(digit);
  const p = useSharedValue(1);

  useEffect(() => {
    if (digit === previous.current) return;
    const old = previous.current;
    previous.current = digit;
    setFrom(old);
    setTo(digit);
    p.value = 0;
    p.value = withTiming(1, {duration: Math.max(80, duration), easing: easing.decel});
  }, [digit, duration, p]);

  const width = Math.max(4, Math.round(fontSize * 0.64));
  const lift = lineH * 0.72;
  const baseline = lineH / 2 + fontSize * 0.34;
  const blurStd = Math.max(0.5, fontSize * 0.055);
  const shadowOpacityValue = Math.max(0, Math.min(1, Number(shadowOpacity) || 0));
  const hasShadow = Boolean(shadowColor) && shadowOpacityValue > 0;
  const shadowStd = Math.max(0.5, Number(shadowBlur) || 0);
  const shadowFilter = hasShadow && shadowStd > 0 ? `url(#shadow-${uid})` : undefined;

  const oldSharpProps = useAnimatedProps(() => ({
    y: baseline - lift * p.value,
    opacity: (1 - p.value) * (1 - p.value),
  }));
  const oldBlurProps = useAnimatedProps(() => ({
    y: baseline - lift * p.value,
    opacity: p.value * (1 - p.value),
  }));
  const newSharpProps = useAnimatedProps(() => ({
    y: baseline + lift * (1 - p.value),
    opacity: p.value * p.value,
  }));
  const newBlurProps = useAnimatedProps(() => ({
    y: baseline + lift * (1 - p.value),
    opacity: p.value * (1 - p.value),
  }));
  const oldShadowProps = useAnimatedProps(() => ({
    y: baseline + shadowOffsetY - lift * p.value,
    opacity: shadowOpacityValue * (1 - p.value) * (1 - p.value),
  }));
  const newShadowProps = useAnimatedProps(() => ({
    y: baseline + shadowOffsetY + lift * (1 - p.value),
    opacity: shadowOpacityValue * p.value * p.value,
  }));

  const animating = from !== to;
  const fadeId = `fade-${uid}`;
  const maskId = `mask-${uid}`;
  const blurId = `blur-${uid}`;
  const shadowId = `shadow-${uid}`;
  const textProps = {
    x: width / 2,
    fontSize,
    fill: color,
    fontWeight: weight as string,
    textAnchor: 'middle' as const,
    allowFontScaling: false,
  };

  return (
    <View style={[styles.viewport, {width, height: lineH}]}>
      <Svg width={width} height={lineH}>
        <Defs>
          <LinearGradient
            id={fadeId}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="0"
            x2="0"
            y2={lineH}>
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0" />
            <Stop offset="0.12" stopColor="#FFFFFF" stopOpacity="1" />
            <Stop offset="0.88" stopColor="#FFFFFF" stopOpacity="1" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </LinearGradient>
          <Mask
            id={maskId}
            maskUnits="userSpaceOnUse"
            maskContentUnits="userSpaceOnUse"
            x="0"
            y="0"
            width={width}
            height={lineH}>
            <Rect x="0" y="0" width={width} height={lineH} fill={`url(#${fadeId})`} />
          </Mask>
          <Filter
            id={blurId}
            filterUnits="userSpaceOnUse"
            x={-width}
            y={-lineH}
            width={width * 3}
            height={lineH * 3}>
            <FeGaussianBlur stdDeviation={[blurStd, blurStd]} edgeMode="duplicate" />
          </Filter>
          {hasShadow ? (
            <Filter
              id={shadowId}
              filterUnits="userSpaceOnUse"
              x={-width}
              y={-lineH}
              width={width * 3}
              height={lineH * 3}>
              <FeGaussianBlur stdDeviation={[shadowStd, shadowStd]} edgeMode="duplicate" />
            </Filter>
          ) : null}
        </Defs>
        <G mask={`url(#${maskId})`}>
          {!animating ? (
            <>
              {hasShadow && to ? (
                <SvgText
                  {...textProps}
                  fill={shadowColor}
                  y={baseline + shadowOffsetY}
                  opacity={shadowOpacityValue}
                  filter={shadowFilter}>
                  {to}
                </SvgText>
              ) : null}
              {to ? <SvgText {...textProps} y={baseline}>{to}</SvgText> : null}
            </>
          ) : (
            <>
              {hasShadow ? (
                <>
                  {from ? (
                    <AnimatedSvgText
                      {...textProps}
                      fill={shadowColor}
                      animatedProps={oldShadowProps as any}
                      filter={shadowFilter}>
                      {from}
                    </AnimatedSvgText>
                  ) : null}
                  {to ? (
                    <AnimatedSvgText
                      {...textProps}
                      fill={shadowColor}
                      animatedProps={newShadowProps as any}
                      filter={shadowFilter}>
                      {to}
                    </AnimatedSvgText>
                  ) : null}
                </>
              ) : null}
              {from ? (
                <>
                  <AnimatedSvgText
                    {...textProps}
                    animatedProps={oldSharpProps as any}
                  >
                    {from}
                  </AnimatedSvgText>
                  <AnimatedSvgText
                    {...textProps}
                    animatedProps={oldBlurProps as any}
                    filter={`url(#${blurId})`}>
                    {from}
                  </AnimatedSvgText>
                </>
              ) : null}
              {to ? (
                <>
                  <AnimatedSvgText
                    {...textProps}
                    animatedProps={newSharpProps as any}
                  >
                    {to}
                  </AnimatedSvgText>
                  <AnimatedSvgText
                    {...textProps}
                    animatedProps={newBlurProps as any}
                    filter={`url(#${blurId})`}>
                    {to}
                  </AnimatedSvgText>
                </>
              ) : null}
            </>
          )}
        </G>
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  viewport: {overflow: 'hidden'},
  staticChar: {textAlign: 'center', padding: 0, includeFontPadding: false, fontVariant: ['tabular-nums']},
});

RollingDigits.displayName = 'RollingDigits';
