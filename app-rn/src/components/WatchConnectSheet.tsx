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
import {ActivityIndicator, BackHandler, Linking, ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {colors, radius, space} from '../design/tokens';
import {dur, easing} from '../design/motion';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {HeaderPill} from '../ui/HeaderPill';
import {Icon} from '../ui/Icon';
import {Pressable} from '../ui/Pressable';
import {WatchModel} from '../ui/WatchModel';
import {Sheet} from '../ui/Sheet';
import {useToast} from '../ui/Toast';
import {watchConnection} from '../ble/connection';
import {connectStageLayout} from '../ble/connectStageLayout';
import {useWatchConnection} from '../ble/useWatchConnection';
import {normalizeIdentity} from '../ble/watchIdentity';
import {scannedLabelOf} from '../ble/scanMatch';
import {resolveDeviceModelCode} from '../assets/deviceModels';
import {splitDeviceDisplayName} from '../features/device/deviceDisplay';
import type {ScannedDevice} from '../ble/transport';
import type {ConnectedWatch} from '../ble/session';
import {shareFullDiagnostics} from '../app/diagnostics/share';
import {logRuntime} from '../app/diagnostics/runtimeLog';

type Props = {
  visible: boolean;
  onClose: () => void;
  onConnected?: (watch: ConnectedWatch) => void;
  /** 面板标题（默认「连接手表」）。 */
  title?: string;
  /** 明确的「扫描附近手表」入口：打开就直接扫描（Link 的「Choose a watch」）；默认先看记住的手表，没记住才扫。 */
  scanOnOpen?: boolean;
  /** 贴屏内渲染（不经原生 Modal）：设备页 / 引导页避免多 Modal 切换卡死。 */
  inline?: boolean;
  /** FX-2709：首次引导用 —— 连上后不关闭、不撤掉放大居中的手表，
   *  就在这张悬浮页下方显示「大功告成」和「进入软件」。 */
  connectedStay?: {title?: string; subtitle?: string; buttonLabel?: string; onPress: () => void};
};

type FocusState = {
  id: string;
  name: string;
  modelNumber?: string;
  serialNumber?: string;
  /** FX-2688：从被点击的列表行图标中心 → 面板中心做共享元素位移/缩放。 */
  origin?: {dx: number; dy: number; scale: number};
};
const FOCUS_WATCH_SIZE = 188;
const ROW_WATCH_SIZE = 52;

export function WatchConnectSheet({visible, onClose, onConnected, title = '连接手表', inline = false, connectedStay}: Props) {
  const insets = useSafeAreaInsets();
  const {width: windowWidth, height: windowHeight} = useWindowDimensions();
  /* FX-2698：删除装饰橙色圆环后，机模按屏幕尺寸放大（相对 188 基础约 +20~30%），并用 alpha 可见主体居中。 */
  const focusWatchSize = Math.max(200, Math.min(244, Math.round(Math.min(windowWidth * 0.64, windowHeight * 0.34, FOCUS_WATCH_SIZE * 1.3))));
  /* FX-2712：全屏连接舞台整体上移，机模中心 = 状态栏以下可用高度约 39%；详情组紧贴下方。 */
  const stageLayout = connectStageLayout({
    height: windowHeight,
    insetTop: insets.top,
    insetBottom: insets.bottom,
    watchSize: focusWatchSize,
  });
  const toast = useToast();
  const conn = useWatchConnection();
  const started = useRef(false);
  const connectRunRef = useRef(0);
  /* FX-2801：连接面板的蓝牙图标 4 秒内连点 5 下 → 导出完整诊断 TXT（蓝牙阶段/连接快照/运行日志/设备信息）。 */
  const bluetoothTapTimesRef = useRef<number[]>([]);
  const sharingDiagnosticsRef = useRef(false);
  const handleBluetoothIconPress = () => {
    try {
      const now = Date.now();
      const taps = bluetoothTapTimesRef.current.filter(t => now - t < 4000);
      taps.push(now);
      bluetoothTapTimesRef.current = taps;
      if (taps.length < 5) return;
      bluetoothTapTimesRef.current = [];
      if (sharingDiagnosticsRef.current) return;
      sharingDiagnosticsRef.current = true;
      logRuntime('ble', 'diagnostics-share-triggered', {taps: 5, from: 'connect-sheet-bluetooth-icon'});
      void shareFullDiagnostics('connect-sheet-bluetooth-icon-5tap')
        .then(res => {
          logRuntime('ble', 'diagnostics-share-result', {
            ok: res.ok,
            method: res.method,
            error: res.error || '',
            textLength: res.textLength ?? 0,
            path: res.path || '',
          });
          if (!res.ok) toast.show(`诊断日志导出失败：${res.error || '未知错误'}`, 'err');
        })
        .catch(e => {
          const msg = String((e as Error)?.message || e);
          logRuntime('ble', 'diagnostics-share-error', {error: msg});
          toast.show(`诊断日志导出失败：${msg}`, 'err');
        })
        .finally(() => {
          sharingDiagnosticsRef.current = false;
        });
    } catch {
      /* 诊断入口失败不影响连接 */
    }
  };
  const deviceIconRefs = useRef<Record<string, View | null>>({});
  /** 点击连接时被放大的那只表（扫描行/记住的手表共用同一个共享元素动画）。 */
  const [focus, setFocus] = useState<FocusState | null>(null);
  const [stayReady, setStayReady] = useState(false);
  const focusX = useSharedValue(0);
  const focusY = useSharedValue(0);
  const focusScale = useSharedValue(ROW_WATCH_SIZE / FOCUS_WATCH_SIZE);
  const focusOpacity = useSharedValue(0);
  const focusDetailOpacity = useSharedValue(0);
  const focusStyle = useAnimatedStyle(() => ({
    opacity: focusOpacity.value,
    transform: [
      {translateX: focusX.value},
      {translateY: focusY.value},
      {scale: focusScale.value},
    ],
  }));
  const focusDetailStyle = useAnimatedStyle(() => ({opacity: focusDetailOpacity.value}));

  useEffect(() => {
    if (!focus) {
      focusOpacity.value = 0;
      return;
    }
    const origin = focus.origin;
    focusX.value = origin?.dx ?? 0;
    focusY.value = origin?.dy ?? 0;
    focusScale.value = origin?.scale ?? 0.38;
    focusOpacity.value = 0;
    focusDetailOpacity.value = 0;
    focusOpacity.value = withTiming(1, {duration: dur.normal});
    focusX.value = withSpring(0, {damping: 16, stiffness: 180, mass: 0.8});
    focusY.value = withSpring(0, {damping: 16, stiffness: 180, mass: 0.8});
    focusScale.value = withSpring(1, {damping: 15, stiffness: 170, mass: 0.8});
    focusDetailOpacity.value = withDelay(90, withTiming(1, {duration: dur.normal}));
  }, [focus, focusX, focusY, focusScale, focusOpacity, focusDetailOpacity]);

  /** 量出被点击行的机模图标中心，换算成相对全屏中心的起点；量不到就退回居中弹簧。 */
  const startFocus = (info: {id: string; name: string; modelNumber?: string; serialNumber?: string}, iconKey: string) => {
    const icon = deviceIconRefs.current[iconKey];
    if (!icon || typeof icon.measureInWindow !== 'function') {
      setFocus(info);
      return;
    }
    let settled = false;
    const fallback = setTimeout(() => {
      if (settled) return;
      settled = true;
      setFocus(info);
    }, 80);
    const finish = (origin?: {dx: number; dy: number; scale: number}) => {
      if (settled) return;
      settled = true;
      clearTimeout(fallback);
      setFocus(origin ? {...info, origin} : info);
    };
    try {
      icon.measureInWindow((ix, iy, iw, ih) => {
        if (settled) return;
        try {
          /* FX-2692：连接界面升为全屏；FX-2712 起点换算按上移后的机模舞台中心。 */
          const sheetCx = windowWidth / 2;
          const sheetCy = stageLayout.centerY;
          const iconCx = ix + iw / 2;
          const iconCy = iy + ih / 2;
          finish({
            dx: iconCx - sheetCx,
            dy: iconCy - sheetCy,
            scale: Math.max(0.2, Math.min(1, ROW_WATCH_SIZE / focusWatchSize)),
          });
        } catch {
          finish();
        }
      });
    } catch {
      finish();
    }
  };

  const stopConnecting = () => {
    connectRunRef.current += 1;
    watchConnection.cancelConnect();
    setPendingDeviceId('');
    setStayReady(false);
    setFocus(null);
  };

  const close = () => {
    connectRunRef.current += 1;
    const snap = watchConnection.getSnapshot();
    if (snap.connectingId || snap.autoConnecting) watchConnection.cancelConnect();
    else watchConnection.stopScan();
    setStayReady(false);
    setFocus(null);
    onClose();
  };

  const handleBack = () => {
    if (focus) {
      /* FX-2712：连接中按返回 = 取消连接并退回连接面板（Sheet 保持打开）。 */
      stopConnecting();
      return;
    }
    close();
  };

  useEffect(() => {
    if (!visible) {
      started.current = false;
      connectRunRef.current += 1;
      const snap = watchConnection.getSnapshot();
      if (snap.connectingId || snap.autoConnecting) watchConnection.cancelConnect();
      else watchConnection.stopScan();
      setFocus(null);
      setStayReady(false);
      return;
    }
    if (started.current) return;
    started.current = true;
    /* FX-2712（对齐 C-LINK）：打开面板就按真实扫描走，8 秒只留本机附近正在广播的 COROS 手表；
       不因存在 known 就跳过扫描，也不会把上次那只表混进附近列表。 */
    if (!watchConnection.getSnapshot().connected) void watchConnection.startScan();
  }, [visible]);

  /* Android 返回键：inline 模式没有原生 Modal，由这里拦截；连接中先取消并退回面板。 */
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (focus) {
        stopConnecting();
        return true;
      }
      close();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, focus, onClose]);

  /** FX-2712：取消后旧 connect 回调不得再改 UI/弹「连接失败」——用 connectRunRef 作废。 */
  const [pendingDeviceId, setPendingDeviceId] = useState('');
  const finishConnect = (info: ConnectedWatch, keepFocus = false) => {
    setPendingDeviceId('');
    toast.show(`已连接 ${info.name}`, 'ok');
    onConnected?.(info);
    if (keepFocus && connectedStay) {
      setStayReady(true);
      return;
    }
    setFocus(null);
    onClose();
  };

  const connect = async (device: ScannedDevice | {id: string; name: string}, modelNumber?: string, iconKey?: string, serialNumber?: string) => {
    const runId = ++connectRunRef.current;
    setPendingDeviceId(device.id);
    const remembered = watchConnection
      .getSnapshot()
      .known.find(k => normalizeIdentity(k.id) === normalizeIdentity(device.id));
    const info = {
      id: device.id,
      name: device.name || device.id,
      modelNumber: modelNumber || remembered?.modelNumber || '',
      serialNumber: serialNumber || remembered?.serialNumber || '',
    };
    if (iconKey) startFocus(info, iconKey);
    else setFocus(info);
    const connected = await watchConnection.connect(device);
    if (runId !== connectRunRef.current) return;
    setPendingDeviceId('');
    if (!connected) {
      setFocus(null);
      const snap = watchConnection.getSnapshot();
      /* 身份不符：面板内显示「仍然连接 / 取消」确认条，不弹 toast（对齐 Link refuseIdentity）。 */
      if (!snap.identityMismatch && snap.error) toast.show(`连接失败：${snap.error}`, 'err');
      return;
    }
    finishConnect(connected, true);
  };

  const connectAnyway = async () => {
    const runId = ++connectRunRef.current;
    const info = await watchConnection.connectAnyway();
    if (runId !== connectRunRef.current) return;
    if (!info) {
      setFocus(null);
      const error = watchConnection.getSnapshot().error;
      if (error) toast.show(`连接失败：${error}`, 'err');
      return;
    }
    finishConnect(info, Boolean(focus));
  };

  /* 2026-12-23（对齐 C-LINK）：附近列表 = 系统已连接的 COROS 手表（不广播也能直接连）
     + 本轮广播里名字包含 COROS 的设备；系统已连接的排最前，其余按 RSSI 排。 */
  const listed = conn.devices
    .filter(d => d.coros && /coros/i.test(String(d.name || '').trim()))
    .slice()
    .sort((a, b) => {
      const connected = Number(Boolean(b.connected)) - Number(Boolean(a.connected));
      if (connected !== 0) return connected;
      return (b.rssi ?? -999) - (a.rssi ?? -999);
    });
  const mismatch = conn.identityMismatch;
  const focusIdentity = focus ? splitDeviceDisplayName({id: focus.id, name: focus.name, modelNumber: focus.modelNumber, serialNumber: focus.serialNumber}) : null;
  /* FX-2692：连接时手表单独弹到全屏舞台上；FX-2712 舞台背景改实底、整组上移到可用高度约 39%。 */
  const focusOverlay = focus ? (
    <View style={styles.connectingRoot} accessibilityViewIsModal>
      <View pointerEvents="none" style={styles.connectingBackdrop} />
      <Animated.View style={[styles.focusModelStage, focusStyle, {top: stageLayout.centerY, width: focusWatchSize, height: focusWatchSize, marginLeft: -focusWatchSize / 2, marginTop: -focusWatchSize / 2}]}>
        <WatchModel size={focusWatchSize} deviceName={focus.name} modelNumber={focus.modelNumber} normalizeVisible />
      </Animated.View>
      <Animated.View style={[styles.focusDetails, focusDetailStyle, {top: stageLayout.detailsTop}]}>
        <Text variant="title" weight="800" numberOfLines={2} style={styles.focusName}>
          {focusIdentity?.title || scannedLabelOf(focus.id, focus.name)}
        </Text>
        {focusIdentity?.code ? (
          <Text variant="caption" color="muted2" numberOfLines={1} style={styles.focusCode}>
            {focusIdentity.code}
          </Text>
        ) : null}
        {stayReady && connectedStay ? (
          <>
            <View style={styles.focusStatus}>
              <Icon name="check" size={19} color="ok" strokeWidth={2.6} />
              <Text variant="secondary" weight="800" color="text">
                {connectedStay.title || '大功告成'}
              </Text>
            </View>
            <Text variant="caption" color="muted2" align="center" style={styles.focusHint}>
              {connectedStay.subtitle || '手表已经连上，可以进入软件了'}
            </Text>
            <Button
              label={connectedStay.buttonLabel || '进入软件'}
              full
              onPress={connectedStay.onPress}
              style={styles.stayButton}
            />
          </>
        ) : (
          <>
            <View style={styles.focusStatus}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text variant="secondary" weight="600" color="muted">
                正在连接…
              </Text>
            </View>
            <Button
              label="停止连接"
              variant="secondary"
              full
              onPress={stopConnecting}
              style={styles.stopButton}
            />
          </>
        )}
      </Animated.View>
    </View>
  ) : null;

  return (
    <Sheet inline={inline} visible={visible} onClose={handleBack} heightRatio={0.78} overlay={focusOverlay}>
      <View style={[styles.sheetBody, {paddingBottom: insets.bottom + space.l}]}>
          <View style={styles.top}>
            <Text variant="headline" weight="700">
              {title}
            </Text>
            <HeaderPill label="关闭" onPress={close} />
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
                <ScanPulse />
                <Pressable
                  style={styles.radarCore}
                  onPress={handleBluetoothIconPress}
                  hitSlop={16}
                  accessibilityLabel="蓝牙图标"
                >
                  <Icon name="bluetooth" size={28} color="accent" />
                </Pressable>
              </View>
              <Text variant="caption" color="muted" align="center" style={styles.hint}>
                {conn.scanning ? '正在扫描…' : conn.scanElapsed ? '没有找到手表' : ''}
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

          {!conn.connected && conn.error ? (
            <View style={styles.connError}>
              <Text variant="caption" color="err" style={styles.connErrorText}>{conn.error}</Text>
              <View style={styles.connErrorActions}>
                <Button label="重新扫描" variant="secondary" size="small" onPress={() => void watchConnection.startScan()} />
                <HeaderPill label="关闭" onPress={close} />
              </View>
            </View>
          ) : null}

          {!conn.connected && mismatch ? (
            <View style={styles.identityBox} accessibilityRole="alert">
              <Text variant="caption" weight="700" color="err">
                这只表不像你上次连接的那只
              </Text>
              <Text variant="label" color="muted" style={styles.identityText}>
                {mismatch.deviceName || '这只手表'} 的蓝牙身份与上次记住的
                {mismatch.rememberedName ? `「${mismatch.rememberedName}」` : '手表'}不一致；
                还没有签名或发送任何数据。
              </Text>
              <View style={styles.identityActions}>
                <Button label="仍然连接" variant="secondary" size="small" onPress={() => void connectAnyway()} />
                <Button label="取消" variant="ghost" size="small" onPress={() => watchConnection.cancelIdentityMismatch()} />
              </View>
            </View>
          ) : null}

          {!conn.connected && !mismatch ? (
            <View style={styles.list}>
              {listed.map(d => {
                const iconKey = `scan:${normalizeIdentity(d.id)}`;
                const modelNumber = conn.known.find(k => normalizeIdentity(k.id) === normalizeIdentity(d.id))?.modelNumber;
                return (
                  <Pressable
                    key={d.id}
                    scaleTo={0.98}
                    disabled={Boolean(conn.connectingId)}
                    onPress={() => void connect(d, modelNumber, iconKey, conn.known.find(k => normalizeIdentity(k.id) === normalizeIdentity(d.id))?.serialNumber)}
                    style={styles.row}>
                    <View
                      ref={el => { deviceIconRefs.current[iconKey] = el; }}
                      collapsable={false}
                      style={styles.deviceIcon}>
                      <WatchModel size={ROW_WATCH_SIZE} deviceName={d.name} modelNumber={modelNumber} />
                    </View>
                    <View style={styles.rowMeta}>
                      <Text variant="caption" weight="700" numberOfLines={1}>
                        {scannedLabelOf(d.id, d.name)}
                      </Text>
                      <Text variant="label" color="muted2" numberOfLines={1}>
                        {d.connected ? '系统已连接 · 可直接连接' : d.rssi !== null ? `${d.rssi} dBm` : ''}
                      </Text>
                    </View>
                    <Button
                      label={pendingDeviceId === d.id ? '连接中…' : '连接'}
                      variant="secondary"
                      size="small"
                      loading={pendingDeviceId === d.id}
                      onPress={() => void connect(d, modelNumber, iconKey)}
                    />
                  </Pressable>
                );
              })}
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
          ) : conn.connected ? (
            <Button label="完成" full onPress={close} style={styles.doneBtn} />
          ) : null}
          </ScrollView>
      </View>
    </Sheet>
  );
}

