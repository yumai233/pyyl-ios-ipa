import React, {useCallback, useMemo, useState} from 'react';
import {ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import Svg, {Circle, Defs, LinearGradient, Line, Path, Rect, Stop, Text as SvgText} from 'react-native-svg';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {useToast} from '../../ui/Toast';
import {bleSession} from '../../ble/session';
import {readBattery, recordBattery, summarizeBattery, type BatterySample} from '../../ble/batteryHistory';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Range = 'day' | 'week' | 'month';

const RANGES: {id: Range; label: string; ms: number}[] = [
  {id: 'day', label: '天', ms: 24 * 3600_000},
  {id: 'week', label: '周', ms: 7 * 24 * 3600_000},
  {id: 'month', label: '月', ms: 30 * 24 * 3600_000},
];

function fmtTime(at: number | null): string {
  if (!at) return '—';
  const d = new Date(at);
  const h = d.getHours();
  const m = d.getMinutes();
  const day = `${d.getMonth() + 1}月${d.getDate()}日`;
  if (Date.now() - at < 24 * 3600_000) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return `${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function fmtDay(at: number): string {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function BatteryScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const {width} = useWindowDimensions();
  const [range, setRange] = useState<Range>('week');
  const [samples, setSamples] = useState<BatterySample[]>([]);
  const [loading, setLoading] = useState(false);
  const watch = bleSession.connected;
  const summary = useMemo(() => summarizeBattery(samples), [samples]);

  const load = useCallback(async () => {
    if (!watch) return;
    setSamples(await readBattery(watch.id));
  }, [watch]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const refresh = async () => {
    if (!watch) return;
    setLoading(true);
    try {
      const level = await bleSession.transport.readBattery();
      if (level != null) {
        bleSession.setBattery(level);
        const next = await recordBattery(watch.id, level);
        setSamples(next);
        toast.show(`电量 ${level}%`, 'ok');
      } else {
        toast.show('读不到电量', 'normal');
      }
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '读取失败', 'err');
    } finally {
      setLoading(false);
    }
  };

  const gauge = 156;
  const r = 62;
  const c = 2 * Math.PI * r;
  const pct = summary.current ?? 0;
  const dash = (Math.max(0, Math.min(100, pct)) / 100) * c;

  const chartRange = RANGES.find(x => x.id === range)!;
  const cutoff = Date.now() - chartRange.ms;
  const chartData = samples.filter(s => s.at >= cutoff);
  const chartW = width - space.screenPadding * 2 - space.l * 2;
  const chartH = 190;
  const padL = 30;
  const padR = 8;
  const padT = 12;
  const padB = 26;

  const points = useMemo(() => {
    if (chartData.length < 2) return [];
    const t0 = chartData[0].at;
    const t1 = chartData[chartData.length - 1].at;
    const span = Math.max(1, t1 - t0);
    return chartData.map(s => ({
      x: padL + ((s.at - t0) / span) * (chartW - padL - padR),
      y: padT + (1 - s.level / 100) * (chartH - padT - padB),
      ...s,
    }));
  }, [chartData, chartH, chartW]);

  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = points.length
    ? `${linePath} L${points[points.length - 1].x.toFixed(1)} ${chartH - padB} L${points[0].x.toFixed(1)} ${chartH - padB} Z`
    : '';

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          电量
        </Text>
        <View style={styles.back} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <View style={styles.gaugeRow}>
            <View style={{width: gauge, height: gauge}}>
              <Svg width={gauge} height={gauge}>
                <Circle cx={gauge / 2} cy={gauge / 2} r={r} stroke={colors.panel2} strokeWidth={12} fill="none" />
                <Circle
                  cx={gauge / 2}
                  cy={gauge / 2}
                  r={r}
                  stroke={colors.accent}
                  strokeWidth={12}
                  strokeLinecap="round"
                  fill="none"
                  strokeDasharray={`${dash} ${c - dash}`}
                  transform={`rotate(-90 ${gauge / 2} ${gauge / 2})`}
                />
              </Svg>
              <View style={styles.gaugeText}>
                <Icon name="battery" size={18} color="ok" />
                <Text variant="title" weight="800" style={styles.gaugePct}>
                  {summary.current == null ? '—' : `${summary.current}%`}
                </Text>
              </View>
            </View>
            <View style={styles.gaugeMeta}>
              <Text variant="headline" weight="700">
                {summary.daysLeft ? `约 ${summary.daysLeft.toFixed(1)} 天` : '电量记录中'}
              </Text>
              <Text variant="caption" color="muted" style={styles.line}>
                本次充电剩余
              </Text>
              <Text variant="label" color="muted2" style={styles.line}>
                {summary.lastSampleAt ? `手表于 ${fmtTime(summary.lastSampleAt)} 记录` : '还没有样本'}
              </Text>
            </View>
          </View>

          <View style={styles.stats}>
            <View style={styles.stat}>
              <Text variant="secondary" weight="700">
                {summary.dailyDrop ? `${summary.dailyDrop.toFixed(1)}%` : '—'}
              </Text>
              <Text variant="label" color="muted2" style={styles.line}>
                每日消耗
              </Text>
            </View>
            <View style={styles.statSep} />
            <View style={styles.stat}>
              <Text variant="secondary" weight="700">
                {summary.daysFull ? `${summary.daysFull.toFixed(0)} 天` : '—'}
              </Text>
              <Text variant="label" color="muted2" style={styles.line}>
                充满可用
              </Text>
            </View>
            <View style={styles.statSep} />
            <View style={styles.stat}>
              <Text variant="secondary" weight="700">
                {summary.lastChargeAt ? fmtTime(summary.lastChargeAt) : '—'}
              </Text>
              <Text variant="label" color="muted2" style={styles.line}>
                上次充电
              </Text>
            </View>
          </View>

          <Button
            label={loading ? '读取中…' : '刷新电量'}
            variant="secondary"
            size="small"
            loading={loading}
            onPress={() => void refresh()}
            style={styles.gapTop}
          />
        </View>

        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Icon name="battery" size={18} color="accent" />
            <Text variant="secondary" weight="700" style={styles.cardTitle}>
              电量
            </Text>
          </View>
          <View style={styles.segment}>
            {RANGES.map(x => (
              <Pressable
                key={x.id}
                onPress={() => setRange(x.id)}
                scaleTo={0.96}
                style={[styles.segmentItem, range === x.id && styles.segmentOn]}>
                <Text variant="caption" weight="600" color={range === x.id ? 'text' : 'muted'}>
                  {x.label}
                </Text>
              </Pressable>
            ))}
          </View>

          {points.length >= 2 ? (
            <Svg width={chartW} height={chartH} style={styles.chart}>
              <Defs>
                <LinearGradient id="battFill" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={colors.accent} stopOpacity="0.28" />
                  <Stop offset="1" stopColor={colors.accent} stopOpacity="0.02" />
                </LinearGradient>
              </Defs>
              {[0, 50, 100].map(v => {
                const y = padT + (1 - v / 100) * (chartH - padT - padB);
                return (
                  <React.Fragment key={v}>
                    <Line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke={colors.line} strokeWidth={1} />
                    <SvgText x={2} y={y + 4} fontSize="10" fill={colors.muted2}>
                      {v}%
                    </SvgText>
                  </React.Fragment>
                );
              })}
              <Path d={areaPath} fill="url(#battFill)" />
              <Path d={linePath} fill="none" stroke={colors.accent} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
              {points.slice(-1).map(p => (
                <Circle key="last" cx={p.x} cy={p.y} r={4} fill={colors.accent} stroke={colors.panel} strokeWidth={2} />
              ))}
              {[0, Math.floor(points.length / 2), points.length - 1].map((idx, i) => {
                const p = points[idx];
                if (!p) return null;
                return (
                  <SvgText key={i} x={p.x} y={chartH - 6} fontSize="10" fill={colors.muted2} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
                    {fmtDay(p.at)}
                  </SvgText>
                );
              })}
            </Svg>
          ) : (
            <View style={styles.emptyChart}>
              <Text variant="caption" color="muted2">
                还不足两次电量记录。连接手表后多点几次「刷新电量」，这里会出现曲线。
              </Text>
            </View>
          )}

          <View style={styles.legend}>
            <View style={[styles.legendDot, {backgroundColor: colors.accent}]} />
            <Text variant="label" color="muted2">电量</Text>
            <Text variant="label" color="muted2" style={styles.legendCount}>
              共 {samples.length} 次记录
            </Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text variant="secondary" weight="700" style={styles.cardTitle}>
            设备
          </Text>
          <View style={styles.kv}>
            <Text variant="label" color="muted2">名称</Text>
            <Text variant="caption" weight="600">{watch?.name || '未连接'}</Text>
          </View>
          <View style={styles.kv}>
            <Text variant="label" color="muted2">机型</Text>
            <Text variant="caption" weight="600">{watch?.target?.label || '认不出'}</Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 48},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  gaugeRow: {flexDirection: 'row', alignItems: 'center'},
  gaugeText: {position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center'},
  gaugePct: {marginTop: 4},
  gaugeMeta: {flex: 1, marginLeft: space.l},
  line: {marginTop: 2},
  stats: {flexDirection: 'row', alignItems: 'center', backgroundColor: colors.panel2, borderRadius: radius.md, paddingVertical: space.m, marginTop: space.l},
  stat: {flex: 1, alignItems: 'center'},
  statSep: {width: StyleSheet.hairlineWidth, height: 30, backgroundColor: colors.line2},
  gapTop: {marginTop: space.m},
  cardHead: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  cardTitle: {marginLeft: space.s},
  segment: {flexDirection: 'row', backgroundColor: colors.panel2, borderRadius: radius.pill, padding: 3, marginBottom: space.m},
  segmentItem: {flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: radius.pill},
  segmentOn: {backgroundColor: colors.panel},
  chart: {alignSelf: 'center'},
  emptyChart: {minHeight: 150, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.l},
  legend: {flexDirection: 'row', alignItems: 'center', marginTop: space.s},
  legendDot: {width: 8, height: 8, borderRadius: 4, marginRight: 5},
  legendCount: {marginLeft: 'auto'},
  kv: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5},
});
