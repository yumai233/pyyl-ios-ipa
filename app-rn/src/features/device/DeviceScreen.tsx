import React, {useCallback, useEffect, useRef, useState} from 'react';
import {InteractionManager, Linking, Modal, ScrollView, StyleSheet, TextInput, View} from 'react-native';
import Animated, {FadeIn, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming} from 'react-native-reanimated';
import Svg, {Circle, Line} from 'react-native-svg';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {dur, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {EmptyState} from '../../ui/EmptyState';
import {Divider} from '../../ui/Divider';
import {Sheet} from '../../ui/Sheet';
import {useToast} from '../../ui/Toast';
import {type ScannedDevice, type InstallStage} from '../../ble/transport';
import {bleSession} from '../../ble/session';
import {requestBlePermissions} from '../../ble/permissions';
import {auth} from '../../ble/auth';
import {authenticateWatch} from '../../ble/authFlow';
import {files} from '../../data/local/files';
import {getDraft} from '../../data/local/drafts';
import {compile, assertWatchfaceBin} from '../../engine/bridge';
import {prepareDesignFonts} from '../../data/local/fonts';
import {kv} from '../../data/local/kv';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {Avatar} from '../../ui/Avatar';
import {recordBattery} from '../../ble/batteryHistory';
import type {RootStackParamList} from '../../app/navigation/types';

const STAGE_LABELS: {id: InstallStage; label: string}[] = [
  {id: 'prepare', label: '连接手表'},
  {id: 'compile', label: '准备安装包'},
  {id: 'auth', label: '账号确认'},
  {id: 'encode', label: '处理文件'},
  {id: 'slot', label: '选择位置'},
  {id: 'chunks', label: '发送到手表'},
  {id: 'verify', label: '确认完成'},
];

const STAGE_ORDER: InstallStage[] = ['prepare', 'compile', 'auth', 'encode', 'slot', 'chunks', 'verify'];

export function DeviceScreen({asTab = false}: {asTab?: boolean}) {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Device'>>();
  const toast = useToast();
  const {repo} = useDataSource();
  const account = useAccount();
  const transport = bleSession.transport;
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScanTap = useRef(0);

  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<ScannedDevice[]>([]);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [connectedName, setConnectedName] = useState<string | null>(bleSession.connected?.name ?? null);
  const [battery, setBattery] = useState<number | null>(bleSession.connected?.battery ?? null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [stage, setStage] = useState<InstallStage | null>(null);
  const [progress, setProgress] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const [loginVisible, setLoginVisible] = useState(false);
  const [corosAccount, setCorosAccount] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [loggedIn, setLoggedIn] = useState(auth.isLoggedIn());
  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [scanVisible, setScanVisible] = useState(false);
  const [slotsVisible, setSlotsVisible] = useState(false);

  const designId = route.params?.designId;

  // 离开页面只停扫描：连接要留给「装表」用，不能因为切 Tab 就断。
  useEffect(() => {
    return () => {
      transport.stopScan();
      if (scanTimer.current) clearTimeout(scanTimer.current);
    };
  }, [transport]);

  const askPermissions = useCallback(async (): Promise<boolean> => {
    const ok = await requestBlePermissions();
    setPermissionDenied(!ok);
    return ok;
  }, []);

  const startScan = async () => {
    // 连点「重新扫描」会把原生扫描反复重启；500ms 内只放行一次。
    if (Date.now() - lastScanTap.current < 500) return;
    lastScanTap.current = Date.now();
    try {
      const ok = await askPermissions();
      if (!ok) return;
      transport.stopScan();
      setDevices([]);
      setScanning(true);
      transport.scan(
        d => {
          setDevices(prev => {
            if (prev.some(x => x.id === d.id)) return prev;
            const next = [...prev, d];
            next.sort(
              (a, b) => Number(Boolean(b.coros)) - Number(Boolean(a.coros)) || (b.rssi ?? -999) - (a.rssi ?? -999),
            );
            return next;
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
      // 「重新扫描」闪退的根因：权限/蓝牙关闭/扫描已在跑时抛错没人接。
      transport.stopScan();
      setScanning(false);
      toast.show(e instanceof Error ? `扫描失败：${e.message}` : '扫描失败（请确认蓝牙已打开）', 'err');
    }
  };

  // 其他页面（引导页）连上后，这里同步显示
  useEffect(() => {
    return bleSession.subscribe(() => {
      const c = bleSession.connected;
      setConnectedName(c?.name ?? null);
      setBattery(c?.battery ?? null);
    });
  }, []);

  // 从详情/编辑器点「安装」进来：直接开始扫描，少一步点击
  useEffect(() => {
    if (asTab) return;
    if (bleSession.connected) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /* 等页面转场结束再弹权限/启动扫描：转场中申请权限是部分机型闪退的来源。 */
    const task = InteractionManager.runAfterInteractions(() => {
      timer = setTimeout(() => {
        void startScan();
      }, 700);
    });
    return () => {
      task.cancel();
      if (timer) clearTimeout(timer);
    };
    // startScan 只依赖稳定引用
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designId]);

  const connect = async (device: ScannedDevice) => {
    setConnectingId(device.id);
    try {
      const info = await bleSession.connect(device.id, device.name);
      setConnectedName(info.name);
      setBattery(info.battery);
      setScanVisible(false);
      transport.stopScan();
      setScanning(false);
      void recordBattery(info.id, info.battery);
      void loadSlots();
    } catch (e) {
      toast.show(e instanceof Error ? `连接失败：${e.message}` : '连接失败', 'err');
    } finally {
      setConnectingId(null);
    }
  };

  const loadSlots = useCallback(async () => {
    if (!bleSession.connected) return;
    setSlotsLoading(true);
    setSlotsError('');
    try {
      const list = await transport.readSlots();
      setSlots(list);
    } catch (e) {
      setSlotsError(e instanceof Error ? e.message : '读不到位置');
    } finally {
      setSlotsLoading(false);
    }
  }, [transport]);

  useFocusEffect(
    useCallback(() => {
      const c = bleSession.connected;
      if (c) {
        void loadSlots();
        void recordBattery(c.id, c.battery);
      }
    }, [loadSlots]),
  );

  const doLogin = async () => {
    setLoggingIn(true);
    try {
      const session = await auth.login(corosAccount, password);
      setLoggedIn(true);
      setPassword('');
      setLoginVisible(false);
      toast.show(`已登录 COROS（用户 ${session.userId}）· 只保存在内存`, 'ok');
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '登录失败', 'err');
    } finally {
      setLoggingIn(false);
    }
  };

  const install = async () => {
    if (!designId) {
      toast.show('先回详情页选一款表盘，再从这里安装', 'normal');
      return;
    }
    if (!auth.isLoggedIn()) {
      setLoginVisible(true);
      return;
    }
    const watch = bleSession.connected;
    if (!watch) {
      toast.show('还没有连接手表', 'err');
      return;
    }
    if (!watch.target) {
      toast.show('认不出这台手表的型号，重新连接一次再试', 'err');
      return;
    }
    setLog([]);
    setProgress(0);
    const addLog = (line: string) => setLog(prev => [...prev, line]);
    const target = watch.target;

    try {
      setStage('prepare');
      addLog(`手表：${watch.name} · 机型 ${target.label}`);
      if (!transport.isConnected) throw new Error('连接已断开，请重新连接手表');

      setStage('compile');
      let result: {bytes: Uint8Array; magic: string} | null = null;
      /* BIN 优先：编辑器已经编译好并缓存时，直接装这份 BIN，不再重新编译。 */
      if (route.params?.useSavedBin) {
        const savedTarget = await kv.get<string>(`package:target:${designId}`).catch(() => null);
        const saved = savedTarget === target.id ? await files.readPackage(designId).catch(() => null) : null;
        if (saved && saved.length) {
          try {
            const magic = assertWatchfaceBin(saved);
            addLog('已准备好安装包');
            result = {bytes: saved, magic};
          } catch {
            addLog('重新准备安装包');
          }
        }
      }
      const draft = result ? null : await getDraft(designId);
      if (result) {
        /* 已命中 BIN 快路径 */
      } else if (draft) {
        addLog('正在准备安装包…');
        const fontIssues = await prepareDesignFonts(draft.design, message => addLog(message));
        if (fontIssues.length) addLog(`自定义字体未生效：${fontIssues.join('、')}`);
        result = await compile({...draft.design, targetId: target.id}, target.id);
      } else {
        const design = await repo.getDesign(designId);
        if (!design) throw new Error('找不到这款表盘');
        const packageKey = design.key || design.id;
        const res = await fetch(
          `${API_BASE}/api/public/bin-work/artifact?key=${encodeURIComponent(packageKey)}&target=${encodeURIComponent(target.id)}`,
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(String(body.message || '这台手表还没有可安装的版本'));
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const magic = assertWatchfaceBin(bytes);
        addLog(`正在下载 ${target.label} 的安装包…`);
        result = {bytes, magic};
      }
      if (!result) throw new Error('没有可安装的版本');
      addLog(`准备就绪：${target.label}`);
      await files.savePackage(designId, result.bytes);

      setStage('auth');
      addLog('正在确认账号…');
      await authenticateWatch(transport, watch.name, () => {});

      setStage('encode');
      await transport.syncWatchface(result.bytes, {
        onPhase: message => {
          if (message.includes('槽位')) {
            setStage('slot');
            addLog('已选好位置');
          } else if (message.includes('传输')) {
            setStage('chunks');
            addLog('正在发送到手表…');
          } else if (message.includes('验证')) {
            setStage('verify');
            addLog('正在确认…');
          }
        },
        onProgress: (sent, total) => {
          setStage('chunks');
          setProgress(sent / total);
          if (sent === total) addLog('发送完成');
        },
      });
      setStage('verify');
      await kv.set(`installed:design:${designId}`, new Date().toISOString());
      toast.show('装好了，抬起手表就能看到', 'ok');
    } catch (e) {
      setStage(null);
      toast.show(e instanceof Error ? `安装失败：${e.message}` : '安装失败', 'err');
    }
  };

  const stageIndex = stage ? STAGE_ORDER.indexOf(stage) : -1;

  const hasWatch = !!bleSession.connected;
  const occupied = slots ? slots.filter(id => (id >>> 0) !== 0xffffffff).length : 0;

  const closeScan = () => {
    setScanVisible(false);
    transport.stopScan();
    setScanning(false);
  };

  const goTab = (name: 'Home' | 'Profile' | 'Engage') => {
    const anyNav = nav as unknown as {navigate: (n: string) => void};
    try {
      anyNav.navigate(name);
    } catch {
      nav.navigate('Tabs', {screen: name} as never);
    }
  };

  const openBattery = () => {
    try {
      (nav as unknown as {navigate: (n: string) => void}).navigate('Battery');
    } catch {
      toast.show('先连接手表', 'normal');
    }
  };

  return (
    <Animated.View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        {asTab ? (
          <View style={styles.backBtn} />
        ) : (
          <Pressable onPress={() => (nav.canGoBack() ? nav.goBack() : nav.navigate('Tabs', {screen: 'Profile'}))} accessibilityLabel="返回" scaleTo={0.9} style={styles.backBtn}>
            <Icon name="back" size={20} color="text" />
          </Pressable>
        )}
        <Text variant="headline" weight="700">
          设备
        </Text>
        <View style={styles.battery}>
          <Icon name="battery" size={18} color={connectedName ? 'ok' : 'muted2'} />
          <Text variant="caption" color={connectedName ? 'text' : 'muted2'} style={styles.batteryText}>
            {battery !== null ? `${battery}%` : '—'}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{paddingBottom: insets.bottom + 40}} showsVerticalScrollIndicator={false}>
        <View style={styles.heroCard}>
          <WatchVisual connected={hasWatch} />
          {hasWatch ? (
            <>
              <Text variant="headline" weight="700" style={styles.watchName}>
                {bleSession.connected?.target?.label || connectedName}
              </Text>
              <Pressable onPress={openBattery} scaleTo={0.97} style={styles.statusRow}>
                <Icon name="check" size={16} color="ok" strokeWidth={2.4} />
                <Text variant="caption" color="text" weight="600" style={styles.statusText}>
                  已连接
                </Text>
                <Icon name="battery" size={16} color="ok" />
                <Text variant="caption" color="text" weight="600">
                  {battery !== null ? battery + '%' : '—'}
                </Text>
                <Text variant="label" color="muted2" style={styles.statusMore}>
                  电量详情
                </Text>
                <Icon name="chevronRight" size={14} color="muted2" />
              </Pressable>

              <Pressable onPress={() => setSlotsVisible(true)} scaleTo={0.98} style={styles.slotSummary}>
                <View style={styles.slotSummaryText}>
                  <Text variant="label" color="muted2">
                    在你的手表上
                  </Text>
                  <Text variant="secondary" weight="700" style={styles.gapTopTiny}>
                    {slots ? occupied + ' / ' + slots.length + ' 个位置已使用' : '正在读取…'}
                  </Text>
                </View>
                <View style={styles.slotDots}>
                  {(slots || []).slice(0, 10).map((id, i) => (
                    <View
                      key={i}
                      style={[styles.slotDot, (id >>> 0) === 0xffffffff ? styles.slotDotEmpty : styles.slotDotOn]}
                    />
                  ))}
                  {(slots || []).length === 0 ? <Text variant="label" color="muted2">—</Text> : null}
                </View>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>

              {asTab ? (
                <Button label="安装表盘" onPress={() => goTab('Home')} full style={styles.gapTop} />
              ) : null}

              <View style={styles.heroActions}>
                <Button
                  label={loggedIn ? 'COROS 已登录' : '登录 COROS'}
                  variant="secondary"
                  size="small"
                  onPress={() => setLoginVisible(true)}
                />
                <Button
                  label="重新扫描"
                  variant="secondary"
                  size="small"
                  onPress={() => {
                    setScanVisible(true);
                    void startScan();
                  }}
                />
                <Button
                  label="断开"
                  variant="ghost"
                  size="small"
                  onPress={async () => {
                    await bleSession.disconnect();
                    setConnectedName(null);
                    setBattery(null);
                    setSlots(null);
                    setSlotsError('');
                  }}
                />
              </View>
            </>
          ) : (
            <>
              <Text variant="headline" weight="700" style={styles.watchName}>
                配对手表
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.pairHint}>
                打开手表蓝牙，扫描附近的手表。装表需要登录一次 COROS 账号。
              </Text>
              <Button
                label="扫描附近手表"
                onPress={() => {
                  setScanVisible(true);
                  void startScan();
                }}
                full
                style={styles.gapTop}
              />
              <Button
                label="使用 COROS 登录"
                variant="secondary"
                onPress={() => setLoginVisible(true)}
                full
                style={styles.gapTop}
              />
            </>
          )}
        </View>

        {hasWatch ? (
          <View style={styles.detailCard}>
            <View style={styles.cardHead}>
              <Icon name="device" size={18} color="accent" />
              <Text variant="secondary" weight="700" style={styles.cardTitle}>
                设备信息
              </Text>
              <Button label={slotsLoading ? '刷新中…' : '刷新'} variant="ghost" size="small" onPress={() => void loadSlots()} />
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
              <Text variant="label" color="muted2">固件 / 软件</Text>
              <Text variant="caption" weight="600" numberOfLines={1} style={styles.kvValue}>
                {bleSession.connected?.info?.firmwareRevision || '—'} / {bleSession.connected?.info?.softwareRevision || '—'}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text variant="label" color="muted2">识别方式</Text>
              <Text variant="caption" weight="600">
                {bleSession.connected?.resolvedBy || '未识别'}
                {bleSession.connected?.magic ? ' · ' + bleSession.connected.magic : ''}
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

        <Pressable onPress={() => goTab('Profile')} scaleTo={0.98} style={styles.linkRow}>
          <Avatar name={account.user?.displayName || '跑友'} uri={account.user?.avatarUrl} size={42} />
          <View style={styles.linkMeta}>
            <Text variant="caption" weight="700">
              {account.user?.displayName || '未登录'}
            </Text>
            <Text variant="label" color="muted2">
              {account.user ? '@' + account.user.handle : '登录后可同步收藏与投稿'}
            </Text>
          </View>
          <Icon name="chevronRight" size={16} color="muted2" />
        </Pressable>

        <Pressable onPress={() => goTab('Engage')} scaleTo={0.98} style={styles.linkRow}>
          <View style={styles.linkIcon}>
            <Icon name="compass" size={20} color="accent" />
          </View>
          <View style={styles.linkMeta}>
            <Text variant="caption" weight="700">
              社区
            </Text>
            <Text variant="label" color="muted2">
              心愿 / Bug / 建议
            </Text>
          </View>
          <Icon name="chevronRight" size={16} color="muted2" />
        </Pressable>

        {designId ? (
          <View style={styles.installCard}>
            <Text variant="secondary" weight="600" style={styles.installTitle}>
              准备安装
            </Text>
            <Text variant="caption" color="muted" style={styles.installHint}>
              首次装表必须联网登录一次 COROS 账号；登录只保存在内存，App 重启后需要重新登录。
            </Text>
            <View style={styles.stages}>
              {STAGE_LABELS.map((s, i) => {
                const done = stageIndex > i;
                const active = stageIndex === i;
                return (
                  <View key={s.id} style={styles.stageRow}>
                    <View style={[styles.stageDot, done && styles.stageDone, active && styles.stageActive]}>
                      {done ? <Icon name="check" size={10} color="onAccent" strokeWidth={2.6} /> : null}
                    </View>
                    <Text variant="caption" color={done ? 'ok' : active ? 'accent' : 'muted2'}>
                      {s.label}
                    </Text>
                    {active && s.id === 'chunks' ? (
                      <Text variant="label" color="muted2" style={styles.ratio}>
                        {Math.round(progress * 100)}%
                      </Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
            {log.length ? (
              <Animated.View entering={FadeIn} style={styles.logBox}>
                {log.slice(-6).map((line, i) => (
                  <Text key={i + '-' + line} variant="label" color="muted" style={styles.logLine}>
                    · {line}
                  </Text>
                ))}
              </Animated.View>
            ) : null}
            <Button
              label={
                !loggedIn
                  ? '登录后安装'
                  : !connectedName
                  ? '先连接手表'
                  : !bleSession.connected?.target
                  ? '认不出机型，不能安装'
                  : '开始安装到 ' + bleSession.connected.target.label
              }
              onPress={() => {
                if (!loggedIn) setLoginVisible(true);
                else void install();
              }}
              disabled={loggedIn && (!connectedName || !bleSession.connected?.target)}
              full
            />
          </View>
        ) : null}
      </ScrollView>

      <Modal visible={scanVisible} transparent animationType="fade" onRequestClose={closeScan}>
        <View style={styles.scanMask}>
          <View style={styles.scanSheet}>
            <View style={styles.scanTop}>
              <Text variant="headline" weight="700">
                附近的手表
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
              在手表上打开「系统 → 配对手表」。如果系统弹出配对请求，请接受。
            </Text>
            {permissionDenied ? (
              <Text variant="caption" color="err" style={styles.scanHint}>
                没有蓝牙权限，去系统设置允许「附近设备」。
              </Text>
            ) : null}
            <View style={styles.scanList}>
              {devices.map(d => (
                <Pressable
                  key={d.id}
                  scaleTo={0.98}
                  onPress={() => void connect(d)}
                  style={styles.scanRow}>
                  <View style={styles.scanDeviceIcon}>
                    <Icon name="device" size={20} color="accent" />
                  </View>
                  <View style={styles.linkMeta}>
                    <View style={styles.scanNameRow}>
                      <Text variant="caption" weight="700" numberOfLines={1} style={styles.scanName}>
                        {d.name}
                      </Text>
                      <Text variant="label" color={d.coros ? 'cocoa' : 'muted2'}>
                        {d.coros ? 'COROS' : '其他'}
                      </Text>
                    </View>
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
              {!devices.length ? (
                <Text variant="caption" color="muted2" align="center" style={styles.scanHint}>
                  {scanning ? '正在扫描…' : '没有发现设备，点「重新扫描」再试一次。'}
                </Text>
              ) : null}
              {devices.length && !devices.some(d => d.coros) ? (
                <Text variant="label" color="warn" align="center" style={styles.scanHint}>
                  没识别到 COROS 手表，下面是附近的其他蓝牙设备。
                </Text>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>

      <Sheet visible={slotsVisible} onClose={() => setSlotsVisible(false)} heightRatio={0.6}>
        <View style={styles.slotsSheet}>
          <View style={styles.cardHead}>
            <Text variant="headline" weight="700">
              手表上的表盘
            </Text>
            <Button label={slotsLoading ? '刷新中…' : '刷新'} variant="ghost" size="small" onPress={() => void loadSlots()} />
          </View>
          <Text variant="caption" color="muted" style={styles.gapTopTiny}>
            {slots ? '已使用 ' + occupied + ' / ' + slots.length + ' 个位置' : '连接后读取'}
          </Text>
          {slotsError ? <Text variant="caption" color="err" style={styles.gapTopTiny}>{slotsError}</Text> : null}
          {(slots || []).map((id, i) => {
            const empty = (id >>> 0) === 0xffffffff;
            return (
              <View key={i} style={styles.slotRow}>
                <View style={[styles.slotNum, empty ? styles.slotNumEmpty : styles.slotNumOn]}>
                  <Text variant="label" weight="700" color={empty ? 'muted2' : 'onAccent'}>
                    {i + 1}
                  </Text>
                </View>
                <Text variant="caption" weight="600" style={styles.slotName}>
                  {empty ? '空槽' : 'faceId 0x' + (id >>> 0).toString(16).padStart(8, '0')}
                </Text>
                <Text variant="label" color="muted2">
                  {empty ? '可安装' : '已占用'}
                </Text>
              </View>
            );
          })}
          {!slots && !slotsLoading ? (
            <Text variant="caption" color="muted2" style={styles.gapTopTiny}>
              点「刷新」重新读取；读不到时请确认手表仍在连接状态。
            </Text>
          ) : null}
        </View>
      </Sheet>

      <Sheet visible={loginVisible} onClose={() => setLoginVisible(false)} heightRatio={0.55}>
        <View style={styles.loginBody}>
          <Text variant="headline" weight="700" style={styles.loginTitle}>
            装表需要登录一次 COROS 账号
          </Text>
          <Text variant="caption" color="muted" style={styles.loginHint}>
            登录一次就能装表，之后可以随时退出。
          </Text>
          <TextInput
            value={corosAccount}
            onChangeText={setCorosAccount}
            placeholder="COROS 账号（手机号或邮箱）"
            placeholderTextColor={colors.muted2}
            autoCapitalize="none"
            textContentType="none"
            autoComplete="off"
            style={styles.input}
            accessibilityLabel="COROS 账号"
          />
          <TextInput
            value={password}
            onChangeText={setPassword}
            placeholder="密码"
            placeholderTextColor={colors.muted2}
            secureTextEntry
            /* 见 AuthScreens：iOS 26 的密码 AutoFill 会走 SafariServices 并在手势阶段崩溃。 */
            textContentType="oneTimeCode"
            autoComplete="off"
            style={styles.input}
            accessibilityLabel="COROS 密码"
          />
          <Button
            label={loggingIn ? '正在登录…' : '登录'}
            onPress={() => void doLogin()}
            loading={loggingIn}
            disabled={!corosAccount.trim() || !password}
            full
          />
          <Text variant="label" color="muted2" style={styles.loginFoot}>
            首次装表需要登录一次 COROS 账号。
          </Text>
        </View>
      </Sheet>
    </Animated.View>
  );
}

function WatchVisual({connected}: {connected: boolean}) {
  const now = new Date();
  const minute = now.getMinutes();
  const hour = now.getHours() % 12;
  return (
    <View style={styles.watchWrap}>
      <Svg width={210} height={210}>
        <Circle cx={105} cy={105} r={99} fill="#1A1A1A" stroke="#3A3A3A" strokeWidth={6} />
        <Circle cx={105} cy={105} r={88} fill="#0B0B0B" />
        {connected ? (
          <>
            <Line
              x1={105}
              y1={105}
              x2={105}
              y2={62}
              stroke={colors.accent}
              strokeWidth={7}
              strokeLinecap="round"
              transform={'rotate(' + ((hour + minute / 60) * 30) + ' 105 105)'}
            />
            <Line
              x1={105}
              y1={105}
              x2={105}
              y2={48}
              stroke={colors.accent2}
              strokeWidth={4}
              strokeLinecap="round"
              transform={'rotate(' + (minute * 6) + ' 105 105)'}
            />
            <Circle cx={105} cy={105} r={5} fill={colors.accent} />
          </>
        ) : null}
      </Svg>
      {!connected ? (
        <View style={styles.watchKey} pointerEvents="none">
          <Icon name="bluetooth" size={34} color={colors.accent} />
        </View>
      ) : null}
    </View>
  );
}

function ScanPulse({delay = 0}: {delay?: number}) {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withDelay(delay, withRepeat(withTiming(1, {duration: motionMs(dur.shimmer)}), -1, false));
  }, [delay, v]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.4 * (1 - v.value),
    transform: [{scale: 0.7 + v.value * 0.65}],
  }));
  return <Animated.View pointerEvents="none" style={[styles.radarPulse, style]} />;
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
  backBtn: {width: 32, height: 32, alignItems: 'center', justifyContent: 'center', marginRight: space.s},
  battery: {flexDirection: 'row', alignItems: 'center'},
  batteryText: {marginLeft: space.xs},
  connectedCard: {
    marginHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.l,
    marginBottom: space.l,
  },
  connectedDot: {width: 8, height: 8, borderRadius: 4, backgroundColor: colors.ok},
  connectedMeta: {flex: 1, marginLeft: space.m},
  installCard: {
    marginHorizontal: space.screenPadding,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.l,
    marginBottom: space.l,
  },
  detailCard: {
    marginHorizontal: space.screenPadding,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.l,
    marginBottom: space.l,
  },
  heroCard: {
    marginHorizontal: space.screenPadding,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    marginBottom: space.l,
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  watchWrap: {width: 210, height: 210, alignItems: 'center', justifyContent: 'center', marginTop: space.s},
  watchKey: {position: 'absolute', alignItems: 'center', justifyContent: 'center'},
  watchName: {marginTop: space.m},
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.m,
    paddingVertical: 8,
    marginTop: space.s,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
  },
  statusText: {marginRight: 4},
  statusMore: {marginLeft: 'auto'},
  slotSummary: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    marginTop: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel2,
  },
  slotSummaryText: {flex: 1},
  slotDots: {flexDirection: 'row', alignItems: 'center', gap: 4},
  slotDot: {width: 7, height: 7, borderRadius: 4},
  slotDotOn: {backgroundColor: colors.accent},
  slotDotEmpty: {backgroundColor: colors.line2},
  gapTop: {marginTop: space.m},
  gapTopTiny: {marginTop: 2},
  heroActions: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m, justifyContent: 'center'},
  pairHint: {marginTop: space.s, lineHeight: 20},
  cardHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s},
  cardTitle: {flex: 1},
  linkRow: {
    marginHorizontal: space.screenPadding,
    marginBottom: space.m,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.m,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  linkMeta: {flex: 1, minWidth: 0},
  scanNameRow: {flexDirection: 'row', alignItems: 'center', gap: 6},
  scanName: {flexShrink: 1},
  linkIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  scanMask: {flex: 1, backgroundColor: 'rgba(15,18,22,0.5)', justifyContent: 'flex-end'},
  scanSheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: space.xl,
    maxHeight: '88%',
  },
  scanTop: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  radar: {height: 180, alignItems: 'center', justifyContent: 'center', marginTop: space.s},
  radarPulse: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 55,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  radarCore: {
    width: 86,
    height: 86,
    borderRadius: 43,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  scanHint: {lineHeight: 19, marginTop: space.s},
  scanList: {marginTop: space.m},
  scanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: space.m,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  scanDeviceIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  slotsSheet: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xl},
  kvRow: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.m, paddingVertical: 5},
  kvValue: {flexShrink: 1, textAlign: 'right'},
  slotRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line},
  slotNum: {width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', marginRight: space.s},
  slotNumOn: {backgroundColor: colors.accent},
  slotNumEmpty: {backgroundColor: colors.panel2},
  slotName: {flex: 1},
  featureRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 4},
  featureText: {marginLeft: space.s, flex: 1},
  installTitle: {marginBottom: space.xs},
  installHint: {marginBottom: space.m},
  stages: {marginBottom: space.m},
  stageRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 3},
  stageDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.line2,
    marginRight: space.s,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stageDone: {backgroundColor: colors.ok, borderColor: colors.ok},
  stageActive: {borderColor: colors.accent, backgroundColor: colors.panel2},
  ratio: {marginLeft: space.s},
  logBox: {backgroundColor: colors.panel2, borderRadius: radius.md, padding: space.m, marginBottom: space.m},
  logLine: {marginBottom: 2},
  scanHeader: {
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.s,
  },
  beamTrack: {height: 2, backgroundColor: colors.bg2, marginHorizontal: space.screenPadding, overflow: 'hidden'},
  beam: {width: 80, height: 2, backgroundColor: colors.accent},
  permBox: {
    marginHorizontal: space.screenPadding,
    padding: space.l,
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    marginBottom: space.m,
    flexDirection: 'row',
    alignItems: 'center',
  },
  deviceRow: {
    marginHorizontal: space.screenPadding,
    padding: space.m,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  signal: {flexDirection: 'row', alignItems: 'flex-end', gap: 2, width: 28, marginRight: space.s},
  signalBar: {width: 3, backgroundColor: colors.panel3, borderRadius: 1},
  signalOn: {backgroundColor: colors.accent},
  deviceMeta: {flex: 1},
  divider: {marginVertical: space.l, marginHorizontal: space.screenPadding},
  loginBody: {paddingHorizontal: space.xl, paddingTop: space.l},
  loginTitle: {marginBottom: space.xs},
  loginHint: {marginBottom: space.l},
  input: {
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.l,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
    marginBottom: space.m,
  },
  loginFoot: {marginTop: space.m},
});
