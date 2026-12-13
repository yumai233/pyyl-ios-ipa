import React, {useEffect} from 'react';
import {Modal, Pressable as RNPressable, StyleSheet, useWindowDimensions, View} from 'react-native';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {colors, radius, space} from '../design/tokens';
import {shape} from '../design/platform';
import {distance, dur, easing, motionEnabled, motionMs} from '../design/motion';
import {textChildren} from './Text';

type Props = {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** 高度比例（0~1）。 */
  heightRatio?: number;
  /** 顶部是否显示拖拽把手。 */
  grabber?: boolean;
  /** 内容本身要滚动时（例如长列表）传 false：避免抽屉 Pan 抢走纵向滚动。 */
  panEnabled?: boolean;
};

/**
 * 底部抽屉（两端同一套自绘）。
 *
 * 2026-12-09 回退说明：3.22.2 曾在 iOS 上用系统 `pageSheet`，但系统的 pageSheet 是「接近全高」的，
 * 内容只有三行时也弹一整屏；而且**从抽屉里再开一个抽屉**（新建表盘 → 简易模式 → 模板库）
 * 时，第二个原生 Modal 会被第一个的 dismiss 吞掉 —— 表现就是「点了没反应」。
 * 所以退回自绘抽屉：高度可控、可拖拽关闭、层叠也稳。
 */
export function Sheet({visible, onClose, children, heightRatio = 0.5, grabber = true, panEnabled = true}: Props) {
  const {height} = useWindowDimensions();
  const sheetHeight = Math.round(height * heightRatio);
  const translateY = useSharedValue<number>(distance.sheet);
  const opacity = useSharedValue(0);
  const backdrop = useSharedValue(0);
  const [mounted, setMounted] = React.useState(visible);

  useEffect(() => {
    if (!motionEnabled()) {
      translateY.value = 0;
      opacity.value = 1;
      backdrop.value = 1;
      setMounted(visible);
      return;
    }
    if (visible) {
      setMounted(true);
      translateY.value = distance.sheet;
      opacity.value = 0;
      backdrop.value = 0;
      backdrop.value = withTiming(1, {duration: motionMs(dur.normal), easing: easing.standard});
      translateY.value = withTiming(0, {duration: motionMs(dur.detail), easing: easing.spring});
      opacity.value = withTiming(1, {duration: motionMs(dur.detail), easing: easing.spring});
    } else {
      translateY.value = withTiming(distance.sheet, {duration: motionMs(dur.normal), easing: easing.decel});
      opacity.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel});
      backdrop.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.standard}, finished => {
        if (finished) runOnJS(setMounted)(false);
      });
    }
  }, [visible, sheetHeight, translateY, opacity, backdrop]);

  useEffect(() => {
    if (visible) return;
    /* FX-2179：退场动画的回调在 Android 上偶尔不回来，Modal 留在屏上会把整页触摸全吃掉。
       这里加一道兜底：最多 520ms 后强制卸载。 */
    const timer = setTimeout(() => setMounted(false), 520);
    return () => clearTimeout(timer);
  }, [visible]);

  const pan = Gesture.Pan()
    .enabled(panEnabled)
    .onUpdate(e => {
      translateY.value = Math.max(0, e.translationY);
    })
    .onEnd(e => {
      if (e.translationY > sheetHeight * 0.25 || e.velocityY > 900) {
        runOnJS(onClose)();
      } else {
        translateY.value = withTiming(0, {duration: motionMs(dur.detail), easing: easing.spring});
      }
    });

  /* FX-2237aw：worklet 抛错会跨 JSI abort —— 兜住（出错就保持原位）。 */
  const animStyle = useAnimatedStyle(() => {
    try {
      return {transform: [{translateY: translateY.value}], opacity: opacity.value};
    } catch {
      return {};
    }
  });
  const backdropStyle = useAnimatedStyle(() => {
    try {
      return {opacity: backdrop.value};
    } catch {
      return {};
    }
  });

  if (!visible && !mounted) return null;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      {/* FX-2237ap：退场动画期间（或回调没回来时）也不许再吃触摸 —— 全屏 Modal 留在屏上
          会让整页「什么都点不了」，这是本仓库反复踩过的坑（FX-2179）。 */}
      <View style={styles.root} pointerEvents={visible ? 'auto' : 'none'}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <RNPressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭面板" />
        </Animated.View>
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.sheet, {height: sheetHeight}, animStyle]}>
            {grabber ? <View style={styles.grabber} /> : null}
            {textChildren(children)}
          </Animated.View>
        </GestureDetector>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, justifyContent: 'flex-end'},
  backdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(26,26,26,0.28)'},
  sheet: {
    backgroundColor: colors.panel,
    borderTopLeftRadius: shape.sheet,
    borderTopRightRadius: shape.sheet,
    paddingTop: space.s,
    overflow: 'hidden',
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.line2,
    marginBottom: space.s,
  },
});

Sheet.displayName = 'AppSheet';
