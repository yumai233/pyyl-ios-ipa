import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  BackHandler,
  Image,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {useAnimatedStyle, useReducedMotion, useSharedValue, withTiming, FadeIn, runOnJS} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {easing, motionMs, reactionPop} from '../../design/motion';
import {clearDetailOrigin, getDetailOrigin} from '../../ui/detailOrigin';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useRoute, useFocusEffect, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import type {Design} from '../../domain/types';
import {Cover} from '../../ui/Cover';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Avatar} from '../../ui/Avatar';
import {BackButton} from '../../ui/BackButton';
import {Chip} from '../../ui/Chip';
import {Divider} from '../../ui/Divider';
import {Skeleton} from '../../ui/Skeleton';
import {VerifiedBadge} from '../../ui/VerifiedBadge';
import {Sheet} from '../../ui/Sheet';
import {ErrorState} from '../../ui/ErrorState';
import {RollingDigits} from '../../ui/RollingDigits';
import {OfflineBanner} from '../../ui/OfflineBanner';
import {useToast} from '../../ui/Toast';
import {ShareSheet} from '../../components/ShareSheet';
import {LegacyArchNotice} from '../../components/LegacyArchNotice';
import {DEFAULT_FOLLOW_CONFIG, openFollowTarget} from '../../app/follow-links';
import {
  openMarketRemixInEditor,
  prepareMarketDesignRemix,
  type MarketRemixPrepared,
  type RemixEditorMode,
} from '../editor/openAsEditor';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {accountCall} from '../../web/account/client';
import {API_BASE, fetchInstallCounts} from '../../data/remote/RemoteMarketRepository';
import {mark} from '../../app/breadcrumb';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {
  LEGACY_PACKAGE_TARGET_PREFIX,
  PACKAGE_META_PREFIX,
} from '../../../../src/watchfaces/editor/InstallHandoff.mjs';
import {readLibrary, realPackageName} from '../../data/local/library';
import {getDraft} from '../../data/local/drafts';
import {ensureInstallPackage} from '../install/installPackage';
import {createProgressEmitter} from '../install/progress';
import {bleSession} from '../../ble/session';
import {auth} from '../../ble/auth';
import {useCorosLoggedIn} from '../../ble/useCorosAuth';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type InstallState = 'no-package' | 'not-downloaded' | 'downloaded' | 'offline';

