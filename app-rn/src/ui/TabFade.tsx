import React, {useEffect, useRef} from 'react';
import {Animated, StyleSheet} from 'react-native';
import {useIsFocused, useRoute} from '@react-navigation/native';
import {colors} from '../design/tokens';
import {distance, dur, easing, motionEnabled, motionMs} from '../design/motion';

/**
 * Tab 场景壳（FX-2678 初版「左弹右弹」，FX-2683 按站长反馈重做）。
 *
 * 站长 2026-12-21：底栏切页动画「太生硬，而且闪一下」。
 * 原因：旧版同时做 spring 位移 + 整屏 opacity 0.86→1，切页瞬间先透出底色再慢慢变亮，
 * 就是那一闪；spring 过冲又显得顶。
 * 现在只做很轻的横向滑入：10px → 0，180ms 原生减速曲线，只走 transform（原生驱动），
 * 整屏 opacity 永远 1 —— 不再闪；减弱动效时即时切换。
 */
const TAB_ORDER: Record<string, number> = {Home: 0, Engage: 1, Create: 2, Device: 3, Profile: 4};
let lastTabOrder = 0;

export function TabFade({children}: {children: React.ReactNode}) {
  const route = useRoute();
  const focused = useIsFocused();
  const order = TAB_ORDER[String(route?.name || '')] ?? 0;
  const x = useRef(new Animated.Value(0)).current;
  /* 启动时只有当前 tab 处于 focused；其它 tab 首次切到时也要播动画，不能吞掉。 */
  const firstRef = useRef(focused);

  useEffect(() => {
    if (!focused) return;
    if (firstRef.current) {
      firstRef.current = false;
      lastTabOrder = order;
      return;
    }
    x.stopAnimation();
    if (!motionEnabled()) {
      x.setValue(0);
      lastTabOrder = order;
      return;
    }
    const dir = order >= lastTabOrder ? 1 : -1;
    lastTabOrder = order;
    x.setValue(dir * Math.min(distance.view, 10));
    Animated.timing(x, {
      toValue: 0,
      duration: motionMs(dur.normal),
      easing: easing.standard,
      useNativeDriver: true,
    }).start();
  }, [focused, order, x]);

  return (
    <Animated.View style={[styles.root, {transform: [{translateX: x}]}]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
});