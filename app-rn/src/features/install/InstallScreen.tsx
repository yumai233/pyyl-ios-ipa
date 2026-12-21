/**
 * InstallScreen —— 「安装到手表」独立一屏（FX-2196 / FX-2197）。
 *
 * 站长 2026-12-12：
 *   · 槽位必须对齐：5 × 2 网格、左右留白一致、编号不许折行；
 *   · 发送动画要好看：圆圈里放**表盘封面**，数字用滚轮（odometer）滚动，宽度不抖；
 *   · 装完不要再显示 100%：打一个动态的勾，写「已安装 + 表盘名字」，
 *     下面一句「去手表上看看吧」。
 */
import {BackButton} from '../../ui/BackButton';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Image, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import Animated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, {Path} from 'react-native-svg';
import {colors, radius, space} from '../../design/tokens';
import {dur, easing, motionMs} from '../../design/motion';
import {Text} from '../../ui/Text';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Pressable} from '../../ui/Pressable';
import {WatchIcon} from '../../ui/WatchIcon';
import {WatchModel} from '../../ui/WatchModel';
import {RollingDigits} from '../../ui/RollingDigits';
import {bleSession} from '../../ble/session';
import {auth} from '../../ble/auth';
import {files} from '../../data/local/files';
import {getDraft} from '../../data/local/drafts';
import {kv} from '../../data/local/kv';
import {listSlotFaces, rememberSlotFace, type SlotFace} from '../../data/local/slotFaces';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';
import {CorosLoginModal} from '../editor-pro/ui/CorosLoginModal';
import {useWatchConnection} from '../../ble/useWatchConnection';
import type {InstallPhase} from '../../ble/transport';
import type {RootStackParamList} from '../../app/navigation/types';
import {trackInstallStep} from '../../app/appStats';
import {sha256Hex} from '../../engine/sha256';
import {
  INSTALL_VERIFICATION,
  LEGACY_PACKAGE_TARGET_PREFIX,
  PACKAGE_META_PREFIX,
  classifyInstallError,
  verifyCacheHandoff,
} from '../../../../src/watchfaces/editor/InstallHandoff.mjs';

const EMPTY = 0xffffffff;
const slotEmpty = (id: number | undefined) => id === undefined || (id >>> 0) === EMPTY;

type Stage = 'choose' | 'sending' | 'done';

