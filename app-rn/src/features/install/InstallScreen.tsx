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
import React, {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Image, ScrollView, StyleSheet, TextInput, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, {Defs, FeColorMatrix, Filter, Image as SvgImage} from 'react-native-svg';
import {colors, radius, space} from '../../design/tokens';
import {easing, motionMs} from '../../design/motion';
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
import {getDraft, renameDraft} from '../../data/local/drafts';
import {kv} from '../../data/local/kv';
import {readShowAfterInstallTip} from '../../data/local/uiPrefs';
import {useAccount} from '../../app/providers/AccountProvider';
import {InstallTipModal} from './InstallTipModal';
import {clearScreenDiagContext, setScreenDiagContext} from '../../app/diagnostics/context';
import {listSlotFaces, rememberSlotFace, type SlotFace} from '../../data/local/slotFaces';
import {WatchConnectSheet} from '../../components/WatchConnectSheet';
import {CorosLoginModal} from '../editor-pro/ui/CorosLoginModal';
import {useWatchConnection} from '../../ble/useWatchConnection';
import type {RootStackParamList} from '../../app/navigation/types';
import {trackInstallStep} from '../../app/appStats';
import {
  advanceInstallProgress,
  completeInstallProgress,
  failInstallProgress,
  startInstallSending,
  useInstallProgress,
} from './installProgress';
import {transportPhaseToInstall} from './installPhaseMap';
import {hasInstallReprepare, registerInstallReprepare, tryInstallReprepare} from './installReprepare';
import {InstallProgressBar} from './InstallProgressBar';
import {InstallStalledHint} from './InstallStalledHint';
import {useInstallStall} from './useInstallStall';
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
  const account = useAccount();
  /* FX-2807 / FX-2809：安装完成后不自动弹打赏弹窗；只有开发者模式打开开关且账号未打赏时，
     用户从完成页返回（左上角返回 / 完成 / 手机返回键 / 侧滑手势）才弹出；关闭弹窗后继续刚才的返回。 */
  const [tipVisible, setTipVisible] = useState(false);
  const tipPromptedRef = useRef(false);
  const tipCheckRef = useRef(false);
  const pendingExitRef = useRef<any>(null);

  /* FX-2318（站长）：上架作品「上架是什么，安装在用户设备上就是什么样」——
     市场/别人作品安装屏不能改名（只读展示上架名）；只有自己的作品/改编稿允许重命名。 */
  const allowRename = route.params?.allowRename === true;
  const initialName = String(route.params?.name || '').trim();
  const [name, setName] = useState(
    initialName === '未命名表盘' ? (allowRename ? '' : initialName) : initialName,
  );
  const cleanName = name.trim();
  const nameReady = Boolean(cleanName) && cleanName !== '未命名表盘';
  /* FX-2758（站长）：安装页填写的「表盘名」就是这份表盘草稿的名字。
     输入时只改本地 state；失焦、点安装、离开页面时统一 renameDraft 落盘（带最新名字 ref，避免闭包旧值）。 */
  const nameRef = useRef(name);
  const persistedNameRef = useRef(initialName === '未命名表盘' ? '' : initialName);
  useEffect(() => {
    nameRef.current = name;
  }, [name]);
  const persistDraftName = useCallback(
    async (value?: string) => {
      if (!allowRename) return;
      const next = String(value ?? nameRef.current).trim();
      if (!next || next === '未命名表盘') return;
      if (persistedNameRef.current === next) return;
      const previous = persistedNameRef.current;
      persistedNameRef.current = next;
      try {
        await renameDraft(designId, next);
      } catch (e) {
        persistedNameRef.current = previous;
        trackInstallStep('draft_rename_fail', {
          ok: false,
          mode: 'ble',
          watchfaceId: watchKey,
          firmwareType: bleSession.connected?.target?.id || '',
          message: e instanceof Error ? e.message : String(e),
        });
      }
    },
    [allowRename, designId, watchKey],
  );
  const persistDraftNameRef = useRef(persistDraftName);
  useEffect(() => {
    persistDraftNameRef.current = persistDraftName;
  }, [persistDraftName]);
  useEffect(
    () => () => {
      /* 未点安装直接返回也要把填过的名字写回草稿；已同步过/只读安装会在内部 no-op。 */
      if (allowRename) void persistDraftNameRef.current(nameRef.current);
    },
    [allowRename],
  );
  const coverUrl = route.params?.coverUrl;
  const [slots, setSlots] = useState<number[] | null>(null);
  const [slotsError, setSlotsError] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selected, setSelected] = useState(0);
  const [stage, setStage] = useState<Stage>('choose');
  useEffect(() => {
    if (stage !== 'done') return undefined;
    const unsub = (nav as any).addListener('beforeRemove', (event: any) => {
      if (tipPromptedRef.current) return;
      event.preventDefault();
      pendingExitRef.current = event.data?.action ?? null;
      if (tipCheckRef.current) return;
      tipCheckRef.current = true;
      void (async () => {
        let enabled = false;
        try {
          if (account.user?.hasDonated !== true) enabled = await readShowAfterInstallTip();
        } catch {
          enabled = false;
        }
        tipCheckRef.current = false;
        if (enabled && account.user?.hasDonated !== true) {
          tipPromptedRef.current = true;
          setTipVisible(true);
          return;
        }
        tipPromptedRef.current = true;
        const action = pendingExitRef.current;
        pendingExitRef.current = null;
        if (action) (nav as any).dispatch(action);
        else nav.goBack();
      })();
    });
    return () => {
      try { unsub(); } catch { /* 老导航版本无返回值 */ }
    };
  }, [account.user?.hasDonated, nav, stage]);

  const closeTipAndLeave = useCallback(() => {
    setTipVisible(false);
    const action = pendingExitRef.current;
    pendingExitRef.current = null;
    if (action) (nav as any).dispatch(action);
  }, [nav]);

  /* 支付回调到账后弹窗会自动收起（visible 变 false），这里继续未完成的返回。 */
  useEffect(() => {
    if (stage === 'done' && tipVisible && account.user?.hasDonated === true) closeTipAndLeave();
  }, [account.user?.hasDonated, closeTipAndLeave, stage, tipVisible]);
  /* FX-2698：整条安装（准备→资源→编译→文件→连接→传输→确认→完成）共用同一份连续进度；发送页不重置。 */
  const installProgress = useInstallProgress();
  const pct = installProgress.percent;
  const [autoPending, setAutoPending] = useState(route.params?.autoStart === true);

  /* 2026-12-25：安装屏自身也补登一次准备参数（进程重建/从通知直达时内存登记表已清空），
     保证缓存失效时一定能按正确目标机型 + 迁移表盘 466 母版重准备，而不是直接报“已过期”。 */
  useEffect(() => {
    if (!designId || route.params?.resumePrepare === true || hasInstallReprepare(designId)) return;
    registerInstallReprepare({
      designId,
      key: route.params?.key || designId,
      name: initialName || String(route.params?.name || ''),
      coverUrl: route.params?.coverUrl,
      owner: route.params?.owner === true,
      targetId: bleSession.connected?.target?.id || 'pace-4',
      packageSha256: route.params?.archiveSha256,
      archiveSha256: route.params?.archiveSha256,
      preferSourceScreen: route.params?.preferSourceScreen,
    });
  }, [designId, initialName, route.params?.archiveSha256, route.params?.coverUrl, route.params?.key, route.params?.owner, route.params?.preferSourceScreen, route.params?.resumePrepare]);
  const [error, setError] = useState('');
  /* 第 16 轮：区分「传输已被手表确认」与「槽位清单已看到新 faceId」——都不是屏幕显示正确的证明。 */
  const [verification, setVerification] = useState('');
  const [warn, setWarn] = useState('');
  const [cancelRequested, setCancelRequested] = useState(false);
  /* FX-2702：同一个整数百分比停太久 ⇒ 显示「仍在安装中，请不要退出」+ 轻呼吸动效。 */
  const stalled = useInstallStall(stage === 'sending' && installProgress.status === 'running', installProgress.percent);
  const lastAttemptSlotRef = useRef<number | null>(null);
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
  /* 诊断：记录正在安装哪款表盘、到哪个阶段、有没有报错，崩溃/卡死时一并写进报告。 */
  useEffect(() => {
    setScreenDiagContext({
      screen: 'install',
      workId: String(designId || ''),
      workKey: String(watchKey || designId || ''),
      workName: String(cleanName || initialName || ''),
      targetId: String(connectedTargetId || bleSession.connected?.target?.id || ''),
      installStage: String(stage || ''),
      installPercent: Number(pct || 0),
      installError: String(error || ''),
      installVerification: String(verification || ''),
      installWarn: String(warn || ''),
    });
  }, [designId, watchKey, cleanName, initialName, connectedTargetId, stage, pct, error, verification, warn]);
  useEffect(() => () => clearScreenDiagContext('install'), []);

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
      if (needCoros && !auth.isLoggedIn()) await auth.restore().catch(() => false);
      if (needCoros) {
        /* FX-2791：本机凭据已登录时只提示重试，不重复弹窗（避免刚登录完又被弹一次）。 */
        if (!auth.isLoggedIn()) {
          setSlotsError('');
          setBindOpen(true);
        } else {
          setSlotsError('高驰登录状态正在恢复，请点重试重新读取槽位。');
        }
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
      /* FX-2758：安装前先把安装页填写的表盘名写回草稿（含 design.name 与草稿索引）。 */
      await persistDraftName(cleanName);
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
      lastAttemptSlotRef.current = slot;
      /* FX-2706：安装页的发送动画每次从 0% 如实开始（准备/编译阶段的进度已在编辑器里展示完）；
         不再沿用暂停的 60%~80% 作为起点，避免用户一进安装页就看到从 70% 起跳。
         进度随后完全由 BLE 真实回包（sent/total）与阶段推进。 */
      startInstallSending(false);
      const sendStartedAt = Date.now();
      let lastPhase = '';
      track('send_start', {ok: true, message: `slot=${slot};target=${trackTarget}`});
      try {
        let bin = await files.readPackage(designId);
        advanceInstallProgress('connect', 0.1);
        if (!bin) throw new Error('安装包还没准备好，请返回作品页重新点「安装」');
        /* 第 16 轮：交给传输层之前核对「缓存包 → 当前手表目标 → 摘要」，旧缓存（别的机型）/损坏缓存
           在写任何 BLE 数据之前就拒绝；封装（HF 文件头/块头）由传输层按共享计划生成，与净载荷分开算摘要。 */
        let digest = sha256Hex(bin);
        let meta = await kv.get<Record<string, any>>(`${PACKAGE_META_PREFIX}${designId}`).catch(() => null);
        let legacyTarget = await kv.get<string>(`${LEGACY_PACKAGE_TARGET_PREFIX}${designId}`).catch(() => '');
        let handoff = verifyCacheHandoff({
          meta,
          legacyTarget: legacyTarget || '',
          currentTargetId: trackTarget,
          bytes: bin,
          sha256: digest,
        });
        /* 2026-12-25：市场/草稿安装缓存失效（机型变了/旧格式/内容更新）时自动重新准备一次并重新校验，
           用户不用退出页面清缓存；只重试一次，第二次仍失败就停，避免无限重试。编辑器路径刚编译完，不走这里。 */
        if (!handoff.ok) {
          /* 只要登记过准备参数就自动重准备一次（包括编辑器 resumePrepare 路径：仍可能因手表换机型而缓存不匹配）；
             重准备会按当前连接手表重新编译/转换分辨率，而不是把“不匹配”甩给用户。 */
          const repaired = await tryInstallReprepare(designId, trackTarget);
          if (repaired.ok) {
            const fresh = await files.readPackage(designId);
            if (fresh) {
              bin = fresh;
              digest = sha256Hex(bin);
              meta = await kv.get<Record<string, any>>(`${PACKAGE_META_PREFIX}${designId}`).catch(() => null);
              legacyTarget = await kv.get<string>(`${LEGACY_PACKAGE_TARGET_PREFIX}${designId}`).catch(() => '');
              handoff = verifyCacheHandoff({
                meta,
                legacyTarget: legacyTarget || '',
                currentTargetId: trackTarget,
                bytes: bin,
                sha256: digest,
              });
            }
          } else if (repaired.error) {
            throw repaired.error;
          }
        }
        if (!handoff.ok) {
          /* 正常情况下上面的自动重准备已生成匹配当前手表的包；若仍失败，按缓存校验结果给出可重试原因，
             不再显示“安装包与当前手表不匹配或已过期”这类把用户挡死的文案。 */
          const stale = new Error(
            `安装包与当前手表（${trackTarget || '当前机型'}）不一致，正在重新准备；请点「重试安装」。`,
          ) as Error & {code?: string};
          stale.code = handoff.code;
          throw stale;
        }
        track('handoff_checked', {
          ok: true,
          message: `target=${trackTarget || 'unknown'};sha256=${digest};bytes=${bin.length};meta=${meta?.version || 'legacy'};slot=${slot}`,
        });
        advanceInstallProgress('connect', 0.25);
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
            /* 阶段名只进内部埋点/日志；普通界面始终只显示「安装中」。 */
            const mapped = transportPhaseToInstall(phase);
            advanceInstallProgress(mapped.phase, mapped.ratio);
            if (phase !== lastPhase) {
              lastPhase = phase;
              track(`phase_${phase}`, {ok: true});
            }
          },
          onProgress: (sent, total) => {
            const ratio = total > 0 ? Math.max(0, Math.min(1, sent / total)) : 0;
            advanceInstallProgress('transfer', ratio);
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
        advanceInstallProgress('verify', 0.9);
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
        completeInstallProgress();
        setStage('done');
      } catch (e) {
        const info = classifyInstallError(e);
        track(info.trackStep, {
          ok: false,
          ms: Date.now() - sendStartedAt,
          message: `${info.code || info.kind}: ${info.message}`,
        });
        const failureMessage =
          info.kind === 'cancelled'
            ? '已取消发送，安装没有完成。请重新连接手表后再试。'
            : info.kind === 'disconnected'
              ? '传输中手表断开了，安装没有完成。请重新连接后重试。'
              : info.kind === 'timeout'
                ? `传输超时，安装没有完成：${info.message}`
                : info.message;
        /* 失败立刻停在当前进度（不补 100、不伪造），在槽位页给可理解原因 + 重试/重连。 */
        failInstallProgress(failureMessage);
        setError(failureMessage);
        setStage('choose');
        setCancelRequested(false);
        /* 如果还没开始写块就失败（认证 / 槽位已变），链路还在：立即重读槽位让用户看到最新状态。 */
        if (bleSession.connected) void loadSlots();
      }
    },
    [allowRename, cleanName, coverUrl, designId, loadSlots, nameReady, persistDraftName, route.params?.key, route.params?.owner, route.params?.resumePrepare, slots, stage, transport, watchKey],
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
  const sendingHint = '请保持应用打开，不要退出。';

  if (stage === 'sending' || stage === 'done') {
    return (
      <View style={[styles.root, {paddingTop: insets.top + space.s}]}>
        <View style={styles.simpleHead}>
          {stage === 'done' ? <BackButton onPress={() => nav.goBack()} /> : <View style={styles.backBtn} />}
          <Text variant="secondary" weight="700">
            {stage === 'done' ? '安装完成' : '安装中'}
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
                安装中
              </Text>
              <View style={styles.sendingProgress}>
                <InstallProgressBar
                  percent={installProgress.percent}
                  shimmer={installProgress.status === 'running' && (installProgress.atCeiling || stalled)}
                  height={10}
                />
                <Text variant="secondary" weight="700" align="center" style={styles.sendingPct}>
                  {installProgress.percent}%
                </Text>
              </View>
              {stalled ? (
                <InstallStalledHint label="仍在安装中，请不要退出" style={styles.sendingHint} />
              ) : (
                <Text
                  variant="label"
                  color="muted2"
                  weight="400"
                  align="center"
                  style={styles.sendingHint}
                  accessibilityLiveRegion="polite">
                  {sendingHint}
                </Text>
              )}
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
        {stage === 'done' ? (
          <InstallTipModal
            visible={tipVisible && account.user?.hasDonated !== true}
            onClose={closeTipAndLeave}
          />
        ) : null}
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
              size={224}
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
            <>
              <TextInput
                value={name}
                onChangeText={value => {
                  nameRef.current = value;
                  setName(value);
                  if (error) setError('');
                }}
                onBlur={() => void persistDraftName()}
                placeholder="输入表盘名"
                placeholderTextColor={colors.muted2}
                maxLength={40}
                style={[styles.nameInput, !nameReady && styles.nameInputMissing]}
                accessibilityLabel="表盘名"
              />
              <Text variant="label" color={nameReady ? 'muted2' : 'err'} style={styles.nameHint}>
                {nameReady
                  ? '安装后，手表槽位和「我的表盘」都会用这个名字；自己的作品可以在这里改名。'
                  : '先给它起个名字，再安装。'}
              </Text>
            </>
          ) : (
            /* FX-2706（站长）：市场安装的表盘名不再是灰掉的输入框，也不写任何禁止修改的提示；
               如实展示为只读状态：静态名称 + 锁形「只读 · 上架名称」标记。 */
            <View style={styles.nameReadonly}>
              <Text variant="secondary" weight="700" numberOfLines={1} style={styles.nameReadonlyValue}>
                {cleanName || initialName || '未命名表盘'}
              </Text>
              <View style={styles.nameReadonlyTag}>
                <Icon name="lock" size={12} color="muted2" />
                <Text variant="label" color="muted2" numberOfLines={1}>
                  只读 · 上架名称
                </Text>
              </View>
            </View>
          )}
        </View>

        {conn.connected ? (
          <>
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
                    安装中…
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
          <View style={styles.errorBox} accessibilityRole="alert">
            <Text variant="label" color="err" style={styles.error}>
              {error}
            </Text>
            {lastAttemptSlotRef.current != null && slots ? (
              <View style={styles.errorActions}>
                <Button
                  label="重试安装"
                  variant="secondary"
                  style={styles.errorBtn}
                  onPress={() => {
                    const slot = lastAttemptSlotRef.current;
                    if (slot != null) {
                      if (slotEmpty(slots[slot])) void install(slot);
                      else confirmOverwrite(slot);
                    }
                  }}
                />
                <Button
                  label="重新连接手表"
                  variant="secondary"
                  style={styles.errorBtn}
                  onPress={() => setScanVisible(true)}
                />
              </View>
            ) : null}
          </View>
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
 * FX-2689 / FX-2697：安装动画 = 真实机模居中 + 屏孔内「纯黑白表盘 / 水平线上升揭出彩色表盘 / 居中百分比」。
 * - 未经过的区域保持纯黑白（去饱和），经过的区域显示原色；
 * - 去掉水波纹，只剩一条水平直边从下往上升；
 * - 百分比数字与百分号作为一体居中，并带阴影；不再画外侧橙色进度环。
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
  const watchSize = Math.max(260, Math.min(340, Math.round(windowWidth * 0.88)));
  const faceSize = (watchSize * FACE_ART_FACE) / FACE_ART_SCREEN;
  const numberFont = Math.max(32, Math.min(54, Math.round(faceSize * 0.4)));
  const progress = useSharedValue(0);

  useEffect(() => {
    /* 进度按「当前值 → 新值」补间，水平切口/颜色跟着真实百分比连续上涨。 */
    /* 2026-12-26：百分比本身已是平滑逐格上涨，这里用线性短补间顺着接上；
       不要每次百分比变化都重启 320ms 缓动曲线，否则每帧都在半路被重置，看起来一顿一顿。 */
    const target = stage === 'done' ? 1 : Math.max(0, Math.min(100, pct)) / 100;
    progress.value = withTiming(target, {
      duration: motionMs(stage === 'done' ? 200 : 120),
      easing: stage === 'done' ? easing.decel : easing.linear,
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
            <InstallRevealOverlay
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

/* 2026-12-26：黑白底图与彩色图层都做 memo —— 百分比每涨 1% 只更新数字与裁剪高度，
   不再把带 FeColorMatrix 滤镜的 SVG 整棵树跟着重建（安卓上这是安装动画卡顿的主因）。 */
const GrayscaleFace = memo(function GrayscaleFace({
  width,
  height,
  coverUrl,
}: {
  width: number;
  height: number;
  coverUrl?: string;
}) {
  if (!coverUrl) {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.grayscaleFallback]} />;
  }
  const filterId = 'installFaceGrayscale';
  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill} viewBox={`0 0 ${width} ${height}`}>
      <Defs>
        <Filter id={filterId} x="0" y="0" width={width} height={height} filterUnits="userSpaceOnUse">
          <FeColorMatrix type="saturate" values="0" />
        </Filter>
      </Defs>
      <SvgImage
        href={{uri: coverUrl}}
        x={0}
        y={0}
        width={width}
        height={height}
        preserveAspectRatio="xMidYMid slice"
        filter={`url(#${filterId})`}
      />
    </Svg>
  );
});

const RevealColorFace = memo(function RevealColorFace({
  width,
  height,
  coverUrl,
}: {
  width: number;
  height: number;
  coverUrl?: string;
}) {
  return coverUrl ? (
    <Image
      source={{uri: coverUrl}}
      style={{position: 'absolute', left: 0, bottom: 0, width, height}}
      resizeMode="cover"
    />
  ) : (
    <View style={[StyleSheet.absoluteFill, styles.colorFallback]} />
  );
});

const RevealEdge = memo(function RevealEdge({progress}: {progress: SharedValue<number>}) {
  const edgeStyle = useAnimatedStyle(() => ({
    opacity: progress.value >= 0.999 ? 0 : progress.value > 0.002 ? 0.9 : 0,
  }));
  return <Animated.View pointerEvents="none" style={[styles.revealEdge, edgeStyle]} />;
});

function InstallRevealOverlay({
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
  /* FX-2697：水平直边从下往上推进；条还没经过的区域只看黑白原图，经过的区域才露原色。 */
  const fillStyle = useAnimatedStyle(() => ({
    height: Math.max(0, Math.min(height, height * progress.value)),
  }));
  return (
    <View style={[styles.revealStage, {width, height, borderRadius: width / 2}]}>
      <GrayscaleFace width={width} height={height} coverUrl={coverUrl} />
      <Animated.View pointerEvents="none" style={[styles.revealClip, {width}, fillStyle]}>
        <RevealColorFace width={width} height={height} coverUrl={coverUrl} />
        <RevealEdge progress={progress} />
      </Animated.View>
      {showNumber ? (
        <View pointerEvents="none" style={styles.faceNumber}>
          <Odometer value={pct} fontSize={numberFont} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * FX-2697：数字 + 百分号作为一体按实际宽度整体居中（不再预留固定 3 位把 % 钉在固定位置），
 * 数字与百分号都带阴影。
 */
function Odometer({value, fontSize = 56}: {value: number; fontSize?: number}) {
  const target = Math.max(0, Math.min(100, Math.round(value)));
  const shadowY = Math.max(1, Math.round(fontSize * 0.055));
  const shadowBlur = Math.max(1, Math.round(fontSize * 0.055));
  const percentStyle = {
    fontSize: Math.round(fontSize * 0.62),
    lineHeight: Math.round(fontSize * 1.16),
    textShadowColor: 'rgba(0, 0, 0, 0.62)',
    textShadowOffset: {width: 0, height: shadowY},
    textShadowRadius: shadowBlur,
  };
  return (
    <View style={styles.numberRow} pointerEvents="none">
      <RollingDigits
        value={String(target)}
        fontSize={fontSize}
        color="#FFFFFF"
        weight="800"
        duration={motionMs(280)}
        shadowColor="#000000"
        shadowOpacity={0.62}
        shadowOffsetY={shadowY}
        shadowBlur={shadowBlur}
      />
      <Text allowFontScaling={false} style={[styles.percentSign, percentStyle]}>%</Text>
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.s,
    paddingVertical: 4,
  },
  nameReadonlyValue: {flex: 1, minWidth: 0},
  nameReadonlyTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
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
  error: {textAlign: 'center', lineHeight: 19},
  errorBox: {
    marginTop: space.m,
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.err,
    backgroundColor: colors.panel,
    gap: space.s,
  },
  errorActions: {flexDirection: 'row', gap: space.s},
  errorBtn: {flex: 1},
  sendingBody: {flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl},
  dialBlock: {alignItems: 'center', justifyContent: 'center'},
  revealStage: {overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#000000'},
  grayscaleFallback: {backgroundColor: '#6B6B6B'},
  colorFallback: {backgroundColor: 'rgba(74, 174, 232, 0.72)'},
  revealClip: {position: 'absolute', left: 0, bottom: 0, overflow: 'hidden'},
  revealEdge: {position: 'absolute', left: 0, right: 0, top: 0, height: 2, backgroundColor: 'rgba(255, 255, 255, 0.92)'},
  faceNumber: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center'},
  numberRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  percentSign: {color: '#FFFFFF', fontWeight: '800', marginLeft: 1, includeFontPadding: false},
  sendingTitle: {marginTop: space.xl},
  sendingProgress: {width: '100%', maxWidth: 300, marginTop: space.l},
  sendingPct: {marginTop: space.s, fontVariant: ['tabular-nums']},
  sendingMeta: {marginTop: space.s, lineHeight: 20},
  sendingHint: {marginTop: space.xl, paddingHorizontal: space.m},
  doneBtn: {marginTop: space.xxl, alignSelf: 'stretch'},
  cancelBtn: {marginTop: space.xl, alignSelf: 'stretch'},
});
