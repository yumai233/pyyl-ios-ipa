/**
 * WatchConnectSheet —— 全 App 唯一的「找表 / 连表」面板（FX-2171）。
 *
 * 站长 2026-12-11：「所有连接的路径应该复用，逻辑应该复用，界面应该复用」。
 * 设备页、编辑器装机、任何「未连接」的空态都用这一张；扫描与连接状态在
 * `ble/connection.ts` 里只有一份，所以：
 *   · 三个点 →「扫描附近设备」不会再卡住（扫描立刻开始，断连放后台）；
 *   · 扫描中一定能在下面看到正在广播的手表；
 *   · 连过的手表直接列在最上面，不用等扫描、不用再配一次。
 */
import React, {useEffect, useRef, useState} from 'react';
import {Linking, ScrollView, StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming} from 'react-native-reanimated';
import {colors, radius, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {Pressable} from '../ui/Pressable';
import {WatchIcon} from '../ui/WatchIcon';
import {Sheet} from '../ui/Sheet';
import {useToast} from '../ui/Toast';
import {watchConnection} from '../ble/connection';
import {useWatchConnection} from '../ble/useWatchConnection';
import {scannedLabelOf} from '../ble/scanMatch';
import type {ScannedDevice} from '../ble/transport';
import type {ConnectedWatch} from '../ble/session';

type Props = {
  visible: boolean;
  onClose: () => void;
  onConnected?: (watch: ConnectedWatch) => void;
  /** 面板标题（默认「连接手表」）。 */
  title?: string;
};

export function WatchConnectSheet({visible, onClose, onConnected, title = '连接手表'}: Props) {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const conn = useWatchConnection();
  const [showAll, setShowAll] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!visible) {
      started.current = false;
      watchConnection.stopScan();
      return;
    }
    if (started.current) return;
    started.current = true;
    setShowAll(false);
    /* 无论当前是否连着都重新扫：站长点「扫描附近设备」就是要换一只表；
       旧实现先 await 断连再扫，断连一慢就卡住。 */
    void watchConnection.startScan();
  }, [visible]);

  const close = () => {
    watchConnection.stopScan();
    onClose();
  };

  const connect = async (device: ScannedDevice | {id: string; name: string}) => {
    const info = await watchConnection.connect(device);
    if (!info) {
      const error = watchConnection.getSnapshot().error;
      if (error) toast.show(`连接失败：${error}`, 'err');
      return;
    }
    toast.show(`已连接 ${info.name}`, 'ok');
    onConnected?.(info);
    onClose();
  };

  const corosCount = conn.devices.filter(d => d.coros).length;
  const listed = (showAll ? conn.devices : conn.devices.filter(d => d.coros))
    .slice()
    .sort((a, b) => Number(Boolean(b.coros)) - Number(Boolean(a.coros)) || (b.rssi ?? -999) - (a.rssi ?? -999));

  return (
    <Sheet visible={visible} onClose={close} heightRatio={0.78}>
      <View style={[styles.sheetBody, {paddingBottom: insets.bottom + space.l}]}>
          <View style={styles.top}>
            <Text variant="headline" weight="700">
              {title}
            </Text>
            <Button label="关闭" variant="ghost" size="small" onPress={close} />
          </View>

          <ScrollView showsVerticalScrollIndicator={false} style={styles.scroll} contentContainerStyle={styles.body}>

          {conn.connected ? (
            <View style={styles.connectedPill}>
              <Icon name="check" size={18} color="ok" strokeWidth={2.4} />
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.connectedText}>
                已连接 · {conn.connected.name}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.radar}>
                <ScanPulse delay={0} />
                <ScanPulse delay={700} />
                <View style={styles.radarCore}>
                  <Icon name="bluetooth" size={30} color="accent" />
                </View>
              </View>
              <Text variant="caption" color="muted" align="center" style={styles.hint}>
                {conn.scanning ? `正在扫描…（${corosCount} 台高驰）` : '请打开手表「系统 → 配对手表」'}
              </Text>
            </>
          )}

          {conn.permissionDenied ? (
            <View style={styles.permBox}>
              <Text variant="caption" color="err">
                没有蓝牙权限，无法扫描手表。请在系统设置里允许「附近设备」权限。
              </Text>
              <View style={styles.permActions}>
                <Button label="去设置" variant="secondary" size="small" onPress={() => void Linking.openSettings()} />
                <Button label="再试一次" variant="ghost" size="small" onPress={() => void watchConnection.startScan()} />
              </View>
            </View>
          ) : null}

          {conn.known.length ? (
            <View style={styles.knownBox}>
              <Text variant="label" color="muted2">
                连接过的手表（不用扫描，直接连）
              </Text>
              {conn.known.slice(0, 3).map(k => {
                const busy = conn.connectingId === k.id;
                return (
                  <Pressable
                    key={k.id}
                    scaleTo={0.98}
                    disabled={Boolean(conn.connectingId)}
                    onPress={() => void connect({id: k.id, name: k.name})}
                    style={styles.row}>
                    <View style={styles.deviceIcon}>
                      <WatchIcon size={22} />
                    </View>
                    <View style={styles.rowMeta}>
                      <Text variant="caption" weight="600" numberOfLines={1}>
                        {k.name || k.id}
                      </Text>
                      <Text variant="label" color="muted2" numberOfLines={1}>
                        {busy ? '正在连接…' : '上次连过 · 直接连接'}
                      </Text>
                    </View>
                    <Icon name="chevronRight" size={16} color="muted2" />
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {conn.scanElapsed || conn.devices.length ? (
            <View style={styles.filterRow}>
              <Pressable onPress={() => setShowAll(false)} style={[styles.chip, !showAll && styles.chipOn]}>
                <Text variant="caption" weight={!showAll ? '700' : '600'} color={!showAll ? 'accent' : 'muted'}>
                  只看高驰（{corosCount}）
                </Text>
              </Pressable>
              {conn.devices.length > corosCount ? (
                <Pressable onPress={() => setShowAll(true)} style={[styles.chip, showAll && styles.chipOn]}>
                  <Text variant="caption" weight={showAll ? '700' : '600'} color={showAll ? 'accent' : 'muted'}>
                    显示全部（{conn.devices.length}）
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {!conn.connected ? (
            <View style={styles.list}>
              {listed.map(d => (
                <Pressable
                  key={d.id}
                  scaleTo={0.98}
                  disabled={Boolean(conn.connectingId)}
                  onPress={() => void connect(d)}
                  style={styles.row}>
                  <View style={styles.deviceIcon}>
                    <WatchIcon size={24} color={colors.cocoa} />
                  </View>
                  <View style={styles.rowMeta}>
                    <Text variant="caption" weight="700" numberOfLines={1}>
                      {scannedLabelOf(d.id, d.name)}
                    </Text>
                    <Text variant="label" color="muted2">
                      {d.rssi !== null ? `${d.rssi} dBm` : '信号未知'}
                    </Text>
                  </View>
                  <Button
                    label={conn.connectingId === d.id ? '连接中…' : '连接'}
                    variant="secondary"
                    size="small"
                    loading={conn.connectingId === d.id}
                    onPress={() => void connect(d)}
                  />
                </Pressable>
              ))}
              {!listed.length ? (
                <Text variant="caption" color="muted2" align="center" style={styles.hint}>
                  {conn.scanning
                    ? '正在扫描…'
                    : conn.scanElapsed
                      ? '没有扫到手表：确认手表蓝牙已开、并且官方 COROS App 没有占用连接，然后再试一次。'
                      : '正在扫描…'}
                </Text>
              ) : null}
              {!conn.scanning ? (
                <Button
                  label="重新扫描"
                  variant="secondary"
                  full
                  onPress={() => void watchConnection.startScan()}
                  style={styles.rescan}
                />
              ) : null}
            </View>
          ) : (
            <Button label="完成" full onPress={close} style={styles.doneBtn} />
          )}
          </ScrollView>
      </View>
    </Sheet>
  );
}

function ScanPulse({delay}: {delay: number}) {
  const p = useSharedValue(0);
  const style = useAnimatedStyle(() => ({
    opacity: 0.45 * (1 - p.value),
    transform: [{scale: 0.5 + p.value * 0.9}],
  }));
  useEffect(() => {
    p.value = withDelay(delay, withRepeat(withTiming(1, {duration: 1800}), -1, false));
  }, [delay, p]);
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
}

const styles = StyleSheet.create({
  sheetBody: {flex: 1, paddingHorizontal: space.l, paddingTop: space.s},
  top: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  scroll: {flexShrink: 1},
  body: {paddingBottom: space.s},
  radar: {alignSelf: 'center', width: 132, height: 132, alignItems: 'center', justifyContent: 'center', marginTop: space.s},
  pulse: {
    position: 'absolute',
    width: 132,
    height: 132,
    borderRadius: 66,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  radarCore: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  hint: {paddingVertical: space.s},
  connectedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    padding: space.m,
    marginTop: space.s,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
  },
  connectedText: {flex: 1, minWidth: 0},
  permBox: {marginTop: space.s, padding: space.m, borderRadius: radius.md, backgroundColor: colors.panel2},
  permActions: {flexDirection: 'row', gap: space.s, marginTop: space.s},
  knownBox: {marginTop: space.s, gap: 2},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  deviceIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  rowMeta: {flex: 1, minWidth: 0},
  filterRow: {flexDirection: 'row', gap: space.s, marginTop: space.m},
  chip: {
    paddingHorizontal: space.m,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  chipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  list: {marginTop: space.s},
  rescan: {marginTop: space.m},
  doneBtn: {marginTop: space.l},
});
