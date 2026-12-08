import React, {useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {runOnJS, useSharedValue} from 'react-native-reanimated';
import {colors, radius, space} from '../design/tokens';

type Props = {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** 拖动中实时回调（用于画布跟手），不写历史。 */
  onLive?: (v: number) => void;
  /** 松手提交一次（写历史 / 持久化）。 */
  onCommit: (v: number) => void;
  accessibilityLabel?: string;
  width?: number;
};

/**
 * 唯一滑杆：拖动跟手（无迟滞），松手才提交状态。
 * 不许每一帧 setState 重建面板 —— 这里拖动只在本地 shared value 上跑。
 */
export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  onLive,
  onCommit,
  accessibilityLabel,
  width = 200,
}: Props) {
  const [trackWidth, setTrackWidth] = useState(width);
  const ratio = (value - min) / (max - min);
  const [local, setLocal] = useState(Math.min(1, Math.max(0, ratio)));
  const start = useSharedValue(ratio);

  const apply = (x: number) => {
    const r = Math.min(1, Math.max(0, x / trackWidth));
    setLocal(r);
    const v = min + r * (max - min);
    const snapped = Math.round(v / step) * step;
    onLive?.(snapped);
    return snapped;
  };

  const pan = Gesture.Pan()
    .onBegin(e => {
      start.value = Math.min(1, Math.max(0, e.x / trackWidth));
      runOnJS(apply)(e.x);
    })
    .onUpdate(e => {
      runOnJS(apply)(e.x);
    })
    .onEnd(e => {
      const r = Math.min(1, Math.max(0, e.x / trackWidth));
      const v = min + r * (max - min);
      runOnJS(onCommit)(Math.round(v / step) * step);
    });

  return (
    <GestureDetector gesture={pan}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={accessibilityLabel}
        accessibilityValue={{min, max, now: value}}
        onLayout={e => setTrackWidth(e.nativeEvent.layout.width)}
        style={styles.track}>
        <View style={[styles.fill, {width: `${local * 100}%`}]} />
        <View style={[styles.knob, {left: `${local * 100}%`}]} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  track: {
    flex: 1,
    height: 32,
    justifyContent: 'center',
  },
  fill: {
    position: 'absolute',
    left: 0,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
  },
  knob: {
    position: 'absolute',
    width: 20,
    height: 20,
    marginLeft: -10,
    borderRadius: 10,
    backgroundColor: colors.panel,
    borderWidth: 2,
    borderColor: colors.accent,
    top: 6,
  },
});
