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
import {ActivityIndicator, Linking, ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {BlurView} from '@react-native-community/blur';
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
import {isIOS} from '../design/platform';
import {dur} from '../design/motion';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {Icon} from '../ui/Icon';
import {Pressable} from '../ui/Pressable';
import {WatchModel} from '../ui/WatchModel';
import {Sheet} from '../ui/Sheet';
import {useToast} from '../ui/Toast';
import {watchConnection} from '../ble/connection';
import {useWatchConnection} from '../ble/useWatchConnection';
import {normalizeIdentity} from '../ble/watchIdentity';
import {scannedLabelOf} from '../ble/scanMatch';
import {resolveDeviceModelCode} from '../assets/deviceModels';
import type {ScannedDevice} from '../ble/transport';
import type {ConnectedWatch} from '../ble/session';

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
};

type FocusState = {
  id: string;
  name: string;
  modelNumber?: string;
  /** FX-2688：从被点击的列表行图标中心 → 面板中心做共享元素位移/缩放。 */
  origin?: {dx: number; dy: number; scale: number};
};
const FOCUS_WATCH_SIZE = 188;
const ROW_WATCH_SIZE = 52;

export function WatchConnectSheet({visible, onClose, onConnected, title = '连接手表', scanOnOpen = false, inline = false}: Props) {
  const insets = useSafeAreaInsets();
  const {width: windowWidth, height: windowHeight} = useWindowDimensions();
  const toast = useToast();
  const conn = useWatchConnection();
  const started = useRef(false);
  const deviceIconRefs = useRef<Record<string, View | null>>({});
  /** 点击连接时被放大的那只表（扫描行/记住的手表共用同一个共享元素动画）。 */
  const [focus, setFocus] = useState<FocusState | null>(null);
  const focusX = useSharedValue(0);
  const focusY = useSharedValue(0);
  const focusScale = useSharedValue(ROW_WATCH_SIZE / FOCUS_WATCH_SIZE);
  const focusOpacity = useSharedValue(0);
  const focusDetailOpacity = useSharedValue(0);
  const focusBackdrop = useSharedValue(0);
  const focusStyle = useAnimatedStyle(() => ({
    opacity: focusOpacity.value,
    transform: [
      {translateX: focusX.value},
      {translateY: focusY.value},
      {scale: focusScale.value},
    ],
  }));
  const focusDetailStyle = useAnimatedStyle(() => ({opacity: focusDetailOpacity.value}));
  const focusBackdropStyle = useAnimatedStyle(() => ({opacity: focusBackdrop.value}));

  useEffect(() => {
    if (!focus) {
      focusBackdrop.value = 0;
      return;
    }
    const origin = focus.origin;
    focusX.value = origin?.dx ?? 0;
    focusY.value = origin?.dy ?? 0;
    focusScale.value = origin?.scale ?? 0.38;
    focusOpacity.value = 0;
    focusDetailOpacity.value = 0;
    focusBackdrop.value = 0;
    focusBackdrop.value = withTiming(1, {duration: dur.normal});
    focusOpacity.value = withTiming(1, {duration: dur.normal});
    focusX.value = withSpring(0, {damping: 16, stiffness: 180, mass: 0.8});
    focusY.value = withSpring(0, {damping: 16, stiffness: 180, mass: 0.8});
    focusScale.value = withSpring(1, {damping: 15, stiffness: 170, mass: 0.8});
    focusDetailOpacity.value = withDelay(90, withTiming(1, {duration: dur.normal}));
  }, [focus, focusX, focusY, focusScale, focusOpacity, focusDetailOpacity, focusBackdrop]);

  /** 量出被点击行的机模图标中心，换算成相对全屏中心的起点；量不到就退回居中弹簧。 */
  const startFocus = (info: {id: string; name: string; modelNumber?: string}, iconKey: string) => {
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
          /* FX-2692：连接界面升为全屏，起点按窗口中心换算（沿用 sheetCx/sheetCy 变量名）。 */
          const sheetCx = windowWidth / 2;
          const sheetCy = windowHeight / 2;
          const iconCx = ix + iw / 2;
          const iconCy = iy + ih / 2;
          finish({
            dx: iconCx - sheetCx,
            dy: iconCy - sheetCy,
            scale: Math.max(0.2, Math.min(1, ROW_WATCH_SIZE / FOCUS_WATCH_SIZE)),
          });
        } catch {
          finish();
        }
      });
    } catch {
      finish();
    }
  };

  useEffect(() => {
    if (!visible) {
      started.current = false;
      setFocus(null);
      watchConnection.stopScan();
      return;
    }
    if (started.current) return;
    started.current = true;
    /* 对齐 Link：打开面板不自动连表。记住过手表 → 只显示「上次连过 · 直接连接」；
       没有任何记住设备（首次使用）或用户明确要求扫描时，才发起扫描。 */
    void watchConnection.refreshKnown().then(known => {
      if (scanOnOpen || !known.length) void watchConnection.startScan();
    });
  }, [visible, scanOnOpen]);

  const close = () => {
    watchConnection.stopScan();
    onClose();
  };

  const finishConnect = (info: ConnectedWatch) => {
    toast.show(`已连接 ${info.name}`, 'ok');
    onConnected?.(info);
    onClose();
  };

  const connect = async (device: ScannedDevice | {id: string; name: string}, modelNumber?: string, iconKey?: string) => {
    const remembered = watchConnection
      .getSnapshot()
      .known.find(k => normalizeIdentity(k.id) === normalizeIdentity(device.id));
    const info = {
      id: device.id,
      name: device.name || device.id,
      modelNumber: modelNumber || remembered?.modelNumber || '',
    };
    if (iconKey) startFocus(info, iconKey);
    else setFocus(info);
    const connected = await watchConnection.connect(device);
    if (!connected) {
      setFocus(null);
      const snap = watchConnection.getSnapshot();
      /* 身份不符：面板内显示「仍然连接 / 取消」确认条，不弹 toast（对齐 Link refuseIdentity）。 */
      if (!snap.identityMismatch && snap.error) toast.show(`连接失败：${snap.error}`, 'err');
      return;
    }
    setFocus(null);
    finishConnect(connected);
  };

  const connectAnyway = async () => {
    const info = await watchConnection.connectAnyway();
    if (!info) {
      const error = watchConnection.getSnapshot().error;
      if (error) toast.show(`连接失败：${error}`, 'err');
      return;
    }
    finishConnect(info);
  };

  const corosCount = conn.devices.filter(d => d.coros).length;
  const pinnedKnown = conn.known[0] ?? null;
  const pinnedId = pinnedKnown ? normalizeIdentity(pinnedKnown.id) : '';
  /* FX-2321（对齐 Link：只记住一只「上次连接的手表」= known[0]）：
     扫描结果里已经记住的那只不再重复列一次（它就在上面「连接过的手表」里）；同名不同 ID 的
     可疑设备仍会列出来，点击后走序列号身份校验 / 「仍然连接」确认。 */
  const listed = conn.devices
    .filter(d => d.coros && (!pinnedId || normalizeIdentity(d.id) !== pinnedId))
    .slice()
    .sort((a, b) => Number(Boolean(b.coros)) - Number(Boolean(a.coros)) || (b.rssi ?? -999) - (a.rssi ?? -999));
  const mismatch = conn.identityMismatch;
  /* FX-2692：连接时手表单独弹到全屏毛玻璃舞台上 —— 背景高斯模糊/磨砂、暖色光晕，
     不再在抽屉内容上叠一层半透明灰罩（旧版会把下面的按钮透出来、显得杂乱）。 */
  const focusOverlay = focus ? (
    <View style={styles.connectingRoot} accessibilityViewIsModal>
      <View pointerEvents="none" style={styles.connectingBackdrop}>
        {isIOS ? (
          <BlurView
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            blurType="ultraThinMaterialLight"
            blurAmount={26}
            reducedTransparencyFallbackColor={colors.bg}
          />
        ) : null}
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, focusBackdropStyle]}>
          <View style={[styles.connectingTint, !isIOS ? styles.connectingTintAndroid : null]} />
          <View style={styles.focusHalo} />
          <View style={styles.focusHaloCore} />
        </Animated.View>
      </View>
      <Animated.View style={[styles.focusModelStage, focusStyle]}>
        <WatchModel size={FOCUS_WATCH_SIZE} deviceName={focus.name} modelNumber={focus.modelNumber} />
      </Animated.View>
      <Animated.View style={[styles.focusDetails, focusDetailStyle]}>
        <Text variant="title" weight="800" numberOfLines={1} style={styles.focusName}>
          {scannedLabelOf(focus.id, focus.name)}
        </Text>
        <View style={styles.focusStatus}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text variant="secondary" weight="600" color="muted">
            {resolveDeviceModelCode({deviceName: focus.name, modelNumber: focus.modelNumber}) ? '正在连接…' : '正在连接并识别型号…'}
          </Text>
        </View>
        <Text variant="caption" color="muted2" align="center" style={styles.focusHint}>
          请把手表放在手机旁边，保持蓝牙开启
        </Text>
      </Animated.View>
    </View>
  ) : null;

  return (
    <Sheet inline={inline} visible={visible} onClose={close} heightRatio={0.78} overlay={focusOverlay}>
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
                {conn.scanning
                  ? `正在扫描…（${corosCount} 台高驰）`
                  : conn.known.length
                    ? '点「连接过的手表」直接连；要换表再扫描附近手表'
                    : '把手表放在手机旁边即可'}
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
                <Button label="关闭" variant="ghost" size="small" onPress={close} />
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

          {!mismatch && conn.known.length ? (
            <View style={styles.knownBox}>
              <Text variant="label" color="muted2">
                连接过的手表（不用扫描，直接连）
              </Text>
              {conn.known.slice(0, 1).map(k => {
                const busy = conn.connectingId === k.id;
                const iconKey = `known:${normalizeIdentity(k.id)}`;
                const knownModel = Boolean(resolveDeviceModelCode({deviceName: k.name, modelNumber: k.modelNumber}));
                return (
                  <Pressable
                    key={k.id}
                    scaleTo={0.98}
                    disabled={Boolean(conn.connectingId)}
                    onPress={() => void connect({id: k.id, name: k.name}, k.modelNumber, iconKey)}
                    style={styles.row}>
                    <View
                      ref={el => { deviceIconRefs.current[iconKey] = el; }}
                      collapsable={false}
                      style={styles.deviceIcon}>
                      <WatchModel size={ROW_WATCH_SIZE} deviceName={k.name} modelNumber={k.modelNumber} />
                    </View>
                    <View style={styles.rowMeta}>
                      <Text variant="caption" weight="600" numberOfLines={1}>
                        {k.name || k.id}
                      </Text>
                      <Text variant="label" color="muted2" numberOfLines={1}>
                        {busy ? '正在连接…' : knownModel ? '上次连过 · 直接连接' : '上次连过 · 连接后识别型号'}
                      </Text>
                    </View>
                    <Icon name="chevronRight" size={16} color="muted2" />
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {!conn.connected && !mismatch ? (
            <View style={styles.list}>
              {listed.map(d => {
                const iconKey = `scan:${normalizeIdentity(d.id)}`;
                const modelNumber = conn.known.find(k => normalizeIdentity(k.id) === normalizeIdentity(d.id))?.modelNumber;
                const modelKnown = Boolean(resolveDeviceModelCode({deviceName: d.name, modelNumber}));
                return (
                  <Pressable
                    key={d.id}
                    scaleTo={0.98}
                    disabled={Boolean(conn.connectingId)}
                    onPress={() => void connect(d, modelNumber, iconKey)}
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
                        {d.rssi !== null ? `${d.rssi} dBm` : '信号未知'}
                        {modelKnown ? '' : ' · 连接后识别型号'}
                      </Text>
                    </View>
                    <Button
                      label={conn.connectingId === d.id ? '连接中…' : '连接'}
                      variant="secondary"
                      size="small"
                      loading={conn.connectingId === d.id}
                      onPress={() => void connect(d, modelNumber, iconKey)}
                    />
                  </Pressable>
                );
              })}
              {!listed.length ? (
                <Text variant="caption" color="muted2" align="center" style={styles.hint}>
                  {conn.scanning
                    ? '正在扫描…'
                    : conn.scanElapsed
                      ? '没有扫到手表：确认手表已开机、放在手机旁边，然后再试一次。'
                      : conn.known.length
                        ? '点「扫描附近手表」查找其他手表'
                        : '正在扫描…'}
                </Text>
              ) : null}
              {!conn.scanning ? (
                <Button
                  label={conn.known.length ? '扫描附近手表' : '重新扫描'}
                  variant="secondary"
                  full
                  onPress={() => void watchConnection.startScan()}
                  style={styles.rescan}
                />
              ) : null}
              {listed.length ? (
                <Text variant="label" color="muted2" align="center" style={styles.unknownHint}>
                  认不出型号的手表会先显示通用占位，连上读到型号后自动换成真实机模。
                </Text>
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

function ScanPulse({delay}: {delay: number}) {
  const p = useSharedValue(0);
  const style = useAnimatedStyle(() => ({
    opacity: 0.45 * (1 - p.value),
    transform: [{scale: 0.5 + p.value * 0.9}],
  }));
  useEffect(() => {
    p.value = withDelay(delay, withRepeat(withTiming(1, {duration: dur.scanPulse}), -1, false));
    return () => {
      cancelAnimation(p);
    };
  }, [delay, p]);
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
}

const styles = StyleSheet.create({
  sheetBody: {flex: 1, position: 'relative', paddingHorizontal: space.l, paddingTop: space.s},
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
  connectingRoot: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  connectingBackdrop: {...StyleSheet.absoluteFillObject},
  connectingTint: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(255,248,239,0.42)'},
  connectingTintAndroid: {backgroundColor: 'rgba(255,248,239,0.9)'},
  focusHalo: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 288,
    height: 288,
    marginLeft: -144,
    marginTop: -144,
    borderRadius: 144,
    backgroundColor: 'rgba(255,90,31,0.07)',
    borderWidth: 1,
    borderColor: colors.accentPill,
  },
  focusHaloCore: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 232,
    height: 232,
    marginLeft: -116,
    marginTop: -116,
    borderRadius: 116,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  /* FX-2688：机模从被点的列表行图标位置/大小（52px）弹性飞到全屏中心（188px）。 */
  focusModelStage: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: FOCUS_WATCH_SIZE,
    height: FOCUS_WATCH_SIZE,
    marginLeft: -FOCUS_WATCH_SIZE / 2,
    marginTop: -FOCUS_WATCH_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  focusDetails: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    marginTop: FOCUS_WATCH_SIZE / 2 + space.l,
    alignItems: 'center',
    paddingHorizontal: space.l,
  },
  focusName: {maxWidth: 300, textAlign: 'center'},
  focusStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    marginTop: space.s,
    paddingHorizontal: space.l,
    paddingVertical: space.s,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.78)',
  },
  focusHint: {marginTop: space.m},
  unknownHint: {marginTop: space.s, lineHeight: 17},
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
