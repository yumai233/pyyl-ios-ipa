import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Image, Linking, Modal, ScrollView, StyleSheet, View} from 'react-native';
import Animated, {FadeIn, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {listKnownDevices, rememberDevice, type KnownDevice} from '../../ble/knownDevices';
import {Pressable} from '../../ui/Pressable';
import {useToast} from '../../ui/Toast';
import {WatchIcon} from '../../ui/WatchIcon';
import {Confetti} from '../onboarding/Confetti';
import Svg, {Circle} from 'react-native-svg';
import {type ScannedDevice} from '../../ble/transport';
import {bleSession} from '../../ble/session';
import {requestBlePermissions} from '../../ble/permissions';
import {scannedLabelOf} from '../../ble/scanMatch';
import {files} from '../../data/local/files';
import {accountCall, accountGetDataUrl} from '../../web/account/client';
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
  const [known, setKnown] = useState<KnownDevice[]>([]);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [connectedName, setConnectedName] = useState<string | null>(bleSession.connected?.name ?? null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [slotsUnknown, setSlotsUnknown] = useState(false);
  /* 槽位名/预览图来自 COROS 账号目录（BLE 只回 faceId）。 */
  const [slotMeta, setSlotMeta] = useState<Record<number, {name: string | null; previewUrl: string | null}>>({});
  const [slotPreview, setSlotPreview] = useState<Record<number, string>>({});
  const [slotMetaNote, setSlotMetaNote] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [confetti, setConfetti] = useState(false);
  const [scanVisible, setScanVisible] = useState(false);
  /* 默认列出**全部**蓝牙设备：COROS 排最前。只显示 COROS 会导致
     「广播里没有名字/服务 UUID 时一台都看不见」（站长 2026-12-09 真机反馈）。 */
  const [showAll, setShowAll] = useState(false);
  const [scanElapsed, setScanElapsed] = useState(false);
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
    setScanning(true);
    setDevices([]);
    setSeenCount(0);
    try {
      const ok = await requestBlePermissions();
      setPermissionDenied(!ok);
      if (!ok) { setScanning(false); return; }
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
    void listKnownDevices().then(setKnown);
    return bleSession.subscribe(() => {
      setConnectedName(bleSession.connected?.name ?? null);
    });
  }, []);

  const loadSlotFaces = useCallback(async (ids: number[]) => {
    const wanted = ids.filter(id => id > 0 && (id >>> 0) !== 0xffffffff);
    if (!wanted.length) {
      setSlotMeta({});
      setSlotPreview({});
      return;
    }
    const model = bleSession.connected?.target?.id || 'pace-4';
    const res = await accountCall(
      'GET',
      `/api/editor/slot-faces?model=${encodeURIComponent(model)}&ids=${wanted.join(',')}`,
    ).catch(() => null);
    if (!res || res.status !== 200 || res.body?.ok !== true) {
      setSlotMetaNote(res?.body?.needCorosLogin ? '绑定高驰账号后，这里会显示表盘名和预览图。' : '');
      return;
    }
    setSlotMetaNote('');
    const items = Array.isArray(res.body.items) ? (res.body.items as Record<string, unknown>[]) : [];
    const meta: Record<number, {name: string | null; previewUrl: string | null}> = {};
    for (const it of items) {
      const faceId = Number(it.faceId);
      if (!Number.isFinite(faceId)) continue;
      meta[faceId] = {
        name: it.name ? String(it.name) : null,
        previewUrl: it.previewUrl ? String(it.previewUrl) : null,
      };
    }
    setSlotMeta(meta);
    const withPreview = items.filter(it => it.previewUrl);
    const pairs = await Promise.all(
      withPreview.map(async it => {
        const id = Number(it.faceId);
        const data = await accountGetDataUrl(String(it.previewUrl));
        return [id, data] as const;
      }),
    );
    const previews: Record<number, string> = {};
    for (const [id, data] of pairs) if (data) previews[id] = data;
    setSlotPreview(previews);
  }, []);

  const loadSlots = useCallback(async () => {
    if (!bleSession.connected) return;
    setSlotsLoading(true);
    setSlotsError('');
    try {
      const ids = await transport.readSlots();
      setSlots(ids);
      setSlotsUnknown(false);
      setSlotsError('');
      void loadSlotFaces(ids);
    } catch (e) {
      /* 读不到时至少按默认 10 个位置显示，不能让整块空白。 */
      setSlots(Array.from({length: 10}, () => 0xffffffff));
      setSlotsUnknown(true);
      setSlotMeta({});
      setSlotPreview({});
      setSlotsError(e instanceof Error ? e.message : '读不到手表上的表盘');
    } finally {
      setSlotsLoading(false);
    }
  }, [loadSlotFaces, transport]);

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
      setConfetti(true);
      setTimeout(() => setConfetti(false), 1600);
      setScanVisible(false);
      transport.stopScan();
      setScanning(false);
      /* 记住这只表：下次退出再进来可以直接连，不用先扫描（手表连着手机时扫描也扫不到）。 */
      void rememberDevice(device.id, info.name || device.name).then(setKnown);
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

      <ScrollView contentContainerStyle={{paddingBottom: insets.bottom + 100}} showsVerticalScrollIndicator={false}>
        {/* 连接状态：唯一的大卡，不放账号、不放电量统计。 */}
        <View style={styles.heroCard}>
          <Pressable onPress={() => setMenuOpen(true)} containerStyle={styles.cardMenuBtn} accessibilityLabel={menuOpen ? '关闭更多操作' : '更多操作'}>
            <Icon name={menuOpen ? 'close' : 'more'} size={18} color={colors.muted} />
          </Pressable>
          <View style={styles.watchRing}>
            <Svg width={104} height={104} style={StyleSheet.absoluteFill}>
              <Circle cx={52} cy={52} r={46} stroke={colors.panel2} strokeWidth={5} fill="none" />
              {hasWatch ? (
                <Circle
                  cx={52}
                  cy={52}
                  r={46}
                  stroke={
                    bleSession.connected?.battery == null
                      ? colors.muted2
                      : bleSession.connected.battery <= 15
                        ? colors.err
                        : bleSession.connected.battery <= 35
                          ? colors.warn
                          : colors.ok
                  }
                  strokeWidth={5}
                  fill="none"
                  strokeLinecap="round"
                  strokeDasharray={`${2 * Math.PI * 46}`}
                  strokeDashoffset={`${2 * Math.PI * 46 * (1 - Math.min(100, Math.max(0, bleSession.connected?.battery ?? 0)) / 100)}`}
                  transform="rotate(-90 52 52)"
                />
              ) : null}
            </Svg>
            <View style={[styles.watchIcon, hasWatch ? styles.watchIconOn : null]}>
              {/* 表冠在右，图形重心比外框右偏约 2px；补偿后电量环看起来才是同心的。 */}
              <View style={{transform: [{translateX: -2}]}}>
                <WatchIcon size={44} color={hasWatch ? colors.accent : colors.muted2} />
              </View>
            </View>
          </View>
          {confetti ? (
            <View pointerEvents="none" style={styles.confettiWrap}>
              <Confetti size={230} />
            </View>
          ) : null}
          <Text variant="headline" weight="700" style={styles.watchName}>
            {hasWatch ? bleSession.connected?.target?.label || connectedName : '还没有连接手表'}
          </Text>
          {hasWatch ? (
            <View style={styles.statusRow}>
              <Icon name="check" size={15} color="ok" strokeWidth={2.4} />
              <Text variant="caption" color="text" weight="600">
                已连接
              </Text>

            </View>
          ) : (
            <>
              <Text variant="caption" color="muted" align="center" style={styles.pairHint}>
                打开手表蓝牙，放在手机旁边。
              </Text>
              <Button
                label={scanning ? '正在扫描…' : '扫描附近的高驰手表'}
                full
                style={{marginTop: space.m}}
                disabled={scanning}
                onPress={() => { setScanVisible(true); void startScan(); }}
              />
            </>
          )}

          {hasWatch ? (
            <Text variant="label" color="muted2" style={styles.batteryLabel}>
              电量 {bleSession.connected?.battery == null ? '未知' : `${bleSession.connected.battery}%`}
            </Text>
          ) : null}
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
                <View style={styles.installProgressRow}>
                  <View style={styles.installBarTrack}>
                    <View style={[styles.installBarFill, {width: `${installPct}%`}]} />
                  </View>
                  <Text variant="caption" color="muted" style={styles.installStage}>
                    {installPct}% · {installStage || '准备中…'}
                  </Text>
                </View>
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
          </View>

          {!hasWatch ? (
            <Text variant="caption" color="muted2" style={styles.cardHint}>
              连接手表后，这里会显示它现在装了哪些表盘。
            </Text>
          ) : (
            <>
              {slotMetaNote ? (
                <Text variant="label" color="muted2" style={styles.cardHint}>
                  {slotMetaNote}
                </Text>
              ) : null}
              <View style={styles.slotGrid}>
              {(slots ?? Array.from({length: 10}, () => 0xffffffff)).map((id, i) => {
                const unknown = slotsUnknown || !slots;
                const empty = !unknown && (id >>> 0) === 0xffffffff;
                const meta = unknown || empty ? null : slotMeta[id];
                const preview = unknown || empty ? '' : slotPreview[id];
                return (
                  <View key={i} style={styles.slotTile}>
                    <View style={[styles.slotThumb, !empty && styles.slotThumbOn]}>
                      {preview ? (
                        <Image source={{uri: preview}} style={styles.slotImage} resizeMode="cover" />
                      ) : (
                        <WatchIcon size={26} color={empty ? colors.muted2 : colors.accent} />
                      )}
                    </View>
                    <Text variant="label" align="center" numberOfLines={1} color={empty ? 'muted2' : 'text'}>
                      {unknown ? `位置 ${i + 1}` : empty ? '空位置' : meta?.name || `表盘 ${i + 1}`}
                    </Text>
                  </View>
                );
              })}
              </View>
            </>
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
              <Text variant="label" color="muted2">电量</Text>
              <Text variant="caption" weight="600">
                {bleSession.connected?.battery == null ? '读不到' : `${bleSession.connected.battery}%`}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">设备地址</Text>
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                {bleSession.connected?.id || '—'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">连接时间</Text>
              <Text variant="caption" weight="600">
                {bleSession.connected?.connectedAt
                  ? new Date(bleSession.connected.connectedAt).toLocaleTimeString()
                  : '—'}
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
      <Modal transparent visible={menuOpen} animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <View style={styles.menuStage}>
          <Pressable containerStyle={StyleSheet.absoluteFill} onPress={() => setMenuOpen(false)} />
          <Animated.View entering={FadeIn.duration(160)} style={styles.menuCard}>
            <View style={styles.menuActions}>
              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  setScanVisible(true);
                  void startScan();
                }}
                style={styles.menuAction}>
                <View style={styles.menuActionIcon}><Icon name="refresh" size={18} color="text" /></View>
                <Text variant="label" weight="600">扫描附近设备</Text>
              </Pressable>
              {hasWatch ? (
                <Pressable
                  onPress={async () => {
                    setMenuOpen(false);
                    await bleSession.disconnect();
                    setConnectedName(null);
                    setSlots(null);
                    setSlotsUnknown(false);
                    setSlotMeta({});
                    setSlotPreview({});
                  }}
                  style={styles.menuAction}>
                  <View style={[styles.menuActionIcon, styles.menuActionDanger]}><Icon name="bluetooth" size={18} color="err" /></View>
                  <Text variant="label" weight="600" color="err">断开连接</Text>
                </Pressable>
              ) : null}
            </View>
          </Animated.View>
        </View>
      </Modal>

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
              {scanning ? `正在扫描…（${corosCount} 台高驰）` : '请打开手表「系统 → 配对手表」'}
            </Text>
            {known.length ? (
              <View style={styles.knownBox}>
                <Text variant="label" color="muted2">
                  连接过的手表（不用扫描，直接连）
                </Text>
                {known.slice(0, 3).map(k => {
                  const busy = connectingId === k.id;
                  return (
                    <Pressable
                      key={k.id}
                      scaleTo={0.98}
                      onPress={() => void connect({id: k.id, name: k.name, coros: true, rssi: null} as unknown as ScannedDevice)}
                      style={styles.scanRow}>
                      <View style={styles.scanDeviceIcon}>
                        <WatchIcon size={22} />
                      </View>
                      <View style={{flex: 1}}>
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
            <View style={styles.scanFilterRow}>
              <Pressable onPress={() => setShowAll(false)} style={[styles.scanChip, !showAll && styles.scanChipOn]}>
                <Text variant="caption" weight={!showAll ? '700' : '600'} color={!showAll ? 'accent' : 'muted'}>
                  只看高驰（{corosCount}）
                </Text>
              </Pressable>
              {scanElapsed && devices.length > 0 ? (
                <Pressable onPress={() => setShowAll(true)} style={[styles.scanChip, showAll && styles.scanChipOn]}>
                  <Text variant="caption" weight={showAll ? '700' : '600'} color={showAll ? 'accent' : 'muted'}>
                    显示全部（{devices.length}）
                  </Text>
                </Pressable>
              ) : null}
            </View>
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
                      ? scanElapsed
                        ? '10 秒内没有扫到任何设备：可能是「附近设备/定位」权限没开，或官方 COROS App 正占用蓝牙。请到系统设置检查权限后重试。'
                        : '正在扫描…'
                      : '没识别到高驰，可以等 10 秒后点「显示全部设备」手动找。'}
                </Text>
              ) : null}
              {!scanning && scanElapsed && !showAll && seenCount > 0 ? (
                <Button
                  label={`显示全部设备（${devices.length}）`}
                  variant="ghost"
                  full
                  onPress={() => setShowAll(true)}
                />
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
  watchRing: {width: 104, height: 104, alignItems: 'center', justifyContent: 'center'},
  confettiWrap: {position: 'absolute', top: -20, left: 0, right: 0, alignItems: 'center', zIndex: 2},
  batteryLabel: {marginTop: space.s},
  cardMenuBtn: {position: 'absolute', top: 12, right: 12, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', zIndex: 3},
  menuStage: {flex: 1, backgroundColor: 'rgba(23,19,17,0.16)'},
  menuCard: {position: 'absolute', top: 70, right: 12, backgroundColor: colors.surface, borderRadius: 18, padding: 8, ...shadow.card},
  menuActions: {flexDirection: 'row', gap: 6},
  menuAction: {alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 8},
  menuActionIcon: {width: 38, height: 38, borderRadius: 19, backgroundColor: colors.panel2, alignItems: 'center', justifyContent: 'center'},
  menuActionDanger: {backgroundColor: '#FBE9E5'},
  menuRow: {paddingHorizontal: 16, paddingVertical: 12},
  menuRowInner: {flexDirection: 'row', alignItems: 'center', gap: 10},
  watchIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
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
  installProgressRow: {flexDirection: 'row', alignItems: 'center', gap: space.m, marginTop: space.s},
  installBarTrack: {flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.panel2, overflow: 'hidden'},
  installBarFill: {height: 8, borderRadius: 4, backgroundColor: colors.accent},
  installStage: {flex: 1},
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.panel2,
    overflow: 'hidden',
    marginTop: space.s,
  },
  progressFill: {height: 6, borderRadius: 3, backgroundColor: colors.accent},
  slotGrid: {marginTop: space.s, flexDirection: 'row', flexWrap: 'wrap', rowGap: space.s},
  slotTile: {width: '20%', alignItems: 'center', gap: 4},
  slotThumb: {width: 46, height: 46, borderRadius: 23, backgroundColor: colors.panel2, alignItems: 'center', justifyContent: 'center'},
  slotThumbOn: {backgroundColor: colors.accentSoft},
  slotImage: {width: 46, height: 46, borderRadius: 23},
  slotRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 7, gap: space.s, width: '48%'},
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
  knownBox: {gap: 6, marginBottom: space.s},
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
