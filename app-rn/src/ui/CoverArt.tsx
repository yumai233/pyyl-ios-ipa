import React, {useMemo} from 'react';
import {StyleSheet, View, type StyleProp, type ViewStyle} from 'react-native';
import Svg, {Circle, Defs, G, LinearGradient, Line, Path, RadialGradient, Stop} from 'react-native-svg';
import {colors} from '../design/tokens';

type Props = {
  /** 两款颜色：背景渐变。缺省用 token 兜底，不出现一次性色值。 */
  palette?: [string, string];
  /** 同一个 designId 每次画出同一张图。 */
  seed?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
  /** 详情头图用更细的刻度。 */
  detail?: boolean;
  /** 画布缩略：只画用户 design 的图层（由 WatchCanvas 负责），这里画底纹。 */
  dim?: boolean;
  rounded?: boolean;
};

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 程序化表盘封面（零图片资源、断网也有图、每款都不同）。
 * 只用 SVG 渐变 + 同心圆 + 刻度 + 两根指针。
 */
export function CoverArt({palette, seed = 'pyyl', size = 160, style, detail = false, dim = false, rounded = true}: Props) {
  const [c1, c2] = palette ?? [colors.bg2, colors.heroRing];
  const gid = useMemo(() => `g${hash(seed).toString(36)}`, [seed]);
  const h = hash(seed);
  const cx = 100;
  const cy = 100;
  const r = 88;
  const minutes = h % 60;
  const hours = (h >> 6) % 12;
  const minuteAngle = (minutes / 60) * 360 - 90;
  const hourAngle = (hours / 12) * 360 - 90 + minutes * 0.5;
  const tickCount = detail ? 60 : 12;

  const ticks = Array.from({length: tickCount}, (_, i) => {
    const angle = (i / tickCount) * Math.PI * 2;
    const outer = r - 6;
    const inner = tickCount === 60 ? (i % 5 === 0 ? outer - 12 : outer - 6) : outer - 8;
    return {
      key: i,
      x1: cx + Math.cos(angle) * inner,
      y1: cy + Math.sin(angle) * inner,
      x2: cx + Math.cos(angle) * outer,
      y2: cy + Math.sin(angle) * outer,
      strong: tickCount === 60 ? i % 5 === 0 : i % 3 === 0,
    };
  });

  return (
    <View style={[styles.wrap, {width: size, height: size, borderRadius: rounded ? size / 2 : 0}, style]}>
      <Svg width={size} height={size} viewBox="0 0 200 200">
        <Defs>
          <LinearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={c1} />
            <Stop offset="1" stopColor={c2} />
          </LinearGradient>
          <RadialGradient id={`${gid}r`} cx="0.5" cy="0.42" r="0.7">
            <Stop offset="0" stopColor={c2} stopOpacity={0.55} />
            <Stop offset="1" stopColor={c1} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={cx} cy={cy} r={r} fill={`url(#${gid})`} />
        <Circle cx={cx} cy={cy} r={r} fill={`url(#${gid}r)`} />
        <Circle cx={cx} cy={cy} r={r} stroke="rgba(26,26,26,0.14)" strokeWidth={1} fill="none" />
        <Circle cx={cx} cy={cy} r={r - 14} stroke="rgba(26,26,26,0.10)" strokeWidth={0.8} fill="none" />
        <G>
          {ticks.map(t => (
            <Line
              key={t.key}
              x1={t.x1}
              y1={t.y1}
              x2={t.x2}
              y2={t.y2}
              stroke={t.strong ? colors.text : 'rgba(26,26,26,0.35)'}
              strokeOpacity={dim ? 0.35 : t.strong ? 0.65 : 0.4}
              strokeWidth={t.strong ? 2 : 1}
              strokeLinecap="round"
            />
          ))}
        </G>
        <G opacity={dim ? 0.5 : 0.9}>
          <Path
            d={`M${cx} ${cy} L${cx + Math.cos((hourAngle * Math.PI) / 180) * 38} ${
              cy + Math.sin((hourAngle * Math.PI) / 180) * 38
            }`}
            stroke={colors.text}
            strokeWidth={4}
            strokeLinecap="round"
            strokeOpacity={0.72}
          />
          <Path
            d={`M${cx} ${cy} L${cx + Math.cos((minuteAngle * Math.PI) / 180) * 58} ${
              cy + Math.sin((minuteAngle * Math.PI) / 180) * 58
            }`}
            stroke={colors.text}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeOpacity={0.55}
          />
          <Circle cx={cx} cy={cy} r={3.4} fill={colors.text} fillOpacity={0.7} />
        </G>
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {overflow: 'hidden', backgroundColor: colors.panel2},
});
