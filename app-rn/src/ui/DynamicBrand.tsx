import React, {useEffect, useMemo, useState} from 'react';
import {Image, StyleSheet, View, type ImageStyle, type StyleProp, type ViewStyle} from 'react-native';
import {useIsFocused} from '@react-navigation/native';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import type {BrandConfig} from '../app/providers/SiteConfigProvider';
import {colors, radius} from '../design/tokens';
import {easing, motionEnabled, motionMs} from '../design/motion';
import {Text} from './Text';
import contract from '../shared/ui-contract';

type Props = {
  brand: BrandConfig | null;
  /** 顶栏可用高度；网页默认 brand.dynamic.height（24–120） */
  height?: number;
  align?: 'left' | 'center' | 'right';
  style?: StyleProp<ViewStyle>;
};

const FALLBACK_RATIO = 1659 / 395;

/** 上传图是白字 + alpha（与网页 mask 同一张），底色与扫光都靠 tintColor 上色。 */
const FLOW_COLORS: readonly string[] = contract.BRAND_FLOW_COLORS;

/**
 * 网页的流光是一条连续渐变（`linear-gradient`）；RN 没有渐变，只能把渐变**采样**成一排细片。
 * 之前直接用 8 个色标切片 ⇒ 相邻色块硬切，看起来就是「断层」（站长 2026-12-09）。
 * 这里按 20 片在色标之间做线性插值，接缝小到看不见，看上去就是一条连续流光。
 */
const SLICES = 20;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function sampleFlow(t: number): string {
  const stops = FLOW_COLORS;
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = hexToRgb(stops[i]);
  const b = hexToRgb(stops[i + 1]);
  const mix = a.map((v, k) => Math.round(v + (b[k] - v) * f));
  return `rgb(${mix[0]},${mix[1]},${mix[2]})`;
}

const FLOW_SLICES = Array.from({length: SLICES}, (_, i) => sampleFlow(i / (SLICES - 1)));

/**
 * 动态 Logo —— 与网页 `dynamic-logo.js` / `brand-loader.js` 同一形态：
 *   · 字形完全不动（上传图只当遮罩用，一个字都不挪）；
 *   · 底层是品牌色（流光）或灰色（扫光）；
 *   · 一条亮带从左扫到右，裁在字形内部 —— 扫到哪里，哪里才亮起来。
 *
 * RN 没有 CSS mask，这里用「裁窗 + 反向位移」实现同一效果：
 *   外层 View 只开一个窗口（overflow hidden），里面放整张 tinted 图；
 *   窗口向右走，里面那张图反向走同样距离 ⇒ 窗口里永远是logo的同一段像素。
 *   窗口彼此叠起来 = 一条扫光带，字形本身静止。
 *
 * 红线：图片加载失败 / 动效关闭 / reduced-motion ⇒ 退回静态图或文字，绝不白屏。
 */