/** 与网页用户端 `fmtDate` 同口径：YYYY-MM-DD；空/非法返回 —。 */
function fmtDay(value?: string): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function DetailScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Detail'>>();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  /* FX-2237cm：从卡片封面位置长到详情封面（from → to），页面内容只做一次淡入。
     起点由卡片在按下时量好（ui/detailOrigin.ts），终点是详情页自己的封面矩形。 */
  const origin = useRef(getDetailOrigin()).current;
  /* iOS 稳定优先：共享元素飞行（worklet + measureInWindow + 透明模态）在 iOS 上曾整页 abort。
     iOS 只做页面淡入/淡出，不挂飞行图层；Android 保留「卡片封面 → 详情封面」。 */
  /* FX-2675：点开表盘改用与搜索页相同的页面淡入（RootNavigator Detail/Market 同一转场），
     不再播放自定义封面飞行层。 */
  const heroFlight = false;
  const closing = useRef(false);
  const [heroRect, setHeroRect] = useState<{x: number; y: number; w: number; h: number} | null>(null);
  const heroVisible = useSharedValue(heroFlight ? 1 : 0);
  const heroP = useSharedValue(0);
  const pageP = useSharedValue(0);
  /* 2026-12-16（FX-2330）：iOS 原生式边缘右滑返回（跟手位移，松手过阈值就关闭）。 */
  const swipeX = useSharedValue(0);
  const coverRef = useRef<View | null>(null);
  /* FX-2237cn：measureInWindow 的回调可能晚于卸载，回调里统一看这个开关。 */
  const mountedRef = useRef(true);

  /* 页面轻淡入（没有来源封面时也至少是淡入，不会硬切）。 */
  useEffect(() => {
    mark(origin ? 'detail:hero:open' : 'detail:open');
    pageP.value = withTiming(1, {duration: motionMs(180), easing: easing.decel});
  }, [origin, pageP]);

  useEffect(() => {
    if (!heroFlight || !heroRect || !origin) return;
    heroP.value = withTiming(1, {duration: motionMs(300), easing: easing.decel}, finished => {
      if (finished) runOnJS(hideHero)();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heroRect, heroFlight]);

  const remixEmitterRef = useRef<ReturnType<typeof createProgressEmitter> | null>(null);
  const installEmitterRef = useRef<ReturnType<typeof createProgressEmitter> | null>(null);
  useEffect(() => () => {
    mountedRef.current = false;
    remixEmitterRef.current?.cancel();
    installEmitterRef.current?.cancel();
    clearDetailOrigin();
  }, []);

  const pageStyle = useAnimatedStyle(() => ({
    opacity: pageP.value,
    transform: [{translateX: swipeX.value}],
  }));
  /* FX-2237cn：动画完成回调只能 `runOnJS(真正的 JS 函数)`；
     以前在 worklet 里内联 `runOnJS(() => {...})()`，iOS 上会直接 abort。 */
  const hideHero = useCallback(() => {
    heroVisible.value = withTiming(0, {duration: motionMs(120), easing: easing.standard});
  }, [heroVisible]);
  /* FX-2237cn：改为固定尺寸 + transform（不再逐帧改 left/top/width/height），
     这是共享元素最稳的一种：容器钉在详情封面位置，只做 translate/scale。 */
  const heroStyle = useAnimatedStyle(() => {
    if (!heroFlight || !heroRect || !origin) return {opacity: 0};
    const p = heroP.value;
    const ocx = origin.x + origin.w / 2;
    const ocy = origin.y + origin.h / 2;
    const tcx = heroRect.x + heroRect.w / 2;
    const tcy = heroRect.y + heroRect.h / 2;
    const scale = (origin.w + (heroRect.w - origin.w) * p) / Math.max(1, heroRect.w);
    return {
      opacity: heroVisible.value,
      transform: [
        {translateX: (ocx - tcx) * (1 - p)},
        {translateY: (ocy - tcy) * (1 - p)},
        {scale},
      ],
    };
  });
  /* 封面尺寸只由宽度决定（详情页头图与骨架共用）。 */
  const coverSize = Math.min(240, Math.round(width * 0.6));

  const {repo, offline, isExample} = useDataSource();
  const {isFavorite, toggle} = useFavorites();
  const account = useAccount();
  const toast = useToast();
  /* FX-2320：高驰登录态订阅唯一真源（冷启动 restore / 弹窗登录后立刻刷新按钮与提示）。 */
  const loggedIn = useCorosLoggedIn();

  const [design, setDesign] = useState<Design | null>(null);


  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // 四态验收开关：长按标题在水印之间循环（正常 → 未下载 → 已下载 → 离线 → 无设计包）
  const [forcedState, setForcedState] = useState<'auto' | InstallState>('auto');
  const [liked, setLiked] = useState(false);
  const [likes, setLikes] = useState(0);
  /* FX-2678（站长：每个表盘的安装数非常重要）：从公开安装量聚合口取真实安装次数。 */
  const [installs, setInstalls] = useState(0);
  useEffect(() => {
    const id = String(design?.key || design?.id || '');
    const inline = Number(design?.stats?.installs);
    if (Number.isFinite(inline) && inline > 0) {
      setInstalls(inline);
      return;
    }
    setInstalls(0);
    if (!id) return;
    let alive = true;
    void fetchInstallCounts().then(counts => {
      if (!alive) return;
      const n = Number(counts[id] || 0);
      if (Number.isFinite(n) && n > 0) setInstalls(n);
    });
    return () => {
      alive = false;
    };
  }, [design?.id, design?.key, design?.stats?.installs]);
  /* FX-2669（站长）：点赞 / 收藏 / 分享都要有轻微动画 —— 只弹图标本身，不抖整行布局。
     系统「减弱动效」开启时不播放（复用 Reanimated 统一判据），时长/曲线全部来自 design/motion。 */
  const reduceMotion = useReducedMotion();
  const likePulse = useSharedValue(1);
  const favPulse = useSharedValue(1);
  const sharePulse = useSharedValue(1);
  const playReaction = useCallback((pulse: {value: number}) => {
    if (reduceMotion) return;
    pulse.value = 1;
    pulse.value = reactionPop();
  }, [reduceMotion]);
  const likeIconStyle = useAnimatedStyle(() => ({transform: [{scale: likePulse.value}]}));
  const favIconStyle = useAnimatedStyle(() => ({
    transform: [{scale: favPulse.value}, {rotate: `${(favPulse.value - 1) * 45}deg`}],
  }));
  const shareIconStyle = useAnimatedStyle(() => ({transform: [{scale: sharePulse.value}]}));
  /* 2026-12-16（站长：改编 = 下载这款表盘，再问简易/完整编辑器；逻辑同 Link） */
  const [remixBusy, setRemixBusy] = useState(false);
  const [remixProgress, setRemixProgress] = useState<number | null | undefined>(undefined);
  const [remixStage, setRemixStage] = useState('');
  const [remixPrepared, setRemixPrepared] = useState<MarketRemixPrepared | null>(null);
  /* FX-2661：同步防连点 + 等「用哪个编辑器改编？」的 Modal 退场后再导航。 */
  const remixOpeningRef = useRef(false);
  const remixSheetClosedRef = useRef<(() => void) | null>(null);
  const waitForRemixSheetClosed = useCallback(() => new Promise<void>(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      remixSheetClosedRef.current = null;
      resolve();
    };
    remixSheetClosedRef.current = finish;
    /* 兜底：Sheet 520ms 强制卸载；再留一点余量不让流程卡死。 */
    setTimeout(finish, 700);
  }), []);
  /* FX-2323：详情页点安装先在按钮里跑完「下载 → 编译 → 保存」读条，再进入安装屏发送到手表。 */
  const [installBusy, setInstallBusy] = useState(false);
  const [installProgress, setInstallProgress] = useState<number | undefined>(undefined);
  const [installStage, setInstallStage] = useState('');

  useEffect(() => {
    setLikes(design?.stats?.likes ?? 0);
    setLiked(false);
  }, [design?.id, design?.stats?.likes]);

  const toggleLike = useCallback(async () => {
    if (!design) return;
    const next = !liked;
    playReaction(likePulse);
    setLiked(next);
    setLikes(v => Math.max(0, v + (next ? 1 : -1)));
    try {
      const key = encodeURIComponent(design.key || design.id);
      const res = account.user
        ? await accountCall('POST', `/api/account/designs/${key}/like`, {action: next ? 'like' : 'unlike'})
        : await fetch(`${API_BASE}/api/public/like`, {
            method: 'POST',
            headers: {accept: 'application/json', 'Content-Type': 'application/json', 'X-App-Client': 'pyyl-app'},
            body: JSON.stringify({designKey: design.key || design.id, action: next ? 'like' : 'unlike'}),
          }).then(async r => ({status: r.status, body: await r.json().catch(() => null)}));
      const body = (res as {body?: Record<string, unknown> | null})?.body ?? null;
      const count = Number(body?.likeCount ?? (body?.data as Record<string, unknown> | undefined)?.likeCount);
      const isLiked = body?.liked ?? (body?.data as Record<string, unknown> | undefined)?.liked;
      if (Number.isFinite(count)) setLikes(count);
      if (typeof isLiked === 'boolean') setLiked(isLiked);
    } catch {
      setLiked(!next);
      setLikes(v => Math.max(0, v + (next ? -1 : 1)));
      toast.show('点赞失败，请稍后再试', 'err');
    }
  }, [design, liked, account.user, toast, playReaction, likePulse]);

  /* FX-2683：安装与改编共用同一把忙碌锁（对齐 Link：编译/发送期间所有并发入口禁用）。
     同一次点击只允许一个流程在跑，避免双倍请求、手机同时编译两份和导航互相抢。 */
  const actionLockRef = useRef(false);

  /* 2026-12-16：改编第一步 —— 下载这款表盘的设计源包（按 Link cloneAsRemix 生成改编稿并先入创作中心），
     完成后弹出「用哪个编辑器改编？」让用户选简易或完整。 */
  const startRemix = useCallback(async () => {
    if (!design || actionLockRef.current) return;
    actionLockRef.current = true;
    setRemixBusy(true);
    setRemixProgress(0);
    setRemixStage('正在下载表盘…');
    const emitter = createProgressEmitter(ratio => {
      if (mountedRef.current) setRemixProgress(ratio);
    }, 64);
    remixEmitterRef.current = emitter;
    try {
      const targetId = bleSession.connected?.target?.id || 'pace-4';
      const prepared = await prepareMarketDesignRemix(design, targetId, (ratio, stage) => {
        if (!mountedRef.current) return;
        /* 未知总大小时保持已涂到的真实比例，不切成假的不确定态；比例更新节流后给按钮做平滑补间。 */
        if (typeof ratio === 'number') emitter.push(ratio);
        if (stage) setRemixStage(stage);
      });
      emitter.push(1);
      emitter.flush();
      if (!mountedRef.current) return;
      await new Promise<void>(resolve => setTimeout(resolve, 140));
      if (!mountedRef.current) return;
      setRemixPrepared(prepared);
      setRemixStage('');
      toast.show(`已下载「${prepared.name}」并放进创作中心，请选择改编方式`, 'ok');
    } catch (e) {
      if (mountedRef.current) {
        toast.show(e instanceof Error ? `改编失败：${e.message}` : '改编失败', 'err');
      }
    } finally {
      emitter.cancel();
      remixEmitterRef.current = null;
      actionLockRef.current = false;
      if (mountedRef.current) {
        setRemixBusy(false);
        setRemixProgress(undefined);
        setRemixStage('');
      }
    }
  }, [design, toast]);

  const prepareAndOpenInstall = useCallback(async () => {
    if (!design || actionLockRef.current) return;
    actionLockRef.current = true;
    let emitter: ReturnType<typeof createProgressEmitter> | null = null;
    try {
      const targetId = bleSession.connected?.target?.id || 'pace-4';
      const openInstall = () => {
        nav.navigate('Install', {
          designId: design.id,
          name: design.name,
          coverUrl: design.coverUrl,
          key: design.key || design.id,
          allowRename: false,
          autoStart: true,
        });
      };
      /* 已下载过安装包：直接进安装屏发送；没下载过：先在详情页按钮里把读条跑完再进去。
         第 16 轮：缓存命中还必须核对机型 —— 换了手表/选择了别的目标机型时，旧缓存
         （package:meta / 旧 package:target）与当前目标不一致就不能复用，必须按当前机型重新准备。 */
      let has = downloaded;
      if (!has) has = await files.hasPackage(design.id).catch(() => false);
      if (has) {
        const meta = await kv.get<Record<string, any>>(`${PACKAGE_META_PREFIX}${design.id}`).catch(() => null);
        const legacyTarget = await kv.get<string>(`${LEGACY_PACKAGE_TARGET_PREFIX}${design.id}`).catch(() => '');
        const cachedTarget = String(meta?.targetId || legacyTarget || '');
        if (cachedTarget && cachedTarget !== targetId) {
          has = false;
        }
      }
      if (has) {
        if (mountedRef.current) setDownloaded(true);
        openInstall();
        return;
      }
      setInstallBusy(true);
      setInstallProgress(0);
      setInstallStage('正在下载表盘…');
      emitter = createProgressEmitter(ratio => {
        if (mountedRef.current) setInstallProgress(ratio);
      }, 64);
      installEmitterRef.current = emitter;
      try {
        await ensureInstallPackage({
          designId: design.id,
          key: design.key || design.id,
          name: design.name,
          coverUrl: design.coverUrl,
          targetId,
          onProgress: (ratio, label) => {
            if (!mountedRef.current) return;
            emitter?.push(ratio);
            if (label) setInstallStage(label);
          },
        });
        emitter.push(1);
        emitter.flush();
        if (!mountedRef.current) return;
        setDownloaded(true);
        setInstallStage('安装包已准备好');
        await new Promise<void>(resolve => setTimeout(resolve, 140));
        if (!mountedRef.current) return;
        openInstall();
      } catch (e) {
        if (mountedRef.current) {
          toast.show(e instanceof Error ? `准备安装包失败：${e.message}` : '准备安装包失败', 'err');
        }
      }
    } finally {
      emitter?.cancel();
      installEmitterRef.current = null;
      actionLockRef.current = false;
      if (mountedRef.current) {
        setInstallBusy(false);
        setInstallProgress(undefined);
        setInstallStage('');
      }
    }
  }, [design, downloaded, nav, toast]);

  /* 2026-12-18（站长：点了改编没反应、只看到「已放进创作中心」）：
     以前选「简易编辑器」时，只要元素映射不出图层就直接抛错 → 只弹一句 toast，用户停在原地
     「什么都没发生」。现在简易走不通就自动改走完整编辑器（改编稿本来就已经按完整工程存好），
     只有两条路都失败才报错。 */
  const chooseRemixEditor = useCallback(async (mode: RemixEditorMode) => {
    const prepared = remixPrepared;
    if (!prepared || remixBusy || remixOpeningRef.current || actionLockRef.current) return;
    remixOpeningRef.current = true;
    actionLockRef.current = true;
    setRemixPrepared(null);
    setRemixBusy(true);
    setRemixProgress(undefined);
    setRemixStage(mode === 'full' ? '正在打开完整编辑器…' : '正在打开简易编辑器…');
    try {
      /* FX-2661：Sheet 是 RN Modal。以前关 Sheet 后马上 nav.navigate，Modal 还在 dismiss，
         新编辑器偶尔被吞/盖住——表现就是点了「简易/完整编辑器」没正常进去。
         先等它真正退场（onClosed；最多 700ms 兜底）再导航。 */
      await waitForRemixSheetClosed();
      try {
        await openMarketRemixInEditor(nav, prepared, mode);
      } catch (e) {
        if (mode !== 'simple') throw e;
        setRemixStage('正在打开完整编辑器…');
        await openMarketRemixInEditor(nav, prepared, 'full');
      }
    } catch (e) {
      toast.show(
        e instanceof Error ? `改编失败：${e.message}。改编稿已保存在创作中心` : '改编失败，改编稿已保存在创作中心',
        'err',
      );
    } finally {
      remixOpeningRef.current = false;
      actionLockRef.current = false;
      if (mountedRef.current) {
        setRemixBusy(false);
        setRemixStage('');
      }
    }
  }, [nav, remixBusy, remixPrepared, toast, waitForRemixSheetClosed]);

  const toggleFavorite = useCallback(async () => {
    if (!design) return;
    const adding = !isFavorite(design.id);
    playReaction(favPulse);
    await toggle(design.id);
    if (account.user) {
      const key = encodeURIComponent(design.key || design.id);
      void accountCall('POST', `/api/account/designs/${key}/favorite`, {action: adding ? 'add' : 'remove'}).catch(
        () => {},
      );
    }
  }, [design, isFavorite, toggle, account.user, playReaction, favPulse]);

  /* FX-2237cm：更多改成自己的面板（不再用系统 Alert 菜单）。 */
  const [moreOpen, setMoreOpen] = useState(false);
  const openMore = useCallback(() => setMoreOpen(true), []);
  const openInBrowser = useCallback(() => {
    if (!design) return;
    setMoreOpen(false);
    void Linking.openURL(`${API_BASE}/user#d=${encodeURIComponent(design.key || design.id)}`);
  }, [design]);
  /* FX-2331：老架构提示里的「请联系我」→ 站长抖音主页（沿用关注跳转的 scheme/网页兜底）。 */
  const openLegacyContact = useCallback(() => {
    void openFollowTarget('douyin', DEFAULT_FOLLOW_CONFIG).then(result => {
      if (!result.ok) toast.show(result.hint || '未能打开抖音', 'normal');
    });
  }, [toast]);

  /* 2026-12-16：全 App 分享统一走同一个 ShareSheet（二维码 + 下方 App 按钮）。 */
  const [shareOpen, setShareOpen] = useState(false);
  const openShare = useCallback(() => {
    playReaction(sharePulse);
    setMoreOpen(false);
    setShareOpen(true);
  }, [playReaction, sharePulse]);
  const shareKey = String(design?.key || design?.id || '');
  const shareUrl = `${API_BASE}/user#d=${encodeURIComponent(shareKey)}`;

  useFocusEffect(
    useCallback(() => {
      /* FX-2320：如果冷启动恢复还没完成/上次失败，这里用本机已存密钥再恢复一次（会按需挂引擎）。 */
      if (!auth.isLoggedIn()) void auth.restore().catch(() => false);
      if (design?.id) {
        void files
          .hasPackage(design.id)
          .then(has => {
            if (mountedRef.current) setDownloaded(has);
          })
          .catch(() => {});
      }
    }, [design?.id]),
  );

  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backOnce = useRef(false);
  const finishBack = useCallback(() => {
    if (backOnce.current) return;
    backOnce.current = true;
    if (backTimer.current) {
      clearTimeout(backTimer.current);
      backTimer.current = null;
    }
    nav.goBack();
  }, [nav]);
  const closeDetail = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    mark('detail:close');
    if (heroFlight && heroRect) {
      heroVisible.value = 1;
      /* FX-2266：先把详情内容快速淡掉（140ms），再把封面飞回卡片；**等封面落地才退页**。
         原来 180ms 就 goBack，而飞行要 260ms —— 封面飞到一半被卸载，看起来就是「闪一下 +
         阴影留在原地」。 */
      pageP.value = withTiming(0, {duration: motionMs(140), easing: easing.standard});
      heroP.value = withTiming(0, {duration: motionMs(300), easing: easing.decel}, finished => {
        if (finished) runOnJS(finishBack)();
      });
    } else {
      /* FX-2683（站长：iOS 点开详情动画很完美，返回却要先「死一下」才播退场动画）：
         共享封面 heroFlight 现在是 false，旧逻辑却仍然先等 pageP 淡出 160ms 才 goBack，
         紧接着原生栈再播 220ms pop —— 这两段拼起来就是「停一下再返回」。
         打开已经是原生 push，返回也完全交给原生 pop，立刻 goBack，不再预淡出。 */
      finishBack();
    }
    backTimer.current = setTimeout(finishBack, 480);
  }, [finishBack, heroP, heroRect, heroVisible, heroFlight, pageP]);
  useEffect(() => () => {
    if (backTimer.current) clearTimeout(backTimer.current);
  }, []);

  /* 只在详情处于前台时接管返回：跳到编辑器等子页后必须把返回还给系统。 */
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        closeDetail();
        return true;
      });
      return () => sub.remove();
    }, [closeDetail]),
  );
  /* FX-2680（iOS 真机闪退：.ips 栈 = RNGestureHandler → Reanimated worklet → Hermes abort）：
     原先 `.onEnd` 是 UI 线程 worklet，里面调了普通 JS `motionMs()`（读模块级动效强度，
     UI 线程里只是一个 HostObject）→ `Object is not a function` → 跨 JSI 直接 abort。
     现在 worklet 里只读事件、写共享值、runOnJS；时长/曲线/withTiming/closeDetail 全在 JS 线程做；
     再包 try/catch，worklet 里万一抛错也不会把进程带走。 */
  const swipeSettle = useCallback((dismiss: boolean) => {
    if (dismiss) {
      /* FX-2683：退场交给原生 pop；不要再自己把页面 timing 推到屏幕外，
         否则会和原生返回动画叠成两段。保留当前跟手位移，松手立即 goBack。 */
      closeDetail();
      return;
    }
    swipeX.value = withTiming(0, {duration: motionMs(180), easing: easing.decel});
  }, [closeDetail, swipeX, width]);
  const edgeSwipe = Gesture.Pan()
    .enabled(Platform.OS === 'ios')
    .activeOffsetX([-14, 14])
    .failOffsetY([-18, 18])
    .onUpdate(e => {
      try {
        if (e.translationX > 0) swipeX.value = Math.min(width, e.translationX);
      } catch {}
    })
    .onEnd(e => {
      try {
        runOnJS(swipeSettle)(e.translationX > 96 || e.velocityX > 700);
      } catch {}
    });

  /* 2026-12-16（站长：离线内容点已缓存表盘点进去「没有找到这款表盘」）：
     本机缓存包 / 自己做的草稿包 id 不一定在云端公开目录里（或已下架/离线目录读不到）。
     只要本机真有这份包/草稿，就用本机元数据合成一份可展示的详情，不再把本机内容判成「没找到」。 */
  const loadLocalDesign = useCallback(async (id: string): Promise<Design | null> => {
    const hasPkg = await files.hasPackage(id).catch(() => false);
    const lib = (await readLibrary().catch(() => [])).find(item => item.id === id) || null;
    const draft = await getDraft(id).catch(() => null);
    if (!hasPkg && !lib && !draft) return null;
    const draftName = String((draft as {name?: string} | null)?.name || '');
    const name = realPackageName(lib?.name) || realPackageName(draftName);
    const coverUrl = String(lib?.coverUrl || (draft as {design?: {coverUri?: string}} | null)?.design?.coverUri || '').trim();
    const palette = (draft as {design?: {palette?: [string, string]}} | null)?.design?.palette;
    return {
      id,
      key: id,
      name: name || `表盘 ${id.slice(-6).toUpperCase()}`,
      author: '',
      summary: hasPkg ? '已缓存到本机的离线表盘。' : '本机草稿表盘。',
      ...(coverUrl ? {coverUrl} : null),
      ...(Array.isArray(palette) && palette.length >= 2 ? {palette: [palette[0], palette[1]] as [string, string]} : null),
      stats: {likes: 0, installs: 0, downloads: 0},
    };
  }, []);

  const load = useCallback(async () => {
    const id = String(route.params.designId || '');
    setLoading(true);
    setError(null);
    try {
      /* FX-2288：详情打开时向服务端同一份公开目录核一次（已下架/改时间/改 ID 与网页同步）。 */
      const found = await repo.getDesign(route.params.designId, {fresh: true});
      if (!found) {
        const local = await loadLocalDesign(id);
        if (local) {
          setDesign(local);
          setDownloaded(await files.hasPackage(id).catch(() => true));
        } else {
          setError('没有找到这款表盘');
        }
      } else {
        setDesign(found);
        setDownloaded(await files.hasPackage(found.id));
      }
    } catch (e) {
      const local = await loadLocalDesign(id);
      if (local) {
        setDesign(local);
        setDownloaded(await files.hasPackage(id).catch(() => true));
      } else {
        setError(e instanceof Error ? e.message : '请求失败');
      }
    } finally {
      setLoading(false);
    }
  }, [loadLocalDesign, repo, route.params.designId]);

  useEffect(() => {
    void load();
  }, [load]);

  /* FX-2237bs（站长）：「表盘详情页不应该有评论，会大大增加审核压力」；FX-2669 再次确认：
     表盘详情页评论系统整体移除 —— App 与网页用户端均无评论列表 / 提交框 / 请求（服务端旧接口仅留给跑友反馈复用）。 */

  const installState: InstallState = useMemo(() => {
    if (forcedState !== 'auto') return forcedState;
    // 第二轮起所有作品都能在本地编译，所以「没有设计包」不再是终点；
    // 真正的门槛是：能不能编译（引擎舱）+ 有没有登录 + 有没有连手表。
    if (downloaded) return 'downloaded';
    if (offline) return 'offline';
    return 'not-downloaded';
  }, [downloaded, offline, forcedState]);

  /* 服务端安装口径：none = 后台既没有 ZIP 也没有可渲染 BIN/工程源 ⇒ App 显示「等待适配」。
     zip / legacy-bin 都算已适配（ZIP 本机编译，legacy-bin 服务器按机型出 BIN）。 */
  const waitingForAdapter = design?.installMode === 'none';

  const primaryLabel =
    waitingForAdapter
      ? '等待适配'
      : installState === 'no-package'
      ? '这款暂不支持直接安装'
      : installState === 'offline'
      ? '需要联网下载一次'
      : installState === 'downloaded'
      ? loggedIn
        ? '安装到手表'
        : '登录后安装'
      : '下载并安装';

  const primaryDisabled =
    waitingForAdapter ||
    installState === 'no-package' ||
    installState === 'offline';
  /* FX-2683：安装 / 改编共用一个忙碌态 —— 任意一个在跑时两颗按钮都禁用（对齐 Link busy）。 */
  const actionBusy = installBusy || remixBusy;

  if (loading) {
    return (
      <View style={styles.overlay}>
        <Animated.View style={[styles.root, pageStyle, {paddingTop: insets.top + 8}]}>
        <View style={{alignItems: 'center', paddingTop: 56}}>
          <Skeleton width={Math.min(220, Math.round(width * 0.54))} height={Math.min(220, Math.round(width * 0.54))} style={{borderRadius: 110}} />
        </View>
        <View style={styles.skeletonBody}>
          <Skeleton width={'55%'} height={26} />
          <Skeleton width={'35%'} height={14} style={{marginTop: space.m}} />
          <Skeleton width={'100%'} height={14} style={{marginTop: space.xl}} />
          <Skeleton width={'90%'} height={14} style={{marginTop: space.s}} />
        </View>
        </Animated.View>
      </View>
    );
  }

  if (error || !design) {
    return (
      <View style={styles.overlay}>
        <Animated.View style={[styles.root, pageStyle, {paddingTop: insets.top + 40}]}>
          <View style={[styles.backSlot, {top: insets.top + space.s}]}>
            <BackButton onPress={closeDetail} />
          </View>
          <ErrorState reason={error ?? '没有找到这款表盘'} onRetry={() => void load()} />
        </Animated.View>
      </View>
    );
  }

  const favorited = isFavorite(design.id);

  return (
    <GestureDetector gesture={edgeSwipe}>
      <View style={styles.overlay}>
        <Animated.View style={[styles.root, pageStyle]}>
                <OfflineBanner visible={offline} />
        <ScrollView
          contentContainerStyle={{paddingBottom: 132 + insets.bottom}}
          showsVerticalScrollIndicator={false}>
          <Animated.View style={[styles.hero, {paddingTop: insets.top + 56}]}>
            <View
              ref={coverRef as any}
              collapsable={false}
              onLayout={() => {
                const node = coverRef.current as any;
                node?.measureInWindow?.((x: number, y: number, w: number, h: number) => {
                  if (!mountedRef.current) return;
                  mark('detail:hero:target');
                  setHeroRect({x, y, w, h});
                });
              }}
              style={[styles.coverTarget, {borderRadius: coverSize / 2}]}>
              <Cover
                coverUrl={design.coverUrl}
                palette={design.palette}
                seed={design.id}
                size={coverSize}
                height={coverSize}
                rounded={true}
                detail
              />
            </View>
          </Animated.View>

        <View style={styles.content}>
          <View style={styles.titleRow}>
            <Text
              variant="headline"
              weight="700"
              numberOfLines={1}
              ellipsizeMode="tail"
              align="center"
              style={styles.name}
              onLongPress={() =>
                setForcedState(prev =>
                  prev === 'auto'
                    ? 'not-downloaded'
                    : prev === 'not-downloaded'
                    ? 'downloaded'
                    : prev === 'downloaded'
                    ? 'offline'
                    : prev === 'offline'
                    ? 'no-package'
                    : 'auto',
                )
              }>
              {design.name}
            </Text>
          </View>
          {forcedState !== 'auto' ? (
            <Text variant="label" color="warn" align="center" style={styles.forced}>
              验收开关：安装按钮固定为「{forcedState}」，再长按标题切下一个
            </Text>
          ) : null}

          {/* FX-2216：作者行可点 —— 进入公开作者主页（与网页 #/author/<slug> 对齐）。 */}
          {(() => {
            const slug = design.authorSlug || design.authors?.[0]?.slug || '';
            const open = () => {
              if (!slug) {
                toast.show('这位作者还没有公开主页', 'normal');
                return;
              }
              nav.navigate('Author', {slug});
            };
            return (
              <Pressable
                onPress={open}
                scaleTo={0.98}
                accessibilityLabel={`查看作者 ${design.author ?? ''} 的主页`}
                style={[styles.authorRow, styles.centered]}>
                <Avatar name={design.author} size={20} uri={design.authors?.[0]?.avatarUrl} />
                <Text variant="caption" color={slug ? 'accent' : 'muted'} weight={slug ? '600' : undefined} style={styles.authorName}>
                  {design.author ?? '未署名'}
                </Text>
                {design.authorVerified ? <VerifiedBadge label="已认证作者" /> : null}
                {slug ? <Icon name="chevronRight" size={13} color="muted2" /> : null}
              </Pressable>
            );
          })()}

          {design.legacyArch ? <LegacyArchNotice onPressContact={openLegacyContact} /> : null}

          {/* FX-2683（站长）：安装次数不要做成抢眼的大数字卡片，风格对齐网页端详情页——
             作者行下面一行弱视觉的小字：图标 +「已被安装 N 次」，数字用正文色加粗，0/未取到不显示。 */}
          {installs > 0 ? (
            <View style={styles.installsLine}>
              <Icon name="download" size={14} color="muted" />
              <Text variant="caption" color="muted" style={styles.installsText}>已被安装</Text>
              <RollingDigits
                value={installs.toLocaleString('zh-CN')}
                fontSize={12.5}
                color={colors.text}
                weight="600"
                edgeColor={colors.bg}
              />
              <Text variant="caption" color="muted" style={styles.installsText}>次</Text>
            </View>
          ) : null}

          {/* 点赞 / 收藏 / 分享 / 更多：网页有的能力在 App 里补齐，不再只留一个心。 */}
          <View style={styles.actions}>
            <Pressable onPress={() => void toggleLike()} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="点赞">
              <Animated.View style={likeIconStyle}>
                <Icon name="heart" size={22} color={liked ? 'accent' : 'ink'} filled={liked} />
              </Animated.View>
              <View style={styles.likeLabelRow}>
                <Text variant="label" weight="700" color={liked ? 'accent' : 'muted'}>点赞</Text>
                {likes > 0 ? (
                  <RollingDigits
                    value={likes}
                    fontSize={11}
                    color={liked ? colors.accent : colors.muted}
                    weight="700"
                    edgeColor={colors.bg}
                  />
                ) : null}
              </View>
            </Pressable>
            <Pressable onPress={() => void toggleFavorite()} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="收藏">
              <Animated.View style={favIconStyle}>
                <Icon name="star" size={22} color={favorited ? 'accent' : 'ink'} filled={favorited} />
              </Animated.View>
              <Text variant="label" weight="700" color={favorited ? 'accent' : 'muted'}>
                收藏
              </Text>
            </Pressable>
            <Pressable onPress={openShare} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="分享">
              <Animated.View style={shareIconStyle}>
                <Icon name="share" size={22} color="ink" />
              </Animated.View>
              <Text variant="label" weight="700" color="muted">
                分享
              </Text>
            </Pressable>
            <Pressable onPress={openMore} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="更多">
              <Icon name="more" size={22} color="ink" />
              <Text variant="label" weight="700" color="muted">
                更多
              </Text>
            </Pressable>
          </View>

          <Divider style={styles.divider} />

          <Text
            variant="secondary"
            color="muted"
            numberOfLines={expanded ? undefined : 3}
            style={styles.summary}>
            {design.summary ?? '作者还没写简介。'}
          </Text>
          {(design.summary?.length ?? 0) > 60 ? (
            <Pressable onPress={() => setExpanded(v => !v)} scaleTo={0.98} style={styles.expand}>
              <Text variant="caption" color="accent" weight="600">
                {expanded ? '收起' : '展开'}
              </Text>
            </Pressable>
          ) : null}

          <Divider style={styles.divider} />

          {isExample ? (
            <Animated.View entering={FadeIn} style={styles.exampleBox}>
              <Icon name="info" size={14} color="warn" />
              <Text variant="label" color="warn" style={styles.exampleText}>
                示例数据：当前展示的是本地 fixtures，不是线上真实作品
              </Text>
            </Animated.View>
          ) : null}
        </View>
      </ScrollView>


      <View style={[styles.backSlot, {top: insets.top + space.s}]}>
        <BackButton onPress={closeDetail} />
      </View>
      <View style={[styles.bottomBar, {paddingBottom: insets.bottom + space.m}]}>
        <Button
          label={installBusy ? (installStage || '正在准备安装包…') : primaryLabel}
          onPress={() => {
            if (waitingForAdapter || actionBusy) return;
            /* FX-2323（对齐 Link：先把安装包准备好，再发送到手表）：
               没下载过安装包时先在按钮里连续跑「下载 → 编译 → 保存」读条，准备好后才进入安装屏；
               已下载过则直接进入安装屏发送。市场/上架作品不能改名字。 */
            void prepareAndOpenInstall();
          }}
          loading={installBusy && installProgress === undefined}
          progress={installBusy && installProgress !== undefined ? installProgress : undefined}
          disabled={primaryDisabled || actionBusy}
          full
        />
        {waitingForAdapter ? (
          <Text variant="label" color="warn" align="center" style={styles.hint}>
            后台还没有补上这款的安装包（ZIP/BIN）；补上后这里会显示「安装」。
          </Text>
        ) : installState === 'offline' ? (
          <Text variant="label" color="muted2" align="center" style={styles.hint}>
            需要联网下载一次
          </Text>
        ) : installState === 'no-package' ? (
          <Text variant="label" color="muted2" align="center" style={styles.hint}>
            这款暂不支持直接安装
          </Text>
        ) : installState === 'downloaded' && !loggedIn ? (
          <Text variant="label" color="muted2" align="center" style={styles.hint}>
            装表需要登录一次高驰账号（登录密钥保存在本机，之后会自动恢复，不用重复登录）
          </Text>
        ) : null}
        <Button
          label="改编"
          variant="secondary"
          size="small"
          loading={remixBusy}
          progress={remixBusy && remixProgress !== undefined ? remixProgress : undefined}
          disabled={actionBusy}
          accessibilityHint={remixBusy ? remixStage : installBusy ? '安装包正在准备，完成后再改编' : undefined}
          onPress={() => void startRemix()}
          style={styles.secondary}
        />
      </View>

      {/* 2026-12-16（Link 逻辑）：下载完表盘后问用户用简易还是完整编辑器改编。 */}
      <Sheet visible={Boolean(remixPrepared)} onClose={() => setRemixPrepared(null)} heightRatio={0.46}
        onClosed={() => {
          const finish = remixSheetClosedRef.current;
          remixSheetClosedRef.current = null;
          finish?.();
        }}>
        <View style={styles.remixSheet}>
          <Text variant="headline" weight="700">用哪个编辑器改编？</Text>
          <Text variant="caption" color="muted" style={styles.remixLead}>
            {remixPrepared ? `已下载「${remixPrepared.name}」并放进创作中心；改编稿从原表盘原样开始。` : ''}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="用完整编辑器改编"
            onPress={() => void chooseRemixEditor('full')}
            scaleTo={0.98}
            style={styles.remixRow}>
            <View style={styles.remixIcon}>
              <Icon name="sliders" size={22} color="accent" />
            </View>
            <View style={styles.remixMeta}>
              <View style={styles.remixTitleRow}>
                <Text variant="secondary" weight="700">完整编辑器</Text>
                <Text variant="label" weight="700" color="muted2" style={styles.remixBeta}>beta 版</Text>
              </View>
              <Text variant="label" color="muted2" style={styles.remixDesc}>
                全部页签 + 原始键，适合深度调整。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="用简易编辑器改编"
            onPress={() => void chooseRemixEditor('simple')}
            scaleTo={0.98}
            style={styles.remixRow}>
            <View style={styles.remixIcon}>
              <Icon name="dial" size={22} color="accent" />
            </View>
            <View style={styles.remixMeta}>
              <Text variant="secondary" weight="700">简易编辑器</Text>
              <Text variant="label" color="muted2" style={styles.remixDesc}>
                步骤式修改这块表盘；官方字体和背景会一起带过去。
              </Text>
            </View>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Button label="取消" variant="ghost" full onPress={() => setRemixPrepared(null)} />
        </View>
      </Sheet>

        <ShareSheet
          visible={shareOpen}
          onClose={() => setShareOpen(false)}
          title="分享这款表盘"
          subtitle={design.name}
          shareTitle={design.name}
          shareText={`${design.name}${design.author ? ` · ${design.author}` : ''}\n${shareUrl}`}
          url={shareUrl}
          qrCaption="手机扫码查看表盘详情并选择机型安装"
          onOpenBrowser={openInBrowser}
        />

        <Sheet visible={moreOpen} onClose={() => setMoreOpen(false)} heightRatio={0.46}>
          <View style={styles.moreSheet}>
            <Text variant="headline" weight="700">更多</Text>
            {/* FX-2288（站长）：与网页详情页「更多」同一份内容 —— 上传时间 / 更新时间 / 表盘 · ID。
                数据来自服务端同一份公开目录，时间格式与网页 fmtDate 一致（YYYY-MM-DD）。 */}
            <View style={styles.moreInfo}>
              <View style={styles.moreInfoRow}>
                <Text variant="label" color="muted">上传时间</Text>
                <Text variant="label" weight="600" style={styles.moreInfoValue}>
                  {fmtDay(design.createdAt || design.listedAt)}
                </Text>
              </View>
              <View style={styles.moreInfoRow}>
                <Text variant="label" color="muted">更新时间</Text>
                <Text variant="label" weight="600" style={styles.moreInfoValue}>
                  {fmtDay(design.updatedAt)}
                </Text>
              </View>
              <View style={styles.moreInfoRow}>
                <Text variant="label" color="muted">表盘 · ID</Text>
                <Text variant="label" weight="600" style={styles.moreInfoValue} numberOfLines={1}>
                  {String(design.numId ?? design.key ?? design.id)}
                </Text>
              </View>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="在浏览器打开" onPress={openInBrowser} style={styles.moreRow}>
              <Icon name="forward" size={20} color="text" />
              <Text variant="body" weight="600" style={{flex: 1}}>在浏览器打开</Text>
              <Icon name="chevronRight" size={16} color="muted2" />
            </Pressable>
            <Button label="取消" variant="ghost" full onPress={() => setMoreOpen(false)} />
          </View>
        </Sheet>
      </Animated.View>
      {heroFlight && origin && heroRect ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.heroFlight,
            heroRect ? {left: heroRect.x, top: heroRect.y, width: heroRect.w, height: heroRect.h, borderRadius: heroRect.w / 2} : null,
            heroStyle,
          ]}>
          {origin.coverUrl ? (
            <Image source={{uri: origin.coverUrl}} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} />
          ) : (
            <View style={[StyleSheet.absoluteFill, {backgroundColor: origin.palette?.[0] ?? colors.sand}]} />
          )}
        </Animated.View>
      ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg, overflow: 'hidden'},
  /* FX-2237bx：视差遮罩 —— 底下留一层透明 + 遮罩，详情页本身是「盖上去的卡片」。 */
  overlay: {flex: 1, backgroundColor: 'transparent'},
  heroFlight: {position: 'absolute', zIndex: 9999, overflow: 'hidden', backgroundColor: colors.bg},
  scrim: {backgroundColor: '#000000'},
  card: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    marginTop: 10,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 18,
    shadowOffset: {width: 0, height: 8},
    elevation: 16,
  },
  centered: {justifyContent: 'center'},
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    marginTop: space.xl,
    paddingVertical: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  /* 2026-12-16：改编编辑器选择（与创作中心同一套文案/样式）。 */
  remixSheet: {paddingHorizontal: space.l, paddingBottom: space.l, gap: space.s},
  remixLead: {lineHeight: 20},
  remixRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    padding: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.panel2,
  },
  remixIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  remixMeta: {flex: 1, minWidth: 0},
  remixTitleRow: {flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap'},
  remixBeta: {fontSize: 11},
  remixDesc: {marginTop: 2, lineHeight: 16},
  /* FX-2237cm：自定义「更多」抽屉。 */
  moreSheet: {paddingHorizontal: space.l, paddingBottom: space.l, gap: space.s},
  moreInfo: {
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: 4,
  },
  moreInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.m,
    paddingVertical: 10,
  },
  moreInfoValue: {flexShrink: 1, minWidth: 0, textAlign: 'right'},
  moreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  actionItem: {alignItems: 'center', gap: 6, minWidth: 64, minHeight: 44, justifyContent: 'center'},
  likeLabelRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3},
  hero: {alignItems: 'center', backgroundColor: colors.bg, paddingBottom: space.l},
  coverTarget: {alignSelf: 'center'},
  skeletonBody: {padding: space.screenPadding},
  content: {
    marginTop: 0,
    backgroundColor: colors.bg,
    paddingHorizontal: space.screenPadding,
    paddingTop: space.s,
    minHeight: 400,
  },
  titleRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', width: '100%'},
  forced: {marginTop: space.xs},
  name: {fontSize: 24, lineHeight: 30, flexShrink: 1, minWidth: 0, textAlign: 'center'},
  authorRow: {flexDirection: 'row', alignItems: 'center', marginTop: space.s},
  authorName: {marginLeft: space.s},
  models: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.l},
  modelChip: {marginRight: space.s, marginTop: space.xs},
  stats: {marginTop: space.m},
  installsLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 4,
    marginBottom: 2,
  },
  installsText: {fontSize: 12.5},
  divider: {marginVertical: space.l},
  summary: {fontSize: 15, lineHeight: 24},
  expand: {paddingVertical: space.s},
  exampleBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    padding: space.m,
    marginTop: space.m,
  },
  exampleText: {marginLeft: space.s, flex: 1},
  backSlot: {position: 'absolute', left: space.l, zIndex: 20},
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.screenPadding,
    paddingTop: space.m,
    backgroundColor: colors.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  hint: {marginTop: space.xs},
  secondary: {marginTop: space.s, height: 40},
});

