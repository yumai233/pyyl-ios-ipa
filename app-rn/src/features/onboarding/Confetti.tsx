import React, {useEffect, useMemo} from 'react';
import {StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withDelay, withTiming} from 'react-native-reanimated';
import {colors} from '../../design/tokens';
import {easing, motionMs, dur} from '../../design/motion';

const PIECES = 26;

/**
 * 连接成功时的礼花：从中心炸开、旋转、落下并淡出。
 * 纯 Reanimated，不引第三方；只跑一次（组件挂载时），结束后自然消失。
 */
export function Confetti({size = 150}: {size?: number}) {
  const palette = useMemo(() => [colors.accent, colors.brandGold, colors.ok, colors.cocoa], []);
  const pieces = useMemo(
    () =>
      Array.from({length: PIECES}, (_, i) => {
        const angle = (Math.PI * 2 * i) / PIECES + (i % 3) * 0.18;
        const dist = 92 + (i % 5) * 22;
        return {
          id: i,
          dx: Math.cos(angle) * dist,
          dy: Math.sin(angle) * dist,
          color: palette[i % palette.length],
          delay: (i % 5) * 30,
          w: i % 2 ? 6 : 5,
          h: i % 3 ? 12 : 9,
        };
      }),
    [palette],
  );

  return (
    <View
      pointerEvents="none"
      style={[
        styles.stage,
        {width: size, height: size, left: '50%', top: '50%', marginLeft: -size / 2, marginTop: -size / 2},
      ]}>
      {pieces.map(p => (
        <Piece key={p.id} {...p} />
      ))}
    </View>
  );
}

function Piece({dx, dy, color, delay, w, h}: {dx: number; dy: number; color: string; delay: number; w: number; h: number}) {
  const p = useSharedValue(0);

  useEffect(() => {
    p.value = 0;
    p.value = withDelay(delay, withTiming(1, {duration: motionMs(dur.confetti), easing: easing.decel}));
  }, [delay, p]);

  const style = useAnimatedStyle(() => ({
    opacity: p.value < 0.55 ? 1 : Math.max(0, 1 - (p.value - 0.55) / 0.45),
    transform: [
      {translateX: dx * p.value},
      {translateY: dy * p.value + 30 * p.value * p.value},
      {rotate: `${p.value * 420}deg`},
    ],
  }));

  return (
    <Animated.View
      style={[
        styles.piece,
        {width: w, height: h, marginLeft: -w / 2, marginTop: -h / 2, backgroundColor: color},
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  stage: {position: 'absolute', alignItems: 'center', justifyContent: 'center'},
  piece: {position: 'absolute', left: '50%', top: '50%', borderRadius: 1.5},
});
