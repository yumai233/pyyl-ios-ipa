import React, {useEffect, useRef} from 'react';
import {Animated, StyleSheet} from 'react-native';
import {useIsFocused, useRoute} from '@react-navigation/native';
import {colors} from '../design/tokens';
import {distance, dur, motionEnabled, motionMs} from '../design/motion';

/**
 * Tab 场景壳（FX-2678，站长：切页内容要有轻微的左弹右弹过渡）。
 *
 * 只做很轻的横向位移（16px）+ 轻微透明度，走原生驱动，不改布局属性；
 * 首次进入不播动画。关闭动效时保持即时切换。
 */
const TAB_ORDER: Record<string, number> = {Home: 0, Engage: 1, Create: 2, Device: 3, Profile: 4};
let lastTabOrder = 0;

export function TabFade({children}: {children: React.ReactNode}) {
  const route = useRoute();
  const focused = useIsFocused();
  const order = TAB_ORDER[String(route?.name || '')] ?? 0;
  const x = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  /* 启动时只有当前 tab 处于 focused；其它 tab 首次切到时也要播动画，不能吞掉。 */
  const firstRef = useRef(focused);

  useEffect(() => {
    if (!focused) return;
    if (firstRef.current) {
      firstRef.current = false;
      lastTabOrder = order;
      return;
    }
    if (!motionEnabled()) {
      x.setValue(0);
      opacity.setValue(1);
      lastTabOrder = order;
      return;
    }
    const dir = order >= lastTabOrder ? 1 : -1;
    lastTabOrder = order;
    x.setValue(dir * distance.tab);
    opacity.setValue(0.86);
    Animated.parallel([
      Animated.spring(x, {
        toValue: 0,
        useNativeDriver: true,
        damping: 18,
        stiffness: 220,
        mass: 0.8,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: motionMs(dur.normal),
        useNativeDriver: true,
      }),
    ]).start();
  }, [focused, order, opacity, x]);

  return (
    <Animated.View style={[styles.root, {opacity, transform: [{translateX: x}]}]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
});
