import React from 'react';
import NativeSlider from '@react-native-community/slider';
import {colors} from '../design/tokens';

type Props = {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** 拖动中实时回调（画布跟手用），不写历史。 */
  onLive?: (v: number) => void;
  /** 松手提交一次（写历史 / 持久化）。 */
  onCommit: (v: number) => void;
  accessibilityLabel?: string;
  /** 固定宽度；不传 = 填满父容器（表单行默认）。 */
  width?: number;
};

/**
 * 唯一滑杆 —— 直接使用系统原生控件：
 *   Android → Material `SeekBar`（带系统涟漪与无障碍步进）
 *   iOS     → `UISlider`（带系统缓动与惯性）
 *
 * 之前的自绘版本（Pan 手势 + 本地 shared value）在两端都"能用"，但不是原生手感；
 * 原生控件还能自动处理无障碍、TalkBack/VoiceOver 的增减步进、以及系统级的拖动加速曲线。
 */
export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  onLive,
  onCommit,
  accessibilityLabel,
  width,
}: Props) {
  return (
    <NativeSlider
      style={width ? {width, height: 40} : {flex: 1, height: 40}}
      value={value}
      minimumValue={min}
      maximumValue={max}
      step={step}
      onValueChange={v => onLive?.(v)}
      onSlidingComplete={v => onCommit(v)}
      minimumTrackTintColor={colors.accent}
      maximumTrackTintColor={colors.sandDeep}
      thumbTintColor={colors.accent}
      accessibilityLabel={accessibilityLabel}
    />
  );
}
