import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, InteractionManager, Linking, ScrollView, StyleSheet, View} from 'react-native';
import Animated, {FadeIn} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur, easing, enterDelay, motionMs} from '../../design/motion';
import {FadeUp} from '../../ui/Motion';
import type {ScannedDevice} from '../../ble/transport';
import {bleSession} from '../../ble/session';
import {requestBlePermissions} from '../../ble/permissions';
import {kv} from '../../data/local/kv';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {Skeleton} from '../../ui/Skeleton';
import {RadarWatch} from './RadarWatch';

type Phase = 'checking' | 'scanning' | 'found' | 'empty' | 'connecting' | 'connected' | 'denied';

const LAST_KEY = 'ble:lastDevice';

export function OnboardingScreen({onDone}: {onDone: () => void}) {
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('checking');
  const [devices, setDevices] = useState<ScannedDevice[]>([]);
  const [connecting, setConnecting] = useState<ScannedDevice | null>(null);
  const [lastDevice, setLastDevice] = useState<{id: string; name: string} | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const lastScanTap = useRef(0);

  const stopScan = useCallback(() => {
    bleSession.transport.stopScan();
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const startScan = useCallback(async () => {
    // 连点「重新扫描」会把原生扫描反复重启；500ms 内只放行一次。
    if (Date.now() - lastScanTap.current < 500) return;
    lastScanTap.current = Date.now();
    setError(null);
    try {
      const ok = await requestBlePermissions();
      if (!ok) {
        setPhase('denied');
        return;
      }
      stopScan();
      setDevices([]);
      setPhase('scanning');
      bleSession.transport.scan(
        d => {
          if (!alive.current) return;
          setDevices(prev => {
            if (prev.some(x => x.id === d.id)) return prev;
            return [...prev, d].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
          });
          setPhase('found');
        },
        msg => {
          if (!alive.current) return;
          setError(msg);
          setPhase('empty');
        },
      );
      timer.current = setTimeout(() => {
        bleSession.transport.stopScan();
        if (!alive.current) return;
        setPhase(prev => (prev === 'connecting' || prev === 'connected' ? prev : 'empty'));
      }, 12000);
    } catch (e) {
      stopScan();
      setError(e instanceof Error ? e.message : '扫描失败（请确认蓝牙已打开）');
      setPhase('empty');
    }
  }, [stopScan]);

  useEffect(() => {
    alive.current = true;
    void kv.get<{id: string; name: string}>(LAST_KEY).then(v => {
      if (alive.current) setLastDevice(v);
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => {
      timer = setTimeout(() => {
        void startScan();
      }, 700);
    });
    return () => {
      alive.current = false;
      task.cancel();
      if (timer) clearTimeout(timer);
      stopScan();
    };
  }, [startScan, stopScan]);

  const connect = async (device: ScannedDevice) => {
    stopScan();
    setConnecting(device);
    setPhase('connecting');
    setError(null);
    try {
      const info = await bleSession.connect(device.id, device.name);
      await kv.set(LAST_KEY, {id: device.id, name: device.name});
      setLastDevice({id: device.id, name: device.name});
      setConnecting(null);
      setPhase('connected');
      void info;
    } catch (e) {
      setConnecting(null);
      setError(e instanceof Error ? e.message : '连接失败');
      setPhase('found');
      void startScan();
    }
  };

  const connectedInfo = bleSession.connected;

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.topbar}>
        <Text variant="headline" weight="700">
          跑有引力
        </Text>
        <View style={styles.step}>
          <Text variant="label" color="muted">
            第一步 · 连接手表
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={[styles.body, {paddingBottom: insets.bottom + 24}]} showsVerticalScrollIndicator={false}>
        <Text variant="title" weight="700" align="center" style={styles.title}>
          {phase === 'connected' ? '连接成功' : '先连上你的手表'}
        </Text>
        <Text variant="caption" color="muted" align="center" style={styles.subtitle}>
          {phase === 'connected'
            ? '之后装表盘都走蓝牙，不用再打开浏览器。'
            : '打开手表的蓝牙，放在手机旁边；下面会自动出现。'}
        </Text>

        <View style={styles.radar}>
          <RadarWatch scanning={phase === 'scanning' || phase === 'found'} connected={phase === 'connected'} />
        </View>

        <View style={styles.status}>
          {phase === 'checking' ? (
            <Text variant="caption" color="muted">
              正在准备蓝牙…
            </Text>
          ) : phase === 'denied' ? (
            <View style={styles.notice}>
              <Icon name="info" size={16} color="warn" />
              <Text variant="caption" color="warn" style={styles.noticeText}>
                没有蓝牙权限。请在系统设置里允许「附近设备」，否则扫不到手表。
              </Text>
              <Button label="去设置" variant="secondary" size="small" onPress={() => void Linking.openSettings()} />
            </View>
          ) : phase === 'connected' && connectedInfo ? (
            <Animated.View
              entering={FadeIn.duration(motionMs(dur.normal)).easing(easing.standard)}
              style={styles.connectedPill}>
              <View style={styles.dot} />
              <Text variant="caption" weight="600">
                {connectedInfo.name}
              </Text>
              <Text variant="label" color="muted2" style={styles.pillMeta}>
                {connectedInfo.target ? connectedInfo.target.label : '机型未识别'}
                {' · '}电量 {connectedInfo.battery !== null ? `${connectedInfo.battery}%` : '—'}
              </Text>
            </Animated.View>
          ) : phase === 'connecting' && connecting ? (
            <View style={styles.connectedPill}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text variant="caption" weight="600" style={styles.pillMeta}>
                正在连接 {connecting.name}…
              </Text>
            </View>
          ) : phase === 'scanning' ? (
            <Text variant="caption" color="muted">
              正在扫描附近的手表…
            </Text>
          ) : phase === 'empty' ? (
            <Text variant="caption" color="muted" align="center">
              暂时没发现手表。确认手表已开机并靠近手机；若官方 COROS App 正连接手表，请先断开它，再重新扫描。
            </Text>
          ) : (
            <Text variant="caption" color="muted">
              选择要连接的手表
            </Text>
          )}
          {error ? (
            <Text variant="label" color="err" align="center" style={styles.error}>
              {error}
            </Text>
          ) : null}
        </View>

        {phase !== 'connected' ? (
          <View style={styles.list}>
            {phase === 'scanning' && !devices.length ? (
              <>
                <Skeleton height={56} borderRadius={radius.lg} />
                <Skeleton height={56} borderRadius={radius.lg} style={styles.skeletonGap} />
              </>
            ) : null}

            {devices.slice(0, 6).map((d, i) => {
              const isLast = lastDevice?.id === d.id;
              const busy = connecting?.id === d.id;
              return (
                <FadeUp key={d.id} delay={enterDelay(i)}>
                  <Pressable
                    onPress={() => void connect(d)}
                    disabled={Boolean(connecting)}
                    scaleTo={0.985}
                    style={styles.device}
                    accessibilityLabel={`连接 ${d.name}`}>
                    <View style={styles.deviceIcon}>
                      <Icon name="device" size={22} color="text" />
                    </View>
                    <View style={styles.deviceMeta}>
                      <View style={styles.nameRow}>
                        <Text variant="secondary" weight="600" numberOfLines={1}>
                          {d.name}
                        </Text>
                        {isLast ? (
                          <View style={styles.lastBadge}>
                            <Text variant="label" color="accent">
                              上次连接
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <View style={styles.signalRow}>
                        <Signal rssi={d.rssi} />
                        <Text variant="label" color="muted2" style={styles.signalText}>
                          {d.rssi !== null ? `${d.rssi} dBm` : '信号未知'}
                        </Text>
                      </View>
                    </View>
                    {busy ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <View style={styles.connectBtn}>
                        <Text variant="caption" weight="600" color="accent">
                          连接
                        </Text>
                      </View>
                    )}
                  </Pressable>
                </FadeUp>
              );
            })}

            {phase === 'empty' ? (
              <Button label="重新扫描" variant="secondary" onPress={() => void startScan()} full />
            ) : null}
            {(phase === 'scanning' || phase === 'found') && devices.length ? (
              <Button label="重新扫描" variant="ghost" size="small" onPress={() => void startScan()} />
            ) : null}
          </View>
        ) : null}

        {phase === 'connected' ? (
          <FadeUp style={styles.done}>
            <Button label="进入跑有引力" onPress={onDone} full />
            <Text variant="label" color="muted2" align="center" style={styles.doneHint}>
              装表盘时如果登录态过期，会再让你登录一次 COROS。
            </Text>
          </FadeUp>
        ) : (
          <Pressable onPress={onDone} scaleTo={0.98} style={styles.skip} accessibilityLabel="先逛逛，稍后连接">
            <Text variant="caption" color="muted">
              先逛逛，稍后连接
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}

function Signal({rssi}: {rssi: number | null}) {
  const level = rssi === null ? 0 : rssi > -60 ? 4 : rssi > -72 ? 3 : rssi > -84 ? 2 : 1;
  return (
    <View style={styles.signal}>
      {[0, 1, 2, 3].map(i => (
        <View
          key={i}
          style={[styles.signalBar, {height: 4 + i * 3}, i < level ? styles.signalOn : null]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    height: 52,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  step: {backgroundColor: colors.panel2, borderRadius: radius.pill, paddingHorizontal: space.m, paddingVertical: 4},
  body: {paddingHorizontal: space.screenPadding, paddingTop: space.m},
  title: {marginTop: space.m},
  subtitle: {marginTop: space.s, paddingHorizontal: space.l, lineHeight: 20},
  radar: {alignItems: 'center', marginTop: space.s, marginBottom: space.s},
  status: {minHeight: 52, alignItems: 'center', justifyContent: 'center'},
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    padding: space.m,
    gap: space.s,
  },
  noticeText: {flex: 1},
  connectedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.pill,
    paddingHorizontal: space.l,
    paddingVertical: space.s,
    borderWidth: 1,
    borderColor: colors.line2,
    ...shadow.sm,
  },
  dot: {width: 8, height: 8, borderRadius: 4, backgroundColor: colors.ok, marginRight: space.s},
  pillMeta: {marginLeft: space.s},
  error: {marginTop: space.xs},
  list: {marginTop: space.s},
  skeletonGap: {marginTop: space.s},
  device: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.m,
    marginBottom: space.s,
  },
  deviceIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.panel2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceMeta: {flex: 1, marginLeft: space.m},
  nameRow: {flexDirection: 'row', alignItems: 'center'},
  lastBadge: {
    marginLeft: space.s,
    backgroundColor: colors.panel2,
    borderRadius: radius.pill,
    paddingHorizontal: space.s,
    paddingVertical: 1,
  },
  signalRow: {flexDirection: 'row', alignItems: 'center', marginTop: 3},
  signal: {flexDirection: 'row', alignItems: 'flex-end', gap: 2},
  signalBar: {width: 3, borderRadius: 1, backgroundColor: colors.panel3},
  signalOn: {backgroundColor: colors.accent},
  signalText: {marginLeft: space.s},
  connectBtn: {
    paddingHorizontal: space.l,
    paddingVertical: space.s,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  done: {marginTop: space.m},
  doneHint: {marginTop: space.s},
  skip: {alignItems: 'center', paddingVertical: space.l},
});
