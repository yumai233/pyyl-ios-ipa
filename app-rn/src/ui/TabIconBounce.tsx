/**
 * TabIconBounce.tsx — 底栏图标点击/选中时的轻微弹跳（FX-2678）
 *
 * 用 React Native 核心 Animated（原生驱动），不引入 Reanimated worklet ——
 * 导航壳层保持零动画线程（FX-2237bf 的纪律）。
 */
import React, {useEffect, useRef} from 'react';
import {Animated} from 'react-native';
import {motionEnabled} from '../design/motion';

export function TabIconBounce({
  focused,
  pulse,
  children,
}: {
  focused: boolean;
  pulse: number;
  children: React.ReactNode;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const firstRef = useRef(true);

  useEffect(() => {
    if (!motionEnabled()) {
      scale.setValue(1);
      return;
    }
    if (firstRef.current) {
      firstRef.current = false;
      if (!focused) return;
    }
    scale.stopAnimation();
    scale.setValue(0.88);
    Animated.sequence([
      Animated.spring(scale, {
        toValue: 1.1,
        useNativeDriver: true,
        damping: 7,
        stiffness: 300,
        mass: 0.5,
      }),
      Animated.spring(scale, {
        toValue: 1,
        useNativeDriver: true,
        damping: 12,
        stiffness: 260,
        mass: 0.6,
      }),
    ]).start();
  }, [focused, pulse, scale]);

  return <Animated.View style={{transform: [{scale}]}}>{children}</Animated.View>;
}
