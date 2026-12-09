/**
 * HeroTransitionHost.tsx —— 全局「一镜到底」封面层（只画一张图）
 *
 * 共享元素 = **封面**：
 *   卡片封面（起点） → 详情页封面（终点），返回反向。
 * 导航发生在封面已经盖住目标位置的那一帧，页面本身只做背景/内容淡入，
 * 所以不会出现「整页缩放」的卡顿和闪屏。
 */
import React from 'react';
import {Image, StyleSheet, View, useWindowDimensions} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {colors} from '../design/tokens';
import {dur, easing, motionMs} from '../design/motion';
import {subscribeHero, subscribeHeroTarget, runHeroFinish, finishHero, getHeroTarget, type HeroState, type HeroFrame} from './hero';

export function HeroTransitionHost() {
  const {width, height} = useWindowDimensions();
  const [state, setState] = React.useState<HeroState>({phase: 'idle', frame: null});
  const [target, setTarget] = React.useState<HeroFrame | null>(null);
  const progress = useSharedValue(0);
  const started = React.useRef(false);
  const hideTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => subscribeHero(next => setState(next)), []);
  React.useEffect(() => subscribeHeroTarget(next => setTarget(next)), []);

  /* 展开：等详情页把封面矩形报上来，再从卡片矩形补到它。 */
  React.useEffect(() => {
    if (state.phase !== 'opening') return;
    if (!target || started.current) return;
    started.current = true;
    progress.value = 0;
    progress.value = withTiming(1, {duration: motionMs(dur.transition), easing: easing.decel}, () => {
      runHeroFinish();
      /* 留两帧等详情页内容淡入，再把封面收掉（此时下面就是同一个封面圆）。 */
      hideTimer.current = setTimeout(finishHero, 32);
    });
  }, [state.phase, target, progress]);

  /* 收回：先把封面放到详情封面位置，再把 goBack 和缩回一起执行。 */
  React.useEffect(() => {
    if (state.phase !== 'closing') return;
    started.current = false;
    const end = target ?? getHeroTarget() ?? state.frame;
    if (!end) {
      runHeroFinish();
      finishHero();
      return;
    }
    progress.value = 1;
    requestAnimationFrame(() => {
      runHeroFinish();
      progress.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel}, () => finishHero());
    });
  }, [state.phase, target, state.frame, progress]);

  /* 没有 target 时的兜底：详情加载慢/失败时，别让卡片封面一直盖着屏幕。 */
  React.useEffect(() => {
    if (state.phase !== 'opening' || target) return;
    const timer = setTimeout(() => {
      if (!getHeroTarget()) finishHero();
    }, 800);
    return () => clearTimeout(timer);
  }, [state.phase, target]);

  React.useEffect(() => {
    if (state.phase === 'idle') started.current = false;
  }, [state.phase]);

  const style = useAnimatedStyle(() => {
    const from = state.frame;
    const to = target ?? from;
    if (!from || !to) return {opacity: 0};
    const p = progress.value;
    const w = from.w + (to.w - from.w) * p;
    const h = from.h + (to.h - from.h) * p;
    const cx = from.x + from.w / 2 + (to.x + to.w / 2 - (from.x + from.w / 2)) * p;
    const cy = from.y + from.h / 2 + (to.y + to.h / 2 - (from.y + from.h / 2)) * p;
    return {
      opacity: 1,
      borderRadius: width / 2,
      transform: [
        {translateX: cx - width / 2},
        {translateY: cy - height / 2},
        {scaleX: w / width},
        {scaleY: h / height},
      ],
    };
  }, [state.frame, target, width, height]);

  if (!state.frame) return null;

  const source = state.phase === 'closing' ? (target ?? state.frame) : state.frame;
  const cover = source.coverUrl ?? state.frame.coverUrl;

  return (
    <Animated.View
      pointerEvents="none"
      renderToHardwareTextureAndroid
      shouldRasterizeIOS
      style={[styles.overlay, {width, height}, style]}>
      {cover ? (
        <Image source={{uri: cover}} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} />
      ) : (
        <View style={[StyleSheet.absoluteFill, {backgroundColor: source.palette?.[0] ?? colors.sand}]} />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 0,
    top: 0,
    zIndex: 9999,
    backgroundColor: colors.bg,
    overflow: 'hidden',
  },
});