export function DynamicBrand({brand, height, align = 'left', style}: Props) {
  const dynamic = brand?.dynamic;
  const enabled = dynamic?.enabled === true && !!dynamic.image;
  const effect = enabled ? String(dynamic?.effect || 'flow') : 'static';
  const duration = Math.min(6000, Math.max(1200, Number(dynamic?.duration) || 3500));
  const intensity = dynamic?.intensity === 'soft' ? 'soft' : 'strong';
  const image = enabled ? String(dynamic?.image || '') : '';
  const h = Math.max(20, Math.min(120, Number(height) || Number(dynamic?.height) || 44));

  const [ratio, setRatio] = useState(FALLBACK_RATIO);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setFailed(false);
    setReady(false);
    if (!image) return;
    let alive = true;
    Image.getSize(
      image,
      (w, ih) => {
        if (!alive) return;
        if (w > 0 && ih > 0) setRatio(w / ih);
        setReady(true);
      },
      () => {
        if (!alive) return;
        /* 探测失败不代表图一定挂（data URI 在部分 Android 上受限）；
           先按默认比例显示，真正渲染失败再由 <Image onError> 退回文字。 */
        setReady(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [image]);

  const t = useSharedValue(0);
  /* FX-2172：tab 页常驻内存，DynamicBrand 的 20 层扫光原本在**所有** tab 上永久跑。
     只在当前页可见时才动，切走就停 —— 否则每个 tab 都在后台耗 CPU/GPU。 */
  const focused = useIsFocused();
  const animate = enabled && focused && !failed && motionEnabled() && effect !== 'static';
  const sweeps = effect === 'flow' || effect === 'sweep';

  useEffect(() => {
    if (!animate) {
      t.value = 0;
      return;
    }
    t.value = 0;
    /* 首尾都在字形之外 ⇒ 无缝循环，不会看到「跳回左边」 */
    t.value = withRepeat(withTiming(1, {duration: motionMs(duration), easing: easing.linear}), -1, false);
  }, [animate, duration, effect, t]);

  const amp = intensity === 'soft' ? 0.05 : 0.13;

  const bodyStyle = useAnimatedStyle(() => {
    if (effect === 'breathe') {
      return {
        opacity: interpolate(t.value, [0, 1], [1, 1 - amp]),
        transform: [{scale: interpolate(t.value, [0, 1], [1, 1 - amp])}],
      };
    }
    if (effect === 'pulse') {
      return {transform: [{scale: interpolate(t.value, [0, 1], [1, 1 + amp])}]};
    }
    if (effect === 'fade') {
      return {opacity: interpolate(t.value, [0, 1], [1, 1 - amp * 2])};
    }
    return {};
  });

  const width = Math.round(h * (ratio > 0 ? ratio : FALLBACK_RATIO));

  const fallbackText = useMemo(
    () => (
      <Text variant="headline" weight="700" color={brand?.title ? 'text' : 'accent'} numberOfLines={1}>
        {brand?.title || '引力表盘'}
      </Text>
    ),
    [brand?.title],
  );

  if (!enabled || failed) {
    if (brand?.logoImage && !failed) {
      return <Image source={{uri: brand.logoImage}} style={{width, height: h} as ImageStyle} resizeMode="contain" />;
    }
    return <View style={style}>{fallbackText}</View>;
  }

  return (
    <View
      style={[
        styles.wrap,
        {width, height: h, justifyContent: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center'},
        style,
      ]}
      accessibilityRole="image"
      accessibilityLabel={brand?.title || '引力表盘'}>
      <Animated.View style={[{width, height: h, opacity: ready ? 1 : 0}, bodyStyle]}>
        {sweeps ? (
          <>
            {/* 底：流光用品牌渐变（分段 tint 拼出来，不依赖第三方渐变库）；
                扫光用灰色，扫到哪里才恢复品牌色。
                2026-12-16（FX-2329）：底图是静态的，拆成 React.memo 的 FlowBase——
                切 Tab 时 useIsFocused 变化只重启扫光，不再把 20 层 tint Image 重新协调一遍。 */}
            <FlowBase effect={effect} image={image} width={width} height={h} />

            {/* 扫光：宽的一层做柔边，窄的一层做核心亮带；两层同一个相位。 */}
            <SweepSlice
              progress={t}
              width={width}
              height={h}
              image={image}
              bandWidth={Math.max(28, width * 0.34)}
              offset={0}
              color={effect === 'sweep' ? colors.accent : '#ffd9a8'}
              opacity={effect === 'sweep' ? 0.85 : 0.16}
            />
            <SweepSlice
              progress={t}
              width={width}
              height={h}
              image={image}
              bandWidth={Math.max(14, width * 0.14)}
              offset={(Math.max(28, width * 0.34) - Math.max(14, width * 0.14)) / 2}
              color={effect === 'sweep' ? colors.brandGold : '#ffffff'}
              opacity={effect === 'sweep' ? 0.95 : 0.55}
            />
          </>
        ) : (
          <Image
            source={{uri: image}}
            tintColor={colors.accent}
            style={styles.image}
            resizeMode="contain"
            onError={() => setFailed(true)}
          />
        )}
        {/* 加载失败探测：sweeps 分支里任意一张失败都退回静态。 */}
        {sweeps ? (
          <Image
            source={{uri: image}}
            style={styles.probe}
            resizeMode="contain"
            onError={() => setFailed(true)}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}

/** 静态品牌底图（不随 focus / 扫光进度重渲）。 */
const FlowBase = React.memo(function FlowBase({
  effect,
  image,
  width,
  height,
}: {
  effect: string;
  image: string;
  width: number;
  height: number;
}) {
  if (effect === 'sweep') {
    return (
      <Image
        source={{uri: image}}
        tintColor="#d7d5d0"
        style={[styles.image, styles.fill]}
        resizeMode="contain"
      />
    );
  }
  const sliceWidth = width / FLOW_SLICES.length;
  return (
    <>
      {FLOW_SLICES.map((color, i) => (
        <View
          key={`${color}-${i}`}
          style={[styles.slice, {left: i * sliceWidth, width: sliceWidth + 0.6, height}]}>
          <Image
            source={{uri: image}}
            tintColor={color}
            style={[styles.image, {position: 'absolute', left: -i * sliceWidth, top: 0, width, height}]}
            resizeMode="contain"
          />
        </View>
      ))}
    </>
  );
});

/** 一条裁在字形内部的扫光带：窗口向右走，图反向走，字形不动。 */
function SweepSlice({
  progress,
  width,
  height,
  image,
  bandWidth,
  offset,
  color,
  opacity,
}: {
  progress: SharedValue<number>;
  width: number;
  height: number;
  image: string;
  bandWidth: number;
  offset: number;
  color: string;
  opacity: number;
}) {
  const travel = width + bandWidth * 2;
  const outer = useAnimatedStyle(() => ({
    transform: [{translateX: -bandWidth + interpolate(progress.value, [0, 1], [0, travel]) + offset}],
  }));
  const inner = useAnimatedStyle(() => ({
    transform: [{translateX: bandWidth - interpolate(progress.value, [0, 1], [0, travel]) - offset}],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.slice, {width: bandWidth, height, opacity}, outer]}>
      <Animated.Image
        source={{uri: image}}
        tintColor={color}
        style={[styles.image, {position: 'absolute', left: 0, top: 0, width, height}, inner]}
        resizeMode="contain"
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {flexDirection: 'row', alignItems: 'center', overflow: 'hidden', borderRadius: radius.sm},
  image: {width: '100%', height: '100%'},
  fill: {position: 'absolute', left: 0, top: 0},
  slice: {position: 'absolute', top: 0, left: 0, overflow: 'hidden'},
  probe: {position: 'absolute', left: 0, top: 0, width: 1, height: 1, opacity: 0},
});
