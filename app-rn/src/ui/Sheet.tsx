import React, {useEffect} from 'react';
import {Modal, Pressable as RNPressable, StyleSheet, useWindowDimensions, View} from 'react-native';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {colors, radius, space} from '../design/tokens';
import {distance, dur, easing, motionEnabled, motionMs} from '../design/motion';

type Props = {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** 高度比例，0~1。 */
  heightRatio?: number;
  /** 顶部是否显示拖拽把手。 */
  grabber?: boolean;
};

/**
 * 底部抽屉：动效与网页 `sheetUp` 一致 ——
 * translateY(26px) + 淡入，200ms 弹簧；关闭 180ms 减速。
 * 背景遮罩 180ms 标准曲线淡入淡出。
 */
export function Sheet({visible, onClose, children, heightRatio = 0.5, grabber = true}: Props) {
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

  const pan = Gesture.Pan()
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

  const animStyle = useAnimatedStyle(() => ({
    transform: [{translateY: translateY.value}],
    opacity: opacity.value,
  }));
  const backdropStyle = useAnimatedStyle(() => ({opacity: backdrop.value}));

  if (!visible && !mounted) return null;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.root}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <RNPressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭面板" />
        </Animated.View>
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.sheet, {height: sheetHeight}, animStyle]}>
            {grabber ? <View style={styles.grabber} /> : null}
            {children}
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
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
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
