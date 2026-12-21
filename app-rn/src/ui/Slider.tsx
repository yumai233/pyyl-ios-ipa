/**
 * ui/Slider —— 全 App 唯一滑杆（FX-2206 起改为「只能拖动」+ 两端微调按钮）。
 *
 * 站长 2026-12-12：
 *   「拖动条不允许点击选择数值（上下滑动时容易误触），只能拖；
 *    前后各有一个加减按钮，方便微调。」
 *
 * 所以这里不再用系统 SeekBar/UISlider（它们点轨道就跳值），改成：
 *   · Pan 手势（水平激活、纵向让位给列表滚动）；
 *   · **相对位移**驱动（按下不动 = 不改值）；
 *   · 左右各一个 − / + 按钮，点一次走一个 step（并立即提交）。
 * 外观与原来一致：4px 轨道 + 18px 圆点。
 */
import React, {useCallback, useEffect, useRef} from 'react';
import {StyleSheet, View} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import {colors, radius, space} from '../design/tokens';
import {Icon} from './Icon';
import {Pressable} from './Pressable';

const THUMB = 18;
const TRACK = 4;

type Props = {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** 拖动中实时回调（画布跟手用），不写历史。 */
  onLive?: (v: number) => void;
  /** 松手 / 点加减时提交一次（写历史 / 持久化）。 */
  onCommit: (v: number) => void;
  accessibilityLabel?: string;
  /** 固定宽度；不传 = 填满父容器。 */
  width?: number;
  /** 两端是否显示 − / +（默认显示）。 */
  steppers?: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  onLive,
  onCommit,
  accessibilityLabel,
  width,
  steppers = true,
}: Props) {
  /* 0..1 的进度；拖动中用 UI 线程的这份，平时跟 props 同步。 */
  const progress = useSharedValue(0);
  const trackW = useSharedValue(0);
  const dragging = useSharedValue(0);
  const startProgress = useSharedValue(0);
  const lastSent = useSharedValue(value);
  const lastAt = useSharedValue(0);
  const liveRef = useRef(onLive);
  liveRef.current = onLive;

  const quantize = useCallback(
    (raw: number) => {
      const stepped = Math.round((raw - min) / step) * step + min;
      return clamp(Number(stepped.toFixed(6)), min, max);
    },
    [max, min, step],
  );

  useEffect(() => {
    if (dragging.value) return;
    progress.value = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
    lastSent.value = value;
  }, [dragging, lastSent, max, min, progress, value]);

  const emitLive = useCallback(
    (v: number) => {
      liveRef.current?.(v);
    },
    [],
  );

  const emitCommit = useCallback(
    (v: number) => {
      onCommit(v);
    },
    [onCommit],
  );

  const pan = Gesture.Pan()
    .activeOffsetX([-4, 4])
    .failOffsetY([-18, 18])
    .onBegin(() => {
      try {
        startProgress.value = progress.value;
      } catch {}
    })
    .onStart(() => {
      try {
        dragging.value = 1;
      } catch {}
    })
    .onUpdate(e => {
      try {
        if (trackW.value <= 0 || max <= min) return;
        /* 相对位移：按下不动不会改值，只有真的拖起来才走。 */
        const next = Math.min(1, Math.max(0, startProgress.value + e.translationX / trackW.value));
        progress.value = next;
        const v = min + next * (max - min);
        const stepped = Math.round((v - min) / step) * step + min;
        if (Math.abs(stepped - lastSent.value) >= step / 2) {
          lastSent.value = stepped;
          const now = Date.now();
          /* FX-2211：拖动时最多 ~25 次/秒回 JS，避免每一小格都重绘整块画布。 */
          if (now - lastAt.value >= 40) {
            lastAt.value = now;
            runOnJS(emitLive)(Number(stepped.toFixed(6)));
          }
        }
      } catch {}
    })
    .onEnd(() => {
      try {
        dragging.value = 0;
        const v = min + progress.value * (max - min);
        const stepped = Math.round((v - min) / step) * step + min;
        runOnJS(emitCommit)(Number(stepped.toFixed(6)));
      } catch {}
    });

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{translateX: progress.value * Math.max(0, trackW.value - THUMB)}],
  }));
  const fillStyle = useAnimatedStyle(() => ({
    width: progress.value * Math.max(0, trackW.value - THUMB) + THUMB / 2,
  }));

  const stepBy = (dir: -1 | 1) => {
    const next = quantize(value + dir * step);
    /* FX-2666：点一次 − / + 只提交一次（以前先 onLive 再 onCommit，同一次点击触发两遍
       patch/重渲染，连续点几下就把预览队列堆起来，看起来像「图标移动有延迟」）。 */
    onCommit(next);
  };

  return (
    <View style={[styles.row, width ? {width} : styles.grow]}>
      {steppers ? (
        <Pressable
          onPress={() => stepBy(-1)}
          accessibilityLabel={`${accessibilityLabel || '数值'}减小`}
          style={styles.stepBtn}
          hitSlop={6}>
          <Icon name="minus" size={14} color="muted" />
        </Pressable>
      ) : null}

      <GestureDetector gesture={pan}>
        <View
          style={styles.trackTouch}
          onLayout={e => {
            trackW.value = e.nativeEvent.layout.width;
          }}>
          <View style={styles.track} />
          <Animated.View style={[styles.fill, fillStyle]} />
          <Animated.View style={[styles.thumb, thumbStyle]} />
        </View>
      </GestureDetector>

      {steppers ? (
        <Pressable
          onPress={() => stepBy(1)}
          accessibilityLabel={`${accessibilityLabel || '数值'}增大`}
          style={styles.stepBtn}
          hitSlop={6}>
          <Icon name="plus" size={14} color="muted" />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: space.xs},
  grow: {flex: 1},
  trackTouch: {flex: 1, height: 34, justifyContent: 'center'},
  track: {
    height: TRACK,
    borderRadius: TRACK / 2,
    backgroundColor: colors.sandDeep,
  },
  fill: {
    position: 'absolute',
    left: 0,
    height: TRACK,
    borderRadius: TRACK / 2,
    backgroundColor: colors.accent,
  },
  thumb: {
    position: 'absolute',
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  stepBtn: {
    width: 26,
    height: 26,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
});
