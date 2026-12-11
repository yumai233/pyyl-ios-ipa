import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, AppState, InteractionManager, Linking, ScrollView, StatusBar, StyleSheet, TextInput, View} from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur, easing, enterDelay, motionMs} from '../../design/motion';
import {FadeUp} from '../../ui/Motion';
import type {ScannedDevice} from '../../ble/transport';
import {scannedLabelOf} from '../../ble/scanMatch';
import {bleSession} from '../../ble/session';
import {watchConnection} from '../../ble/connection';
import {hasBlePermissions, requestBlePermissions} from '../../ble/permissions';
import {auth} from '../../ble/auth';
import {kv} from '../../data/local/kv';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {Skeleton} from '../../ui/Skeleton';
import {WatchIcon} from '../../ui/WatchIcon';
import {Confetti} from './Confetti';
import Svg, {Circle} from 'react-native-svg';

type Phase = 'checking' | 'scanning' | 'found' | 'empty' | 'connecting' | 'connected' | 'denied';

const LAST_KEY = 'ble:lastDevice';

export function OnboardingScreen({onDone}: {onDone: () => void}) {
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('checking');
  const [devices, setDevices] = useState<ScannedDevice[]>([]);
  /* 站长 2026-12-10：引导页只看高驰手表；连接前先登录高驰账号（手表用账号密钥做 SystemBind）。 */
  const [loginGate, setLoginGate] = useState(!auth.isLoggedIn());
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [logging, setLogging] = useState(false);
  const [loginError, setLoginError] = useState('');
  /* 先解释权限，再弹系统框；否则用户不知道为什么要给。 */
  const [permissionGate, setPermissionGate] = useState(false);
  const [connecting, setConnecting] = useState<ScannedDevice | null>(null);
  const [lastDevice, setLastDevice] = useState<{id: string; name: string} | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const lastScanTap = useRef(0);
  const phaseRef = useRef<Phase>('checking');
  phaseRef.current = phase;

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
          /* 只收高驰手表：名字/型号或 6e400001- 服务前缀，和设备页同一判据。 */
          if (!d.coros) return;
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
    /* 用户去系统设置开完蓝牙/权限回来：自动再扫一次，不用他再点按钮。 */
    const appState = AppState.addEventListener('change', s => {
      if (s === 'active' && alive.current && phaseRef.current !== 'connected' && auth.isLoggedIn()) void startScan();
    });
    void kv.get<{id: string; name: string}>(LAST_KEY).then(v => {
      if (alive.current) setLastDevice(v);
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => {
      timer = setTimeout(() => {
        void hasBlePermissions().then(granted => {
          if (!alive.current) return;
          /* 没登录高驰账号就先停在登录卡上：手表认证要用账号密钥，先扫也没用。 */
          if (!auth.isLoggedIn()) { setPhase('checking'); return; }
          if (granted) void startScan();
          else setPermissionGate(true);
        });
      }, 500);
    });
    return () => {
      alive.current = false;
      appState.remove();
      task.cancel();
      if (timer) clearTimeout(timer);
      stopScan();
    };
  }, [startScan, stopScan]);

  const submitLogin = async () => {
    if (logging) return;
    if (!account.trim() || !password) { setLoginError('请输入高驰账号（邮箱）与密码'); return; }
    setLogging(true);
    setLoginError('');
    try {
      await auth.login(account, password);
      setPassword('');
      setLoginGate(false);
      void startScan();
    } catch (e) {
      setLoginError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setLogging(false);
    }
  };

  const connect = async (device: ScannedDevice) => {
    stopScan();
    setConnecting(device);
    setPhase('connecting');
    setError(null);
    try {
      /* FX-2171：连接与「记住设备」走全 App 同一份实现（设备页/装机同一入口）。 */
      const info = await watchConnection.connect(device);
      if (!info) throw new Error(watchConnection.getSnapshot().error || '连接失败');
      await kv.set(LAST_KEY, {id: device.id, name: device.name});
      setLastDevice({id: device.id, name: device.name});
      setConnecting(null);
      setPhase('connected');
    } catch (e) {
      setConnecting(null);
      setError(e instanceof Error ? e.message : '连接失败');
      setPhase('found');
      void startScan();
    }
  };

  const connectedInfo = bleSession.connected;
  /* 引导页可能被放进全屏 Modal（开发者模式重走）：Modal 窗口里 insets.top 有时是 0，
     用状态栏高度兜底，保证标题永远不被任务栏压住。 */
  const topPad = Math.max(insets.top, StatusBar.currentHeight ?? 0) + 6;

  /* 第一步：登录高驰账号（C-LINK 同款：没有账号密钥，手表 SystemBind 认证过不了）。 */
  if (loginGate) {
    return (
      <View style={[styles.root, {paddingTop: topPad}]}>
        <View style={styles.topbar}>
          <Text variant="headline" weight="700">
            引力表盘
          </Text>
          <View style={styles.step}>
            <Text variant="label" color="muted">
              首次设置 · 登录高驰
            </Text>
          </View>
        </View>
        <ScrollView contentContainerStyle={[styles.body, {paddingBottom: insets.bottom + 24}]} showsVerticalScrollIndicator={false}>
          <Text variant="title" weight="700" align="center" style={styles.title}>
            先登录高驰账号
          </Text>
          <Text variant="caption" color="muted" align="center" style={styles.subtitle}>
            手表连接后要用你的高驰账号做一次认证（账号密钥）；不登录只能连上，读槽位/装表盘会受限。
          </Text>
          <View style={styles.loginCard}>
            <TextInput
              value={account}
              onChangeText={v => { setAccount(v); setLoginError(''); }}
              placeholder="高驰账号（邮箱或手机号）"
              placeholderTextColor={colors.muted2}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
            <TextInput
              value={password}
              onChangeText={v => { setPassword(v); setLoginError(''); }}
              placeholder="密码"
              placeholderTextColor={colors.muted2}
              secureTextEntry
              style={styles.input}
            />
            {loginError ? (
              <Text variant="label" color="err">
                {loginError}
              </Text>
            ) : null}
            <Button label={logging ? '登录中…' : '登录并继续'} full disabled={logging} onPress={() => void submitLogin()} />
            <Pressable onPress={() => { setLoginGate(false); void startScan(); }} scaleTo={0.98} style={styles.skipLogin}>
              <Text variant="caption" color="muted">
                先跳过，只连手表
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={[styles.root, {paddingTop: topPad}]}>
      <View style={styles.topbar}>
        <Text variant="headline" weight="700">
          引力表盘
        </Text>
        <View style={styles.step}>
          <Text variant="label" color="muted">
            首次设置 · 连接手表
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
            : '打开手表的蓝牙，放在手机旁边；这里只显示高驰手表。'}
        </Text>

        <View style={styles.radar}>
          {phase !== 'connected' ? (
            <>
              <SpinRing active />
              <ScanPulse delay={0} />
              <ScanPulse delay={700} />
            </>
          ) : null}
          <View style={[styles.radarCore, phase === 'connected' ? styles.radarCoreOn : null]}>
            <Icon
              name={phase === 'connected' ? 'check' : 'bluetooth'}
              size={phase === 'connected' ? 44 : 34}
              color={phase === 'connected' ? colors.onAccent : colors.accent}
              strokeWidth={phase === 'connected' ? 2.6 : undefined}
            />
          </View>
          {phase === 'connected' ? <Confetti size={210} /> : null}
        </View>

        {permissionGate ? (
          <View style={styles.helpCard}>
            <Text variant="caption" weight="600" color="text">
              为了找到手表，需要「附近设备」权限；Android 11 及以下还需要打开系统定位。
            </Text>
            <Text variant="label" color="muted2">
              我们只用它扫描/连接手表，不读取位置。若官方 COROS App 正连接手表，请先断开。
            </Text>
            <Text variant="label" color="warn">Android 11 及以下：系统定位关着时，系统不会返回任何蓝牙设备。</Text>
            <View style={styles.helpActions}>
              <Button
                label="允许并开始扫描"
                size="small"
                onPress={() => {
                  setPermissionGate(false);
                  void startScan();
                }}
              />
            </View>
          </View>
        ) : null}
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
              暂时没发现高驰手表。确认手表已开机并靠近手机；若官方 COROS App 正连接手表，请先断开它，再重新扫描。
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

        {/* 超时 / 被拒：明确告诉用户下一步，并给「重新授权」「去设置」两个出口。 */}
        {(phase === 'empty' || phase === 'denied') && !devices.length ? (
          <View style={styles.helpCard}>
            <Text variant="caption" color="text" weight="600">
              没找到高驰手表？确认蓝牙已开，且官方 App 没连着它。
            </Text>
            <View style={styles.helpActions}>
              <Button label="重新授权并扫描" size="small" onPress={() => void startScan()} />
              <Button label="打开权限设置" variant="secondary" size="small" onPress={() => void Linking.openSettings()} />
            </View>
          </View>
        ) : null}

        {phase !== 'connected' ? (
          <View style={styles.list}>
            {phase === 'scanning' && !devices.length ? (
              <>
                <Skeleton height={56} borderRadius={radius.lg} />
                <Skeleton height={56} borderRadius={radius.lg} style={styles.skeletonGap} />
              </>
            ) : null}

            {/* 手表正连着手机/官方 App 时扫描扫不到 —— 记住的那只直接连。 */}
            {lastDevice && !devices.some(d => d.id === lastDevice.id) ? (
              <Pressable
                onPress={() => void connect({id: lastDevice.id, name: lastDevice.name, coros: true, rssi: null} as unknown as ScannedDevice)}
                disabled={Boolean(connecting)}
                scaleTo={0.985}
                style={styles.device}
                accessibilityLabel={`直接连接上次的手表 ${lastDevice.name || lastDevice.id}`}>
                <View style={styles.deviceIcon}>
                  <WatchIcon size={26} color={colors.cocoa} />
                </View>
                <View style={styles.deviceMeta}>
                  <Text variant="secondary" weight="600" numberOfLines={1}>
                    上次连过：{lastDevice.name || lastDevice.id}
                  </Text>
                  <Text variant="label" color="muted2">
                    不用扫描，直接连回这只表
                  </Text>
                </View>
                <View style={styles.connectSlot}>
                  {connecting ? <ActivityIndicator size="small" color={colors.accent} /> : (
                    <Text variant="caption" weight="700" color="accent">
                      连接
                    </Text>
                  )}
                </View>
              </Pressable>
            ) : null}

            {devices.slice(0, 6).map((d, i) => {
              const busy = connecting?.id === d.id;
              const isLast = lastDevice?.id === d.id;
              return (
                <FadeUp key={d.id} delay={enterDelay(i)}>
                  <Pressable
                    onPress={() => void connect(d)}
                    disabled={Boolean(connecting)}
                    scaleTo={0.985}
                    style={styles.device}
                    accessibilityLabel={`连接 ${scannedLabelOf(d.id, d.name)}`}>
                    <View style={styles.deviceIcon}>
                      <WatchIcon size={26} color={colors.cocoa} />
                    </View>
                    <View style={styles.deviceMeta}>
                      <View style={styles.nameRow}>
                        <Text variant="secondary" weight="600" numberOfLines={1}>
                          {scannedLabelOf(d.id, d.name)}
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
                    <View style={styles.connectSlot}>
                      {busy ? (
                        <ActivityIndicator size="small" color={colors.accent} />
                      ) : (
                        <View style={styles.connectBtn}>
                          <Text variant="caption" weight="600" color="accent">
                            连接
                          </Text>
                        </View>
                      )}
                    </View>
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
            <Button label="进入引力表盘" onPress={onDone} full />
            <Text variant="label" color="muted2" align="center" style={styles.doneHint}>
              进入后到「设备」页选一个表盘，就能装到手表；登录态过期时会再让你登录一次 COROS。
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

function SpinRing({active}: {active: boolean}) {
  const p = useSharedValue(0);
  useEffect(() => {
    if (!active) {
      p.value = 0;
      return;
    }
    p.value = 0;
    p.value = withRepeat(withTiming(1, {duration: motionMs(dur.spin), easing: easing.linear}), -1, false);
  }, [active, p]);
  const style = useAnimatedStyle(() => ({
    opacity: active ? 0.55 : 0,
    transform: [{rotate: `${p.value * 360}deg`}],
  }));
  return (
    <Animated.View pointerEvents="none" style={[styles.spinRing, style]}>
      <Svg width={124} height={124}>
        <Circle cx={62} cy={62} r={58} stroke={colors.accent} strokeWidth={2} strokeDasharray="5 9" fill="none" />
      </Svg>
    </Animated.View>
  );
}

function ScanPulse({delay}: {delay: number}) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = 0;
    p.value = withDelay(delay, withRepeat(withTiming(1, {duration: motionMs(1800)}), -1, false));
  }, [delay, p]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.45 * (1 - p.value),
    transform: [{scale: 0.5 + p.value * 1.1}],
  }));
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
}

function Signal({rssi}: {rssi: number | null}) {  const level = rssi === null ? 0 : rssi > -60 ? 4 : rssi > -72 ? 3 : rssi > -84 ? 2 : 1;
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
  loginCard: {
    marginTop: space.l,
    marginHorizontal: space.s,
    padding: space.l,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.s,
  },
  input: {
    height: 48,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    backgroundColor: colors.panel2,
    color: colors.text,
  },
  skipLogin: {alignSelf: 'center', paddingVertical: space.xs},
  radar: {height: 200, alignItems: 'center', justifyContent: 'center', marginTop: space.s, marginBottom: space.s},
  radarCore: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarCoreOn: {width: 96, height: 96, borderRadius: 48, backgroundColor: colors.accent},
  spinRing: {position: 'absolute', width: 124, height: 124},
  pulse: {
    position: 'absolute',
    width: 150,
    height: 150,
    borderRadius: 75,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  helpCard: {
    marginTop: space.m,
    backgroundColor: colors.panel2,
    borderRadius: radius.lg,
    padding: space.m,
    gap: space.s,
  },
  helpLine: {lineHeight: 20},
  helpActions: {flexDirection: 'row', gap: space.s, marginTop: space.xs},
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
  connectSlot: {width: 64, alignItems: 'center', justifyContent: 'center', marginLeft: space.s},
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