export function InstallScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Install'>>();
  const designId = route.params?.designId ?? '';
  const watchKey = String(route.params?.key || designId || '').slice(0, 64);
  const insets = useSafeAreaInsets();
  const conn = useWatchConnection();
  const transport = bleSession.transport;

  /* FX-2318（站长）：上架作品「上架是什么，安装在用户设备上就是什么样」——
     市场/别人作品安装屏不能改名（只读展示上架名）；只有自己的作品/改编稿允许重命名。 */
  const allowRename = route.params?.allowRename === true;
  const initialName = String(route.params?.name || '').trim();
  const [name, setName] = useState(
    initialName === '未命名表盘' ? (allowRename ? '' : initialName) : initialName,
  );
  const cleanName = name.trim();
  const nameReady = Boolean(cleanName) && cleanName !== '未命名表盘';
  const coverUrl = route.params?.coverUrl;
  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsError, setSlotsError] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selected, setSelected] = useState(0);
  const [stage, setStage] = useState<Stage>('choose');
  const [pct, setPct] = useState(0);
  /** Link 同款阶段：auth → slot → transfer → verify（安装屏只负责发送，安装包在进屏前已准备好）。 */
  const [sendPhase, setSendPhase] = useState<InstallPhase>('auth');
  const [autoPending, setAutoPending] = useState(route.params?.autoStart === true);
  const [error, setError] = useState('');
  /* 第 16 轮：区分「传输已被手表确认」与「槽位清单已看到新 faceId」——都不是屏幕显示正确的证明。 */
  const [verification, setVerification] = useState('');
  const [warn, setWarn] = useState('');
  const [cancelRequested, setCancelRequested] = useState(false);
  const cancelRef = useRef(false);
  const [scanVisible, setScanVisible] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  /* FX-2199：我们装过的槽位自己记（手表只回 faceId，读不出封面）。 */
  const [savedFaces, setSavedFaces] = useState<Record<number, SlotFace>>({});
  /* 2026-12-15：读槽位会做 SystemBind 认证，只允许最后一次读取写回状态（避免旧请求覆盖新结果）。 */
  const loadSeq = useRef(0);

  useEffect(() => {
    if (name) return;
    void getDraft(designId)
      .then(d => {
        const loaded = String(d?.design?.name || '').trim();
        if (loaded && loaded !== '未命名表盘') setName(loaded);
      })
      .catch(() => {});
  }, [designId, name]);

  const connected = Boolean(conn.connected);
  const connectedTargetId = conn.connected?.target?.id || '';

  const loadSlots = useCallback(async () => {
    if (!bleSession.connected) return;
    const seq = ++loadSeq.current;
    setLoadingSlots(true);
    setSlotsError('');
    try {
      const ids = await transport.readSlots();
      if (seq !== loadSeq.current) return;
      setSlots(ids);
      const firstEmpty = ids.findIndex(slotEmpty);
      setSelected(firstEmpty >= 0 ? firstEmpty : 0);
      setLoadingSlots(false);
      const deviceId = bleSession.connected?.id || '';
      void listSlotFaces(deviceId).then(faces => {
        if (seq === loadSeq.current) setSavedFaces(faces);
      }).catch(() => {});
    } catch (e) {
      if (seq !== loadSeq.current) return;
      /* 2026-12-15（对齐 Link）：读槽位失败时绝不能造 10 个假空槽让用户乱装 ——
         用户会以为槽位 1 是空的，实际覆盖了别的表盘；现在保留错误原因并要求重试。 */
      setSlots(null);
      const msg = e instanceof Error ? e.message : '读不到手表上的槽位';
      const code = (e as {code?: string})?.code || '';
      trackInstallStep('slot_fail', {
        ok: false,
        mode: 'ble',
        message: code ? `${code}: ${msg}` : msg,
        watchfaceId: watchKey,
        firmwareType: bleSession.connected?.target?.id || '',
      });
      const needCoros = code === 'BLE_AUTH_REQUIRED' || /COROS_LOGIN|高驰账号|还没有登录/.test(msg);
      if (needCoros) {
        /* 首次装表还没登录高驰：直接弹登录，不再让用户卡在「读不到槽位」重试。 */
        setSlotsError('');
        setBindOpen(true);
      } else {
        setSlotsError(msg);
      }
    } finally {
      if (seq === loadSeq.current) setLoadingSlots(false);
    }
  }, [transport, watchKey]);

  useFocusEffect(
    useCallback(() => {
      if (connected) void loadSlots();
    }, [connected, loadSlots]),
  );

  const usedCount = useMemo(
    () => (slots ? slots.filter(id => !slotEmpty(id)).length : 0),
    [slots],
  );
  const selectedEmpty = slotEmpty(slots?.[selected]);

  const install = useCallback(
    async (slot: number) => {
      if (stage === 'sending') return;
      const trackTarget = bleSession.connected?.target?.id || '';
      const track = (st: string, opts: {ok?: boolean; ms?: number; message?: string} = {}) =>
        trackInstallStep(st, {...opts, mode: 'ble', watchfaceId: watchKey, firmwareType: trackTarget});
      if (!nameReady) {
        track('blocked_name', {ok: false, message: allowRename ? 'missing_name' : 'missing_published_name'});
        setError(
          allowRename
            ? '请先在「表盘名称」里填一个名字，再安装到手表。'
            : '缺少表盘名称，无法安装到手表。',
        );
        return;
      }
      /* FX-2658：蓝牙没连上绝不允许开始发送（以前断连/空连接直接进传输层会闪退）。 */
      if (!bleSession.connected || !transport.isConnected) {
        track('blocked_disconnected', {ok: false, message: 'no_ble_connection'});
        setError('还没有连接手表，请先连接蓝牙后再安装。');
        setScanVisible(true);
        return;
      }
      /* 2026-12-15：会话可能还在从本机固化凭据恢复（冷启动/刚连上）——
         先等 restore 再判断，别明明登录过了还弹「登录高驰」。 */
      if (!auth.isLoggedIn()) await auth.restore().catch(() => false);
      if (!auth.isLoggedIn()) {
        track('blocked_login', {ok: false, message: 'coros_login_required'});
        setBindOpen(true);
        return;
      }
      setSelected(slot);
      setError('');
      setWarn('');
      setVerification('');
      setCancelRequested(false);
      cancelRef.current = false;
      /* FX-2323（对齐 Link）：进入本屏前安装包已经下载/编译好；这里只有发送 + 核对一条进度。
         进度弧 0..100 完全按 BLE 真实 sent/total（每发完一块推进），不再混入下载/编译阶段。 */
      setStage('sending');
      setPct(0);
      setSendPhase('auth');
      const sendStartedAt = Date.now();
      let lastPhase = '';
      track('send_start', {ok: true, message: `slot=${slot};target=${trackTarget}`});
      try {
        const bin = await files.readPackage(designId);
        if (!bin) throw new Error('安装包还没准备好，请返回作品页重新点「安装」');
        /* 第 16 轮：交给传输层之前核对「缓存包 → 当前手表目标 → 摘要」，旧缓存（别的机型）/损坏缓存
           在写任何 BLE 数据之前就拒绝；封装（HF 文件头/块头）由传输层按共享计划生成，与净载荷分开算摘要。 */
        const digest = sha256Hex(bin);
        const meta = await kv.get<Record<string, any>>(`${PACKAGE_META_PREFIX}${designId}`).catch(() => null);
        const legacyTarget = await kv.get<string>(`${LEGACY_PACKAGE_TARGET_PREFIX}${designId}`).catch(() => '');
        const handoff = verifyCacheHandoff({
          meta,
          legacyTarget: legacyTarget || '',
          currentTargetId: trackTarget,
          bytes: bin,
          sha256: digest,
        });
        if (!handoff.ok) {
          const stale = new Error(handoff.message) as Error & {code?: string};
          stale.code = handoff.code;
          throw stale;
        }
        track('handoff_checked', {
          ok: true,
          message: `target=${trackTarget || 'unknown'};sha256=${digest};bytes=${bin.length};meta=${meta?.version || 'legacy'};slot=${slot}`,
        });
        /* 2026-12-15（对齐 Link）：把加载槽位时的 faceId 作为预期值交给传输层，
           写入前再读一次槽位，若期间被手表/别的 App 改了就不覆盖；占用槽必须确认覆盖。 */
        const slotId = (slots?.[slot] ?? EMPTY) >>> 0;
        const result = await transport.syncWatchface(bin, {
          replaceSlot: slot,
          expectedFaceId: slotId === EMPTY ? null : slotId,
          replaceExisting: slotId !== EMPTY,
          /* 2026-12-18：槽位刚在进屏时读过，直接交下去，省一次 0x96 往返。 */
          knownSlots: slots ?? undefined,
          shouldCancel: () => cancelRef.current,
          onStage: phase => {
            setSendPhase(phase);
            if (phase !== lastPhase) {
              lastPhase = phase;
              track(`phase_${phase}`, {ok: true});
            }
          },
          onProgress: (sent, total) => {
            const ratio = total > 0 ? Math.max(0, Math.min(1, sent / total)) : 0;
            setPct(Math.max(0, Math.min(100, Math.round(ratio * 100))));
          },
        });
        const resultAny = result as unknown as Record<string, any>;
        const confirmKind = String(resultAny.verification || INSTALL_VERIFICATION.INVENTORY);
        /* 2026-12-18（提速取证）：把吞吐和链路优先级一起写进埋点。
           以前只有总耗时，看不出「是不是一个连接间隔只发一个包」，也没法证明 HIGH 是否真的生效。 */
        const spendMs = Date.now() - sendStartedAt;
        const netBytes = Number(resultAny.fileBytes ?? 0) || 0;
        const kbs = spendMs > 0 && netBytes > 0 ? Math.round((netBytes / (spendMs / 1000)) / 1024) : 0;
        const prio = transport.connectionProfile?.priority || 'unknown';
        track('send_ok', {
          ok: true,
          ms: spendMs,
          message: `verification=${confirmKind};slot=${result.slot};sha256=${digest};wrapper=${resultAny.fileBytes ?? 0};blocks=${resultAny.blockCount ?? 0};resends=${resultAny.resends ?? 0};kbs=${kbs};prio=${prio}`,
        });
        setPct(100);
        setVerification(confirmKind);
        const deviceId = bleSession.connected?.id || '';
        /* 2026-12-15：安装页没带 coverUrl 时，从草稿里补封面（完整编辑器/旧入口都能记住槽位图）。 */
        let coverForSlot = String(coverUrl || '');
        if (!coverForSlot) {
          const draft = await getDraft(designId).catch(() => null);
          const fromDraft = String((draft?.design as Record<string, any> | undefined)?.coverUri || '');
          if (fromDraft) coverForSlot = fromDraft;
        }
        /* 第 16 轮：本机附属记录保存失败不再静默吞掉 —— 单独留痕并在完成页明确提示，但不抹掉已经确认的安装结果。 */
        const warnings: string[] = [];
        try {
          await rememberSlotFace(deviceId, slot, {designId, name: cleanName, coverUrl: coverForSlot, faceId: result.faceId});
        } catch (e) {
          warnings.push('槽位封面记录');
          track('slot_meta_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
        }
        /* FX-2237al：「已装到手表」标记只在这里写（简易编辑器回来时据此显示）。 */
        try {
          await kv.set(`installed:design:${designId}`, new Date().toISOString());
        } catch (e) {
          warnings.push('已安装标记');
          track('installed_mark_fail', {ok: false, message: e instanceof Error ? e.message : String(e)});
        }
        if (warnings.length) setWarn(`手表已确认这个槽位，但本机${warnings.join('、')}没保存成功；不影响手表上的表盘。`);
        setStage('done');
      } catch (e) {
        const info = classifyInstallError(e);
        track(info.trackStep, {
          ok: false,
          ms: Date.now() - sendStartedAt,
          message: `${info.code || info.kind}: ${info.message}`,
        });
        if (info.kind === 'cancelled') setError('已取消发送，安装没有完成。请重新连接手表后再试。');
        else if (info.kind === 'disconnected') setError('传输中手表断开了，安装没有完成。请重新连接后重试。');
        else if (info.kind === 'timeout') setError(`传输超时，安装没有完成：${info.message}`);
        else setError(info.message);
        setStage('choose');
        setCancelRequested(false);
        /* 如果还没开始写块就失败（认证 / 槽位已变），链路还在：立即重读槽位让用户看到最新状态。 */
        if (bleSession.connected) void loadSlots();
      }
    },
    [allowRename, cleanName, coverUrl, designId, loadSlots, nameReady, slots, stage, transport, watchKey],
  );


  /* FX-2318：详情页点「安装」→ 安装屏直接开跑同一条进度弧。
     只在连着手表、槽位已读到、且存在空槽位时自动开始；不自动覆盖已占用槽位
     （10 个槽位全满仍由用户点选 + 覆盖确认，避免装错/误覆盖）。 */
  useEffect(() => {
    if (!autoPending) return;
    if (stage !== 'choose' || !connected || !slots || loadingSlots || slotsError) return;
    if (!nameReady) return;
    const firstEmpty = slots.findIndex(slotEmpty);
    if (firstEmpty < 0) {
      setAutoPending(false);
      return;
    }
    setAutoPending(false);
    setSelected(firstEmpty);
    void install(firstEmpty);
  }, [autoPending, connected, install, loadingSlots, nameReady, slots, slotsError, stage]);

  /** FX-2203：覆盖确认交给系统对话框（Android Material / iOS 原生 Alert），不再自绘一层 Sheet。 */
  const confirmOverwrite = (index: number) => {
    if (!nameReady) {
      setError(
        allowRename
          ? '请先在「表盘名称」里填一个名字，再覆盖安装。'
          : '缺少表盘名称，无法覆盖安装。',
      );
      return;
    }
    Alert.alert(
      `覆盖槽位 ${index + 1} 上的表盘？`,
      '那个槽位现在的表盘会被新表盘替换，无法撤销。',
      [
        {text: '取消', style: 'cancel'},
        {text: `覆盖并安装到槽位 ${index + 1}`, style: 'destructive', onPress: () => void install(index)},
      ],
    );
  };

  const pickSlot = (index: number) => {
    if (stage === 'sending') return;
    if (!slots || index < 0 || index >= slots.length) return;
    if (slotEmpty(slots[index])) {
      setSelected(index);
      return;
    }
    setSelected(index);
    confirmOverwrite(index);
  };

  const title = nameReady ? `安装 ${cleanName}` : '安装表盘';
  const sendingTitle =
    sendPhase === 'transfer'
      ? `正在发送到槽位 ${selected + 1}`
      : sendPhase === 'slot'
        ? '正在读取手表槽位…'
        : sendPhase === 'auth'
          ? '正在确认手表授权…'
          : '正在准备发送…';
  const sendingHint = '请保持应用打开，不要退出。';

  if (stage === 'sending' || stage === 'done') {
    return (
      <View style={[styles.root, {paddingTop: insets.top + space.s}]}>
        <View style={styles.simpleHead}>
          {stage === 'done' ? <BackButton onPress={() => nav.goBack()} /> : <View style={styles.backBtn} />}
          <Text variant="secondary" weight="700">
            {stage === 'done' ? '安装完成' : '正在发送'}
          </Text>
          <View style={styles.backBtn} />
        </View>

        <View style={styles.sendingBody}>
          <InstallDial
            stage={stage}
            pct={pct}
            coverUrl={coverUrl}
            modelNumber={conn.connected?.info?.modelNumber}
            deviceName={conn.connected?.name}
            targetHardware={conn.connected?.target?.hardware}
          />

          {stage === 'done' ? (
            <>
              <Text variant="title" weight="700" align="center" style={styles.sendingTitle}>
                已安装{nameReady ? `「${cleanName}」` : '表盘'}
              </Text>
              <Text variant="caption" color="muted" align="center" style={styles.sendingMeta}>
                已发送完成，请到手表上确认实际显示。
              </Text>
              {warn ? (
                <Text variant="caption" color="warn" align="center" style={styles.sendingMeta}>
                  {warn}
                </Text>
              ) : null}
              <Button label="完成" full onPress={() => nav.goBack()} style={styles.doneBtn} />
            </>
          ) : (
            <>
              <Text variant="title" weight="700" align="center" style={styles.sendingTitle}>
                {sendingTitle}
              </Text>
              <Text variant="label" color="muted2" align="center" style={styles.sendingHint}>
                {sendingHint}
              </Text>
              <Button
                label={cancelRequested ? '正在取消…' : '取消发送'}
                variant="secondary"
                full
                disabled={cancelRequested}
                onPress={() => {
                  if (cancelRequested) return;
                  cancelRef.current = true;
                  setCancelRequested(true);
                  trackInstallStep('cancel_request', {
                    ok: true,
                    mode: 'ble',
                    watchfaceId: watchKey,
                    firmwareType: connectedTargetId,
                  });
                }}
                style={styles.cancelBtn}
              />
            </>
          )}
        </View>
      </View>
    );
  }

  const rows = [0, 1].map(row => [0, 1, 2, 3, 4].map(col => row * 5 + col));

  return (
    <View style={[styles.root, {paddingTop: insets.top + space.s}]}>
      <View style={styles.simpleHead}>
        <BackButton onPress={() => nav.goBack()} />
        <Text variant="secondary" weight="700" numberOfLines={1} style={styles.headTitle}>
          {title}
        </Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView
        contentContainerStyle={{paddingHorizontal: space.screenPadding, paddingBottom: insets.bottom + 56}}
        showsVerticalScrollIndicator={false}>
        {/* FX-2689（站长）：卡片顺序固定为「真机图 → 表盘名字 → 槽位 → 直接安装」。 */}
        {conn.connected ? (
          <View style={styles.targetHero}>
            <WatchModel
              size={172}
              modelNumber={conn.connected.info?.modelNumber}
              deviceName={conn.connected.name}
              targetHardware={conn.connected.target?.hardware}
              faceUri={coverUrl}
            />
          </View>
        ) : (
          <View style={styles.connectCard}>
            <View style={styles.connectIcon}>
              <WatchIcon size={34} color={colors.muted2} />
            </View>
            <Text variant="secondary" weight="700" align="center">
              还没有连接手表
            </Text>
            <Text variant="caption" color="muted" align="center" style={styles.connectHint}>
              把手表放在手机旁边，直接在这里连接。
            </Text>
            <Button label="查找我的手表" full onPress={() => setScanVisible(true)} />
          </View>
        )}

        {/* FX-2689：名称卡始终排第二；自己的作品/改编稿可改名，市场作品按上架名只读展示。 */}
        <View style={styles.nameCard}>
          <View style={styles.nameHead}>
            <Icon name="text" size={18} color={!nameReady && allowRename ? colors.err : colors.accent} />
            <Text variant="secondary" weight="700">
              表盘名
            </Text>
          </View>
          {allowRename ? (
            <TextInput
              value={name}
              onChangeText={value => {
                setName(value);
                if (error) setError('');
              }}
              placeholder="输入表盘名"
              placeholderTextColor={colors.muted2}
              maxLength={40}
              style={[styles.nameInput, !nameReady && styles.nameInputMissing]}
              accessibilityLabel="表盘名"
            />
          ) : (
            <View style={styles.nameReadonly}>
              <Text variant="secondary" weight="700" numberOfLines={1}>
                {cleanName || initialName || '未命名表盘'}
              </Text>
            </View>
          )}
          <Text variant="label" color={nameReady ? 'muted2' : 'err'} style={styles.nameHint}>
            {allowRename
              ? (nameReady
                ? '安装后，手表槽位和「我的表盘」都会用这个名字；自己的作品可以在这里改名。'
                : '先给它起个名字，再安装。')
              : '按上架名称安装（市场作品不可改名）。'}
          </Text>
        </View>

        {conn.connected ? (
          <>
            <Text variant="caption" color="muted" style={styles.lead}>
              选择在 {conn.connected.target?.label || conn.connected.name} 上的安装位置。
            </Text>
            <View style={styles.slotCard}>
              {slots ? (
                rows.map((row, rowIndex) => (
                  <View key={`row-${rowIndex}`} style={[styles.slotRow, rowIndex === 0 && styles.slotRowGap]}>
                    {row.map(index => {
                      /* 手表只报告了 N 个槽位时，不显示/不响应超出 N 的格子（否则会误点不存在的槽位）。 */
                      if (slots && index >= slots.length) {
                        return <View key={index} style={styles.slotCell} />;
                      }
                      const occupied = !slotEmpty(slots[index]);
                      const on = selected === index;
                      /* 本地记的封面只在「槽位里还是那个 faceId」时才可信。 */
                      const saved = savedFaces[index];
                      const savedValid =
                        Boolean(saved?.coverPath) &&
                        (!saved?.faceId || (slots[index] >>> 0) === (saved.faceId >>> 0));
                      return (
                        <Pressable
                          key={index}
                          onPress={() => pickSlot(index)}
                          scaleTo={0.95}
                          accessibilityLabel={`槽位 ${index + 1}${occupied ? '，已占用' : '，空'}`}
                          style={styles.slotCell}>
                          <View
                            style={[
                              styles.slotCircle,
                              occupied ? styles.slotUsed : styles.slotEmpty,
                              on && styles.slotOn,
                            ]}>
                            {occupied ? (
                              savedValid ? (
                                <Image
                                  source={{uri: `file://${saved!.coverPath}`}}
                                  style={styles.slotCover}
                                  resizeMode="cover"
                                />
                              ) : (
                                <WatchIcon size={24} color={colors.text} />
                              )
                            ) : (
                              <Icon name="plus" size={20} color={on ? colors.accent : colors.muted2} />
                            )}
                          </View>
                          <Text
                            variant="label"
                            numberOfLines={1}
                            allowFontScaling={false}
                            color={on ? 'accent' : 'muted2'}
                            weight={on ? '700' : '600'}
                            style={styles.slotNo}>
                            {index + 1}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ))
              ) : loadingSlots ? (
                <View style={styles.slotLoading}>
                  <ActivityIndicator size="small" color={colors.accent} />
                  <Text variant="label" color="muted2" style={styles.slotLoadingText}>
                    正在读取手表槽位…
                  </Text>
                </View>
              ) : (
                <View style={styles.slotLoading}>
                  <WatchIcon size={24} color={colors.muted2} />
                  <Text variant="label" color="err" style={styles.slotLoadingText}>
                    暂时读不到手表槽位，请先重试读取
                  </Text>
                </View>
              )}
            </View>

            {slotsError ? (
              <>
                <Text variant="caption" color="err" style={styles.slotNote}>
                  {slotsError}
                </Text>
                {!loadingSlots ? (
                  <Button
                    label="重试读取槽位"
                    full
                    variant="secondary"
                    onPress={() => void loadSlots()}
                    style={styles.retrySlots}
                  />
                ) : null}
              </>
            ) : slots ? (
              <Text variant="caption" color={selectedEmpty ? 'muted' : 'warn'} style={styles.slotNote}>
                {selectedEmpty
                  ? `槽位 ${selected + 1} 为空，不会替换手表上的任何表盘。`
                  : `槽位 ${selected + 1} 已经有表盘，安装会覆盖它。`}
              </Text>
            ) : null}
            {slots && !slotsError && usedCount >= slots.length ? (
              <Text variant="label" color="muted2" style={styles.fullNote}>
                这 ${slots.length} 个槽位都占满了 —— 直接点一个槽位就能用新表盘替换它，不需要先删表盘。
              </Text>
            ) : null}
            {/* FX-2689：槽位选完，紧接着就是安装动作（不再在屏幕底部另挂一条固定的 footer）。 */}
            <Button
              label={selectedEmpty ? `安装到槽位 ${selected + 1}` : `覆盖槽位 ${selected + 1} 的表盘`}
              full
              loading={loadingSlots}
              disabled={!slots || Boolean(slotsError) || loadingSlots || !nameReady}
              onPress={() => (selectedEmpty ? void install(selected) : confirmOverwrite(selected))}
              style={styles.installAction}
            />
          </>
        ) : null}

        {error ? (
          <Text variant="label" color="err" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </ScrollView>

      <WatchConnectSheet
        visible={scanVisible}
        onClose={() => setScanVisible(false)}
        onConnected={() => {
          setScanVisible(false);
          void loadSlots();
        }}
      />

      <CorosLoginModal
        visible={bindOpen}
        onClose={() => setBindOpen(false)}
        onBound={() => {
          setBindOpen(false);
          /* 一键安装 / 还没读到槽位：登录后先重新读槽位（再按 autoPending 自动开跑或让用户选槽）；
             槽位已读到、只是安装时发现没登录的情况，则直接继续装用户选中的槽位。 */
          if (autoPending || !slots) {
            void loadSlots();
            return;
          }
          void install(selected);
        }}
      />
    </View>
  );
}

/**
 * FX-2689：安装动画 = 真实机模居中 + 屏孔内「置灰表盘 / 水位上升彩色表盘 / 居中百分比」。
 * - 屏孔底下是置灰的待安装表盘预览；
 * - 水位从下往上升，水位以下的表盘是有颜色的，水面有湍湍流动的双层水波；
 * - 百分比数字在表盘正中，百分号静止；不再画外侧橙色进度环，也没有勾/光晕/阴影层。
 */
const FACE_ART_SCREEN = 2040;
const FACE_ART_FACE = 820;

function InstallDial({
  stage,
  pct,
  coverUrl,
  modelNumber,
  deviceName,
  targetHardware,
}: {
  stage: Stage;
  pct: number;
  coverUrl?: string;
  modelNumber?: string;
  deviceName?: string;
  targetHardware?: string;
}) {
  const {width: windowWidth} = useWindowDimensions();
  const watchSize = Math.max(220, Math.min(300, Math.round(windowWidth * 0.8)));
  const faceSize = (watchSize * FACE_ART_FACE) / FACE_ART_SCREEN;
  const numberFont = Math.max(30, Math.min(48, Math.round(faceSize * 0.4)));
  const progress = useSharedValue(0);

  useEffect(() => {
    /* 进度按「当前值 → 新值」补间，水位/颜色跟着真实百分比连续上涨。 */
    const target = stage === 'done' ? 1 : Math.max(0, Math.min(100, pct)) / 100;
    progress.value = withTiming(target, {
      duration: motionMs(stage === 'done' ? 280 : 320),
      easing: stage === 'done' ? easing.decel : easing.standard,
    });
  }, [pct, progress, stage]);

  return (
    <View style={styles.dialBlock}>
      <View style={{width: watchSize, height: watchSize}}>
        <WatchModel
          size={watchSize}
          modelNumber={modelNumber}
          deviceName={deviceName}
          targetHardware={targetHardware}
          faceUri={coverUrl}
          renderFaceOverlay={({width, height}) => (
            <InstallWaterOverlay
              width={width}
              height={height}
              progress={progress}
              coverUrl={coverUrl}
              numberFont={numberFont}
              showNumber={stage !== 'done'}
              pct={pct}
            />
          )}
        />
      </View>
    </View>
  );
}

function InstallWaterOverlay({
  width,
  height,
  progress,
  coverUrl,
  numberFont,
  showNumber,
  pct,
}: {
  width: number;
  height: number;
  progress: SharedValue<number>;
  coverUrl?: string;
  numberFont: number;
  showNumber: boolean;
  pct: number;
}) {
  const fillStyle = useAnimatedStyle(() => ({
    height: Math.max(0, Math.min(height, height * progress.value)),
  }));
  return (
    <View style={[styles.waterStage, {width, height, borderRadius: width / 2}]}>
      {/* 置灰的表盘预览：留在水下彩色层后面。 */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.greyWash]} />
      <Animated.View pointerEvents="none" style={[styles.waterClip, {width}, fillStyle]}>
        {coverUrl ? (
          <Image
            source={{uri: coverUrl}}
            style={{position: 'absolute', left: 0, bottom: 0, width, height}}
            resizeMode="cover"
          />
        ) : (
          <View style={[StyleSheet.absoluteFill, styles.waterColorFallback]} />
        )}
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.waterTint]} />
        <WaterWaves width={width} />
      </Animated.View>
      {showNumber ? (
        <View pointerEvents="none" style={styles.faceNumber}>
          <Odometer value={pct} fontSize={numberFont} />
        </View>
      ) : null}
    </View>
  );
}

function buildWavePath(w: number, h: number, wavelength: number, amp: number): string {
  const half = Math.max(8, wavelength / 2);
  let d = `M0 ${h / 2}`;
  let x = 0;
  let dir = -1;
  while (x < w + half) {
    d += ` Q ${x + half / 2} ${h / 2 + dir * amp} ${x + half} ${h / 2}`;
    x += half;
    dir *= -1;
  }
  return `${d} L ${x} ${h} L 0 ${h} Z`;
}

function WaterWaves({width}: {width: number}) {
  const period = Math.max(22, Math.round(width / 2));
  const waveWidth = width + period * 2;
  const waveH = Math.max(10, Math.round(width * 0.11));
  const backX = useSharedValue(0);
  const frontX = useSharedValue(-period);

  useEffect(() => {
    backX.value = 0;
    backX.value = withRepeat(
      withTiming(-period, {duration: motionMs(dur.waterBack), easing: easing.linear}),
      -1,
      false,
    );
    frontX.value = -period;
    frontX.value = withRepeat(
      withTiming(0, {duration: motionMs(dur.waterFront), easing: easing.linear}),
      -1,
      false,
    );
    return () => {
      cancelAnimation(backX);
      cancelAnimation(frontX);
    };
  }, [backX, frontX, period]);

  const backStyle = useAnimatedStyle(() => ({transform: [{translateX: backX.value}]}));
  const frontStyle = useAnimatedStyle(() => ({transform: [{translateX: frontX.value}]}));

  return (
    <View pointerEvents="none" style={styles.waveWrap}>
      <Animated.View style={[styles.waveLayer, {width: waveWidth, height: waveH}, backStyle]}>
        <Svg width={waveWidth} height={waveH} viewBox={`0 0 ${waveWidth} ${waveH}`}>
          <Path d={buildWavePath(waveWidth, waveH, period, waveH * 0.32)} fill="rgba(126, 214, 255, 0.55)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[styles.waveLayer, styles.waveLayerFront, {width: waveWidth, height: waveH}, frontStyle]}>
        <Svg width={waveWidth} height={waveH} viewBox={`0 0 ${waveWidth} ${waveH}`}>
          <Path d={buildWavePath(waveWidth, waveH, period * 1.25, waveH * 0.22)} fill="rgba(221, 247, 255, 0.58)" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/**
 * 居中等宽百分比：数字位独立滚动 + 渐变遮罩 + 渐进模糊；百分号静止，不参与动画。
 * 固定 3 个数字位（000%），9% → 10% → 100% 时百分号始终在同一位置。
 */
function Odometer({value, fontSize = 56}: {value: number; fontSize?: number}) {
  const target = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <View style={styles.numberRow} pointerEvents="none">
      <RollingDigits
        value={String(target)}
        fontSize={fontSize}
        color="#FFFFFF"
        weight="800"
        reserveDigits={3}
        duration={motionMs(280)}
      />
      <Text
        allowFontScaling={false}
        style={[
          styles.percentSign,
          {fontSize: Math.round(fontSize * 0.62), lineHeight: Math.round(fontSize * 1.16)},
        ]}>
        %
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  simpleHead: {
    height: 48,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headTitle: {flex: 1, textAlign: 'center', marginHorizontal: space.s},
  /* FX-2675：与左侧 BackButton（箭头+返回≈72px）等宽，标题「安装/安装完成」才真正居中。 */
  backBtn: {width: 72, height: 36, alignItems: 'center', justifyContent: 'center'},
  lead: {marginTop: space.s, lineHeight: 20},
  nameCard: {
    marginTop: space.s,
    padding: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  nameHead: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s},
  nameInput: {
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    color: colors.text,
    paddingHorizontal: space.m,
    paddingVertical: 10,
    fontSize: 15,
  },
  nameInputMissing: {borderWidth: 1, borderColor: colors.err},
  nameReadonly: {
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: 11,
  },
  nameHint: {marginTop: space.s, lineHeight: 18},
  connectCard: {
    marginTop: space.l,
    padding: space.l,
    borderRadius: radius.lg,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.s,
    alignItems: 'stretch',
  },
  connectIcon: {alignSelf: 'center', marginBottom: space.xs},
  connectHint: {lineHeight: 20, marginBottom: space.xs},
  targetHero: {alignItems: 'center', justifyContent: 'center', marginTop: space.xs},
  slotCard: {
    marginTop: space.m,
    borderRadius: radius.xl,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
  },
  slotRow: {flexDirection: 'row', justifyContent: 'space-between'},
  slotRowGap: {marginBottom: space.m},
  slotCell: {width: 62, alignItems: 'center'},
  slotCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotEmpty: {borderWidth: 1, borderColor: colors.line2, borderStyle: 'dashed', backgroundColor: 'transparent'},
  slotUsed: {backgroundColor: colors.panel2},
  slotOn: {borderWidth: 2, borderColor: colors.accent, borderStyle: 'solid'},
  slotNo: {width: 62, textAlign: 'center', marginTop: 6},
  slotCover: {width: 56, height: 56, borderRadius: 28},
  slotLoading: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: space.l},
  slotLoadingText: {marginLeft: space.s},
  slotNote: {marginTop: space.m, lineHeight: 20},
  retrySlots: {marginTop: space.s},
  installAction: {marginTop: space.l},
  fullNote: {marginTop: space.xs, lineHeight: 18},
  error: {marginTop: space.s},
  sendingBody: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl},
  dialBlock: {alignItems: 'center', justifyContent: 'center'},
  waterStage: {overflow: 'hidden', alignItems: 'center', justifyContent: 'center'},
  greyWash: {backgroundColor: 'rgba(86, 90, 96, 0.58)'},
  waterClip: {position: 'absolute', left: 0, bottom: 0, overflow: 'hidden'},
  waterColorFallback: {backgroundColor: 'rgba(74, 174, 232, 0.72)'},
  waterTint: {backgroundColor: 'rgba(74, 174, 232, 0.10)'},
  waveWrap: {position: 'absolute', left: 0, right: 0, top: -1, height: 20},
  waveLayer: {position: 'absolute', left: 0, top: 0},
  waveLayerFront: {top: 2},
  faceNumber: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center'},
  numberRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  percentSign: {color: '#FFFFFF', fontWeight: '800', marginLeft: 2, includeFontPadding: false},
  sendingTitle: {marginTop: space.xl},
  sendingMeta: {marginTop: space.s, lineHeight: 20},
  sendingHint: {marginTop: space.xl},
  doneBtn: {marginTop: space.xxl, alignSelf: 'stretch'},
  cancelBtn: {marginTop: space.xl, alignSelf: 'stretch'},
});