function ScanPulse() {
  const p = useSharedValue(0);
  const style = useAnimatedStyle(() => ({
    opacity: 0.28 * (1 - p.value),
    transform: [{scale: 0.84 + p.value * 0.36}],
  }));
  useEffect(() => {
    p.value = withRepeat(withTiming(1, {duration: dur.scanPulse, easing: easing.decel}), -1, false);
    return () => {
      cancelAnimation(p);
    };
  }, [p]);
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
}

const styles = StyleSheet.create({
  sheetBody: {flex: 1, position: 'relative', paddingHorizontal: space.l, paddingTop: space.s},
  top: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  scroll: {flexShrink: 1},
  body: {paddingBottom: space.s},
  radar: {alignSelf: 'center', width: 124, height: 124, alignItems: 'center', justifyContent: 'center', marginTop: space.s},
  pulse: {
    position: 'absolute',
    width: 116,
    height: 116,
    borderRadius: 58,
    borderWidth: 1.5,
    borderColor: colors.accent,
  },
  radarCore: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.accent,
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
  connError: {marginTop: space.s, padding: space.m, borderRadius: radius.md, backgroundColor: colors.panel2, borderWidth: 1, borderColor: colors.err},
  connErrorText: {lineHeight: 19},
  connErrorActions: {flexDirection: 'row', gap: space.s, marginTop: space.s},
  identityBox: {
    marginTop: space.s,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: colors.err,
    gap: space.xs,
  },
  identityText: {lineHeight: 18},
  identityActions: {flexDirection: 'row', gap: space.s, marginTop: space.s},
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
    width: 56,
    height: 56,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.panel2,
  },
  /* FX-2712：舞台背景做实，底层列表/tab 栏不透出。 */
  connectingRoot: {flex: 1, backgroundColor: colors.bg},
  connectingBackdrop: {...StyleSheet.absoluteFillObject, backgroundColor: colors.bg},
  /* FX-2712：机模中心由 connectStageLayout 按可用高度约 39% 计算并作为 top 传入。 */
  focusModelStage: {
    position: 'absolute',
    left: '50%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  focusDetails: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingHorizontal: space.l,
  },
  focusName: {maxWidth: 320, textAlign: 'center', lineHeight: 28},
  focusCode: {marginTop: 2, letterSpacing: 0.6},
  focusStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    marginTop: space.s,
    paddingHorizontal: space.l,
    paddingVertical: space.s,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
  },
  focusHint: {marginTop: space.m},
  stayButton: {marginTop: space.xl, alignSelf: 'center', minWidth: 200},
  stopButton: {marginTop: space.xl, alignSelf: 'center', minWidth: 200},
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
