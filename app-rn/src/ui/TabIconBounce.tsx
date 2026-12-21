/**
 * TabIconBounce.tsx — 底栏图标点击/选中时的轻微弹跳（FX-2678；FX-2683 重做）
 *
 * FX-2683：只让**当前选中的那颗**图标弹一下，未选中的不再跟着一起抖；
 * 弹簧改成短促的缓动（1 → 1.05 → 1），更跟手、不顶。
 * 用 React Native 核心 Animated（原生驱动），不引入 Reanimated worklet ——
 * 导航壳层保持零动画线程（FX-2237bf 的纪律）。
 */
import React, {useEffect, useRef} from 'react';
import {Animated} from 'react-native';
import {dur, easing, motionEnabled, motionMs} from '../design/motion';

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
    scale.stopAnimation();
    if (!focused || !motionEnabled()) {
      scale.setValue(1);
      return;
    }
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    scale.setValue(1);
    Animated.sequence([
      Animated.timing(scale, {
        toValue: 1.05,
        duration: motionMs(dur.fast),
        easing: easing.standard,
        useNativeDriver: true,
      }),
      Animated.timing(scale, {
        toValue: 1,
        duration: motionMs(dur.normal),
        easing: easing.decel,
        useNativeDriver: true,
      }),
    ]).start();
  }, [focused, pulse, scale]);

  return <Animated.View style={{transform: [{scale}]}}>{children}</Animated.View>;
}