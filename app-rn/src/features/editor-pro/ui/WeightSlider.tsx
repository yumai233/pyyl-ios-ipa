/**
 * WeightSlider.tsx — 可拖动的字重条（站长 2026-12-09：不要只能点，要能拖）
 *
 * 参考图里字重是四个胶囊；这里换成一条可拖的轨道：拖动/点击都能改，
 * 松手才写回（避免拖动过程中产生几十条撤销）。
 */
import React, {useMemo, useRef, useState} from 'react';
import {PanResponder, StyleSheet, View} from 'react-native';
import {colors, radius} from '../../../design/tokens';
import {Text} from '../../../ui/Text';

const MIN = 100;
const MAX = 900;
const STEP = 100;

/** 比例 → 字重（100…900，按 100 吸附）。纯函数，测试直接调。 */
export function weightFromRatio(ratio: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
  const raw = MIN + clamped * (MAX - MIN);
  return Math.round(raw / STEP) * STEP;
}

export function weightLabel(weight: number): string {
  if (weight <= 300) return '细';
  if (weight <= 500) return '常规';
  if (weight <= 700) return '粗';
  return '特粗';
}

export function WeightSlider({
  value,
  onChange,
}: {
  value: number;
  onChange: (weight: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const [draft, setDraft] = useState<number | null>(null);
  const widthRef = useRef(0);
  const commitRef = useRef(onChange);
  commitRef.current = onChange;

  const current = draft ?? Math.min(MAX, Math.max(MIN, Math.round((Number(value) || 400) / STEP) * STEP));
  const ratio = (current - MIN) / (MAX - MIN);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: event => {
          const w = widthRef.current || 1;
          const next = weightFromRatio(event.nativeEvent.locationX / w);
          setDraft(next);
        },
        onPanResponderMove: event => {
          const w = widthRef.current || 1;
          const next = weightFromRatio(event.nativeEvent.locationX / w);
          setDraft(next);
        },
        onPanResponderRelease: () => {
          setDraft(prev => {
            if (prev != null) commitRef.current(prev);
            return null;
          });
        },
        onPanResponderTerminate: () => setDraft(null),
      }),
    [],
  );

  return (
    <View style={styles.wrap}>
      <View
        {...responder.panHandlers}
        onLayout={event => {
          const w = event.nativeEvent.layout.width;
          widthRef.current = w;
          setWidth(w);
        }}
        style={styles.trackHit}>
        <View style={styles.track} />
        <View style={[styles.fill, {width: `${ratio * 100}%`}]} />
        {width > 0 ? <View style={[styles.thumb, {left: Math.max(0, ratio * width - 11)}]} /> : null}
      </View>
      <View style={styles.labels}>
        {['细', '常规', '粗', '特粗'].map(label => (
          <Text key={label} variant="label" color={weightLabel(current) === label ? 'accent' : 'muted2'} weight={weightLabel(current) === label ? '700' : '500'}>
            {label}
          </Text>
        ))}
      </View>
      <Text variant="label" color="muted2" align="center">
        字重 {current} · {weightLabel(current)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {gap: 6},
  trackHit: {height: 40, justifyContent: 'center'},
  track: {height: 6, borderRadius: 3, backgroundColor: colors.sandDeep},
  fill: {position: 'absolute', left: 0, height: 6, borderRadius: 3, backgroundColor: colors.accent, opacity: 0.35},
  thumb: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.panel,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  labels: {flexDirection: 'row', justifyContent: 'space-between'},
});
