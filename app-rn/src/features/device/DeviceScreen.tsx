import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Linking, Modal, ScrollView, StyleSheet, View} from 'react-native';
import Animated, {useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {dur, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {useToast} from '../../ui/Toast';
import {WatchIcon} from '../../ui/WatchIcon';
import {type ScannedDevice} from '../../ble/transport';
import {bleSession} from '../../ble/session';
import {requestBlePermissions} from '../../ble/permissions';
import {scannedLabelOf} from '../../ble/scanMatch';
import {files} from '../../data/local/files';
import type {RootStackParamList} from '../../app/navigation/types';

/**
 * 设备页（站长 2026-12-09 重做）：
 *   · 只做三件事：显示连接状态、如实列出「手表上现在有哪些表盘」、显示设备基本信息；
 *   · 不放账号卡片、不放电量统计、不放「安装表盘」入口 —— 安装是在作品详情页发起；
 *   · 扫描只展示 COROS 手表（其他蓝牙设备不出现在列表里）。
 */
export function DeviceScreen({asTab = false}: {asTab?: boolean}) {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Device'>>();
  const designId = route.params?.designId;
  const toast = useToast();
  const transport = bleSession.transport;
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScanTap = useRef(0);

  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<ScannedDevice[]>([]);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [connectedName, setConnectedName] = useState<string | null>(bleSession.connected?.name ?? null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [scanVisible, setScanVisible] = useState(false);
  /* 默认列出**全部**蓝牙设备：COROS 排最前。只显示 COROS 会导致
     「广播里没有名字/服务 UUID 时一台都看不见」（站长 2026-12-09 真机反馈）。 */
  const [showAll, setShowAll] = useState(true);
  const [seenCount, setSeenCount] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [installStage, setInstallStage] = useState('');
  const [installPct, setInstallPct] = useState(0);
  const [installSlot, setInstallSlot] = useState<number | null>(null);
  const [installError, setInstallError] = useState('');

  const hasWatch = Boolean(connectedName);

  useEffect(() => {
    return () => {
      transport.stopScan();
      if (scanTimer.current) clearTimeout(scanTimer.current);
    };
  }, [transport]);

  const startScan = async () => {
    // 连点「重新扫描」会把原生扫描反复重启；500ms 内只放行一次。
    if (Date.now() - lastScanTap.current < 500) return;
    lastScanTap.current = Date.now();
    try {
      const ok = await requestBlePermissions();
      setPermissionDenied(!ok);
      if (!ok) return;
      /* 手表连着的时候不会广播（原生 App 也是先断开再扫）。 */
      if (bleSession.connected) {
        await bleSession.disconnect().catch(() => {});
        setConnectedName(null);
      }
      transport.stopScan();
      setDevices([]);
      setSeenCount(0);
      setScanning(true);
      transport.scan(
        d => {
          /* 全部都收：COROS 只是打标 + 置顶，绝不因为识别失败就把设备丢掉。 */
          setSeenCount(n => n + 1);
          setDevices(prev => {
            if (prev.some(x => x.id === d.id)) return prev;
            return [...prev, d];
          });
        },
        msg => {
          toast.show(`扫描失败：${msg}`, 'err');
          setScanning(false);
        },
      );
      if (scanTimer.current) clearTimeout(scanTimer.current);
      scanTimer.current = setTimeout(() => {
        transport.stopScan();
        setScanning(false);
        scanTimer.current = null;
      }, 12000);
    } catch (e) {
      transport.stopScan();
      setScanning(false);
      toast.show(e instanceof Error ? `扫描失败：${e.message}` : '扫描失败（请确认蓝牙已打开）', 'err');
    }
  };

  useEffect(() => {
    return bleSession.subscribe(() => {
      setConnectedName(bleSession.connected?.name ?? null);
    });
  }, []);

  const loadSlots = useCallback(async () => {
    if (!bleSession.connected) return;
    setSlotsLoading(true);
    setSlotsError('');
    try {
      setSlots(await transport.readSlots());
    } catch (e) {
      setSlotsError(e instanceof Error ? e.message : '读不到手表上的表盘');
    } finally {
      setSlotsLoading(false);
    }
  }, [transport]);

  useFocusEffect(
    useCallback(() => {
      if (bleSession.connected) void loadSlots();
    }, [loadSlots]),
  );

  const startInstall = useCallback(async () => {
    if (!designId || installing) return;
    setInstalling(true);
    setInstallError('');
    setInstallSlot(null);
    setInstallPct(0);
    setInstallStage('准备中…');
    try {
      const bin = await files.readPackage(designId);
      if (!bin) throw new Error('安装包不在了，请回详情页重新下载');
      const result = await transport.syncWatchface(bin, {
        onPhase: setInstallStage,
        onProgress: (sent, total) => setInstallPct(Math.min(100, Math.round((sent / total) * 100))),
      });
      setInstallPct(100);
      setInstallStage('安装完成');
      setInstallSlot(result.slot + 1);
      await loadSlots();
    } catch (e) {
      setInstallError(e instanceof Error ? e.message : '安装失败');
    } finally {
      setInstalling(false);
    }
  }, [designId, installing, transport, loadSlots]);

  /* 从详情页点「安装到手表」进来：连上了就直接开始，不再让用户点第二次。 */
  const installStarted = useRef(false);
  useEffect(() => {
    if (!designId || !connectedName || installStarted.current) return;
    installStarted.current = true;
    void startInstall();
  }, [designId, connectedName, startInstall]);

  const connect = async (device: ScannedDevice) => {
    setConnectingId(device.id);
    try {
      const info = await bleSession.connect(device.id, device.name);
      setConnectedName(info.name);
      setScanVisible(false);
      transport.stopScan();
      setScanning(false);
      void loadSlots();
    } catch (e) {
      toast.show(e instanceof Error ? `连接失败：${e.message}` : '连接失败', 'err');
    } finally {
      setConnectingId(null);
    }
  };

  const occupied = (slots || []).filter(id => (id >>> 0) !== 0xffffffff).length;
  const corosCount = devices.filter(d => d.coros).length;
  const listed = (showAll ? devices : devices.filter(d => d.coros))
    .slice()
    .sort((a, b) => Number(Boolean(b.coros)) - Number(Boolean(a.coros)) || (b.rssi ?? -999) - (a.rssi ?? -999));

  return (
    <Animated.View style={[styles.root, {paddingTop: insets.top + 8}]}>
      <View style={styles.header}>
        {asTab ? (
          <View style={styles.backBtn} />
        ) : (
          <Pressable
            onPress={() => (nav.canGoBack() ? nav.goBack() : nav.navigate('Tabs', {screen: 'Profile'}))}
            accessibilityLabel="返回"
            scaleTo={0.9}
            style={styles.backBtn}>
            <Icon name="back" size={20} color="text" />
          </Pressable>
        )}
        <Text variant="headline" weight="700">
          设备
        </Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView contentContainerStyle={{paddingBottom: insets.bottom + 40}} showsVerticalScrollIndicator={false}>
        {/* 连接状态：唯一的大卡，不放账号、不放电量统计。 */}
        <View style={styles.heroCard}>
          <View style={[styles.watchIcon, hasWatch ? styles.watchIconOn : null]}>
            <WatchIcon size={48} color={hasWatch ? colors.accent : colors.muted2} />
          </View>
          <Text variant="headline" weight="700" style={styles.watchName}>
            {hasWatch ? bleSession.connected?.target?.label || connectedName : '还没有连接手表'}
          </Text>
          {hasWatch ? (
            <View style={styles.statusRow}>
              <Icon name="check" size={15} color="ok" strokeWidth={2.4} />
              <Text variant="caption" color="text" weight="600">
                已连接
              </Text>
              {bleSession.connected?.info?.modelNumber ? (
                <Text variant="label" color="muted2" numberOfLines={1}>
                  {bleSession.connected.info.modelNumber}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text variant="caption" color="muted" align="center" style={styles.pairHint}>
              打开手表蓝牙，放在手机旁边。
            </Text>
          )}

          {hasWatch ? (
            <View style={styles.heroActions}>
              <View style={styles.heroBtn}>
                <Button
                  label={scanning ? '正在扫描…' : '重新扫描'}
                  loading={scanning}
                  full
                  onPress={() => {
                    setScanVisible(true);
                    void startScan();
                  }}
                />
              </View>
              <Button
                label="断开"
                variant="ghost"
                onPress={async () => {
                  await bleSession.disconnect();
                  setConnectedName(null);
                  setSlots(null);
                }}
              />
            </View>
          ) : (
            <View style={styles.heroActionsCentered}>
              <Button
                label={scanning ? '正在扫描…' : '扫描附近手表'}
                loading={scanning}
                onPress={() => {
                  setScanVisible(true);
                  void startScan();
                }}
              />
            </View>
          )}
        </View>

        {/* 只有从详情页「安装到手表」进来时才出现；平时设备页没有安装入口。 */}
        {designId ? (
          <View style={styles.card}>
            <View style={styles.cardHead}>
              <Icon name="download" size={17} color="accent" />
              <Text variant="secondary" weight="700" style={styles.cardTitle}>
                安装到手表
              </Text>
              {installSlot ? (
                <Text variant="label" color="ok">
                  已完成
                </Text>
              ) : null}
            </View>
            {installError ? (
              <>
                <Text variant="caption" color="err" style={styles.cardHint}>
                  {installError}
                </Text>
                <Button label="重试" size="small" onPress={() => void startInstall()} style={styles.retryBtn} />
              </>
            ) : installSlot ? (
              <Text variant="caption" color="muted" style={styles.cardHint}>
                已装到第 {installSlot} 个位置，可在上面「手表上的表盘」里核对。
              </Text>
            ) : (
              <>
                <Text variant="caption" color="muted" style={styles.cardHint}>
                  {installStage || '准备中…'}
                </Text>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, {width: `${Math.max(3, installPct)}%`}]} />
                </View>
                <Text variant="label" color="muted2" style={styles.cardHint}>
                  {installPct}%
                </Text>
              </>
            )}
          </View>
        ) : null}

        {/* 手表上的表盘：如实列出 10 个位置。 */}
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Icon name="dial" size={17} color="accent" />
            <Text variant="secondary" weight="700" style={styles.cardTitle}>
              手表上的表盘
            </Text>
            <Button
              label={slotsLoading ? '刷新中…' : '刷新'}
              variant="ghost"
              size="small"
              onPress={() => void loadSlots()}
            />
          </View>

          {!hasWatch ? (
            <Text variant="caption" color="muted2" style={styles.cardHint}>
              连接手表后，这里会显示它现在装了哪些表盘。
            </Text>
          ) : slotsError ? (
            <Text variant="caption" color="err" style={styles.cardHint}>
              {slotsError}
            </Text>
          ) : slots ? (
            <>
              <Text variant="label" color="muted2" style={styles.cardHint}>
                已使用 {occupied} / {slots.length} 个位置
              </Text>
              <View style={styles.slotList}>
                {slots.map((id, i) => {
                  const empty = (id >>> 0) === 0xffffffff;
                  return (
                    <View key={i} style={styles.slotRow}>
                      <View style={[styles.slotNum, empty ? styles.slotNumEmpty : styles.slotNumOn]}>
                        <Text variant="label" weight="700" color={empty ? 'muted2' : 'onAccent'}>
                          {i + 1}
                        </Text>
                      </View>
                      <Text variant="caption" weight="600" color={empty ? 'muted2' : 'text'} style={styles.slotName}>
                        {empty ? '空位置' : 'faceId 0x' + (id >>> 0).toString(16).padStart(8, '0')}
                      </Text>
                      <Text variant="label" color="muted2">
                        {empty ? '可安装' : '已占用'}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </>
          ) : (
            <Text variant="caption" color="muted2" style={styles.cardHint}>
              {slotsLoading ? '正在读取…' : '点「刷新」读取手表上的表盘。'}
            </Text>
          )}
        </View>

        {/* 基本信息：只列能确认的字段，认不出就写认不出。 */}
        {hasWatch ? (
          <View style={styles.card}>
            <View style={styles.cardHead}>
              <Icon name="info" size={17} color="accent" />
              <Text variant="secondary" weight="700" style={styles.cardTitle}>
                设备信息
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">机型</Text>
              <Text variant="caption" weight="600">
                {bleSession.connected?.target ? bleSession.connected.target.label : '认不出（不猜）'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">型号串</Text>
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                {bleSession.connected?.info?.modelNumber || '—'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">固件</Text>
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                {bleSession.connected?.info?.firmwareRevision || '—'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">软件</Text>
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                {bleSession.connected?.info?.softwareRevision || '—'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">识别方式</Text>
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                {bleSession.connected?.resolvedBy || '未识别'}
              </Text>
            </View>
          </View>
        ) : null}

        {permissionDenied ? (
          <View style={styles.permBox}>
            <Text variant="caption" color="err">
              没有蓝牙权限，无法扫描手表。请在系统设置里允许「附近设备」权限。
            </Text>
            <Button label="去设置" variant="secondary" size="small" onPress={() => void Linking.openSettings()} />
          </View>
        ) : null}
      </ScrollView>

      {/* 扫描：只列 COROS 手表。 */}
      <Modal visible={scanVisible} transparent animationType="fade" onRequestClose={closeScan}>
        <View style={styles.scanMask}>
          <View style={[styles.scanSheet, {paddingBottom: insets.bottom + space.l}]}>
            <View style={styles.scanTop}>
              <Text variant="headline" weight="700">
                附近的蓝牙设备
              </Text>
              <Button label="取消" variant="ghost" size="small" onPress={closeScan} />
            </View>
            <View style={styles.radar}>
              <ScanPulse delay={0} />
              <ScanPulse delay={700} />
              <View style={styles.radarCore}>
                <Icon name="bluetooth" size={30} color="accent" />
              </View>
            </View>
            <Text variant="caption" color="muted" align="center" style={styles.scanHint}>
              {scanning
                ? `正在扫描… 已发现 ${seenCount} 台（高驰 ${corosCount} 台）`
                : '高驰手表排在最前；识别不出来时也可以点「显示全部设备」。手表需打开「系统 → 配对手表」。'}
            </Text>
            <View style={styles.scanFilterRow}>
              <Pressable onPress={() => setShowAll(false)} style={[styles.scanChip, !showAll && styles.scanChipOn]}>
                <Text variant="caption" weight={!showAll ? '700' : '600'} color={!showAll ? 'accent' : 'muted'}>
                  只看高驰（{corosCount}）
                </Text>
              </Pressable>
              <Pressable onPress={() => setShowAll(true)} style={[styles.scanChip, showAll && styles.scanChipOn]}>
                <Text variant="caption" weight={showAll ? '700' : '600'} color={showAll ? 'accent' : 'muted'}>
                  显示全部（{devices.length}）
                </Text>
              </Pressable>
            </View>
            <Text variant="label" color="muted2" align="center" style={styles.scanLoginNote}>
              扫描不需要登录高驰账号；只有「安装表盘」时才用账号做绑定认证。
            </Text>
            <View style={styles.scanList}>
              {listed.map(d => (
                <Pressable key={d.id} scaleTo={0.98} onPress={() => void connect(d)} style={styles.scanRow}>
                  <View style={styles.scanDeviceIcon}>
                    <WatchIcon size={24} color={colors.cocoa} />
                  </View>
                  <View style={styles.linkMeta}>
                    <Text variant="caption" weight="700" numberOfLines={1} style={styles.scanName}>
                      {scannedLabelOf(d.id, d.name)}
                    </Text>
                    <Text variant="label" color="muted2">
                      {d.rssi !== null ? d.rssi + ' dBm' : '信号未知'}
                    </Text>
                  </View>
                  <Button
                    label={connectingId === d.id ? '连接中…' : '连接'}
                    variant="secondary"
                    size="small"
                    loading={connectingId === d.id}
                    onPress={() => void connect(d)}
                  />
                </Pressable>
              ))}
              {!listed.length ? (
                <Text variant="caption" color="muted2" align="center" style={styles.scanHint}>
                  {scanning
                    ? '正在扫描…'
                    : seenCount === 0
                      ? '一台蓝牙设备都没扫到：确认手机蓝牙已开、系统「位置信息」已开；手表不要连着官方 COROS App。'
                      : `扫到 ${seenCount} 台，但没有识别出高驰：点上面的「显示全部」按名字（如 COROS PACE 4）手选。`}
                </Text>
              ) : null}
              {!scanning ? (
                <Button label="重新扫描" variant="secondary" full onPress={() => void startScan()} style={styles.rescan} />
              ) : null}
            </View>
          </View>
        </View>
      </Modal>
    </Animated.View>
  );

  function closeScan() {
    transport.stopScan();
    setScanning(false);
    setScanVisible(false);
  }
}

function ScanPulse({delay}: {delay: number}) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = 0;
    p.value = withDelay(delay, withRepeat(withTiming(1, {duration: motionMs(1800)}), -1, false));
  }, [delay, p]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.5 * (1 - p.value),
    transform: [{scale: 0.45 + p.value * 1.1}],
  }));
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {
    height: 52,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backBtn: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  heroCard: {
    marginHorizontal: space.screenPadding,
    marginTop: space.s,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.l,
    alignItems: 'center',
  },
  watchIcon: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
    marginTop: space.s,
  },
  watchIconOn: {backgroundColor: colors.accentSoft},
  watchName: {marginTop: space.m, textAlign: 'center'},
  statusRow: {flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: space.xs},
  pairHint: {marginTop: space.s, paddingHorizontal: space.l},
  heroActions: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.l, alignSelf: 'stretch'},
  heroActionsCentered: {alignItems: 'center', marginTop: space.l},
  heroBtn: {flex: 1},
  card: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.l,
  },
  cardHead: {flexDirection: 'row', alignItems: 'center', gap: space.s},
  cardTitle: {flex: 1},
  cardHint: {marginTop: space.s},
  retryBtn: {marginTop: space.m, alignSelf: 'flex-start'},
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.panel2,
    overflow: 'hidden',
    marginTop: space.s,
  },
  progressFill: {height: 6, borderRadius: 3, backgroundColor: colors.accent},
  slotList: {marginTop: space.s},
  slotRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 7, gap: space.m},
  slotNum: {width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center'},
  slotNumOn: {backgroundColor: colors.accent},
  slotNumEmpty: {backgroundColor: colors.panel2},
  slotName: {flex: 1},
  kvRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, gap: space.m},
  kvValue: {flex: 1, textAlign: 'right'},
  permBox: {
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    backgroundColor: colors.panel2,
    borderRadius: radius.lg,
    padding: space.m,
    gap: space.s,
  },
  scanMask: {flex: 1, backgroundColor: 'rgba(20,14,10,0.42)', justifyContent: 'flex-end'},
  scanSheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: space.xl,
    paddingTop: space.l,
  },
  scanTop: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  radar: {height: 140, alignItems: 'center', justifyContent: 'center', marginTop: space.s},
  radarCore: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulse: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  scanHint: {marginTop: space.s},
  scanFilterRow: {flexDirection: 'row', gap: 8, justifyContent: 'center', paddingBottom: 6},
  scanLoginNote: {paddingBottom: 8},
  scanChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  scanChipOn: {backgroundColor: colors.accentPill},
  scanList: {marginTop: space.m, maxHeight: 320},
  scanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.m,
    marginBottom: space.s,
    gap: space.m,
  },
  scanDeviceIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkMeta: {flex: 1, minWidth: 0},
  scanName: {},
  rescan: {marginTop: space.s},
});
