import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  BackHandler,
  Clipboard,
  Image,
  Linking,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import {SvgXml} from 'react-native-svg';
import Animated, {useAnimatedStyle, useSharedValue, withTiming, FadeIn, runOnJS} from 'react-native-reanimated';
import {easing, motionMs} from '../../design/motion';
import {clearDetailOrigin, getDetailOrigin} from '../../ui/detailOrigin';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation, useRoute, useFocusEffect, type RouteProp} from '@react-navigation/native';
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
import {OfflineBanner} from '../../ui/OfflineBanner';
import {useToast} from '../../ui/Toast';
import {hapticLight, hapticSuccess} from '../../ui/haptics';
import {openMarketDesignAsDraft} from '../editor/openAsEditor';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {accountCall} from '../../web/account/client';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {mark} from '../../app/breadcrumb';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {rememberPackage} from '../../data/local/library';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {bleSession} from '../../ble/session';
import {watchConnection} from '../../ble/connection';
import {assertWatchfaceBin, compilePackage, parseDesignPackage} from '../../engine/bridge';
import {saveDraft} from '../../data/local/drafts';
import {createProject} from '../../editor-core';
import {saveProProject} from '../../data/local/proProject';
import {auth} from '../../ble/auth';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type InstallState = 'no-package' | 'not-downloaded' | 'downloaded' | 'offline';

/** 服务端 `/api/public/qr` 返回 `data:image/svg+xml;charset=utf-8,<encoded svg>`（与网页同一张码面）。 */
function svgFromDataUri(uri: string): string {
  const text = String(uri || '');
  const comma = text.indexOf(',');
  if (comma < 0) return '';
  const head = text.slice(0, comma);
  const body = text.slice(comma + 1);
  if (/;base64/i.test(head)) {
    try {
      const bin = globalThis.atob ? globalThis.atob(body) : '';
      return bin ? decodeURIComponent(escape(bin)) : '';
    } catch {
      return '';
    }
  }
  try {
    return decodeURIComponent(body);
  } catch {
    return body;
  }
}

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
  const heroFlight = Boolean(origin) && Platform.OS !== 'ios';
  const closing = useRef(false);
  const [heroRect, setHeroRect] = useState<{x: number; y: number; w: number; h: number} | null>(null);
  const heroVisible = useSharedValue(heroFlight ? 1 : 0);
  const heroP = useSharedValue(0);
  const pageP = useSharedValue(0);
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

  useEffect(() => () => {
    mountedRef.current = false;
    clearDetailOrigin();
  }, []);

  const pageStyle = useAnimatedStyle(() => ({opacity: pageP.value}));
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

  const [design, setDesign] = useState<Design | null>(null);


  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  /* FX-2237i：表盘下载/打包的进度直接画在底部主按钮里（不再弹全局浮层）。 */
  const [downloadProgress, setDownloadProgress] = useState<number | null | undefined>(undefined);
  const [downloadStage, setDownloadStage] = useState('');
  // 四态验收开关：长按标题在水印之间循环（正常 → 未下载 → 已下载 → 离线 → 无设计包）
  const [forcedState, setForcedState] = useState<'auto' | InstallState>('auto');
  const [loggedIn, setLoggedIn] = useState(auth.isLoggedIn());
  const [liked, setLiked] = useState(false);
  const [likes, setLikes] = useState(0);

  useEffect(() => {
    setLikes(design?.stats?.likes ?? 0);
    setLiked(false);
  }, [design?.id, design?.stats?.likes]);

  const toggleLike = useCallback(async () => {
    if (!design) return;
    const next = !liked;
    /* FX-2237ai：点赞 = 成功触感 + 礼花；取消只轻震。 */
    if (next) {
      hapticSuccess();
    } else {
      hapticLight();
    }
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
  }, [design, liked, account.user, toast]);

  const toggleFavorite = useCallback(async () => {
    if (!design) return;
    const adding = !isFavorite(design.id);
    if (adding) {
      hapticSuccess();
    } else {
      hapticLight();
    }
    await toggle(design.id);
    if (account.user) {
      const key = encodeURIComponent(design.key || design.id);
      void accountCall('POST', `/api/account/designs/${key}/favorite`, {action: adding ? 'add' : 'remove'}).catch(
        () => {},
      );
    }
  }, [design, isFavorite, toggle, account.user]);

  const shareFace = useCallback(async () => {
    if (!design) return;
    const url = `${API_BASE}/user#d=${encodeURIComponent(design.key || design.id)}`;
    try {
      await Share.share({
        message: `${design.name}${design.author ? ` · ${design.author}` : ''}\n${url}`,
        url,
        title: design.name,
      });
    } catch {
      /* 用户取消分享 */
    }
  }, [design]);

  /* FX-2237cm：更多改成自己的面板（不再用系统 Alert 菜单）。 */
  const [moreOpen, setMoreOpen] = useState(false);
  const openMore = useCallback(() => setMoreOpen(true), []);
  const openInBrowser = useCallback(() => {
    if (!design) return;
    setMoreOpen(false);
    void Linking.openURL(`${API_BASE}/user#d=${encodeURIComponent(design.key || design.id)}`);
  }, [design]);

  /* FX-2290（站长）：分享面板与网页端同一套 —— 专门一张分享二维码（同一 `/api/public/qr` 码面），
     扫码去表盘详情页；另有「一键分享 / 复制链接 / 在浏览器打开」。 */
  const [shareOpen, setShareOpen] = useState(false);
  const [qrXml, setQrXml] = useState('');
  const [qrUri, setQrUri] = useState('');
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState('');
  const openShare = useCallback(() => {
    setMoreOpen(false);
    setShareOpen(true);
  }, []);
  const shareKey = String(design?.key || design?.id || '');
  const qrSize = Math.min(220, Math.max(160, Math.round(width * 0.52)));
  useEffect(() => {
    if (!shareOpen || !design) return;
    let alive = true;
    setQrLoading(true);
    setQrError('');
    setQrXml('');
    setQrUri('');
    const url = `${API_BASE}/user#d=${encodeURIComponent(design.key || design.id)}`;
    fetch(`${API_BASE}/api/public/qr?text=${encodeURIComponent(url)}`, {headers: {Accept: 'application/json'}})
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j: {qrCode?: string}) => {
        if (!alive) return;
        const code = String(j?.qrCode || '');
        if (!code) throw new Error('二维码为空');
        if (code.startsWith('data:image/svg+xml')) {
          const xml = svgFromDataUri(code);
          if (xml) setQrXml(xml);
          else setQrUri(code);
        } else {
          setQrUri(code);
        }
      })
      .catch(() => {
        if (alive) setQrError('二维码生成失败，请稍后再试');
      })
      .finally(() => {
        if (alive) setQrLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [shareOpen, design]);

  useFocusEffect(
    useCallback(() => {
      setLoggedIn(auth.isLoggedIn());
    }, []),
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
      pageP.value = withTiming(0, {duration: motionMs(160), easing: easing.standard}, finished => {
        if (finished) runOnJS(finishBack)();
      });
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      /* FX-2288：详情打开时向服务端同一份公开目录核一次（已下架/改时间/改 ID 与网页同步）。 */
      const found = await repo.getDesign(route.params.designId, {fresh: true});
      if (!found) {
        setError('没有找到这款表盘');
      } else {
        setDesign(found);
        setDownloaded(await files.hasPackage(found.id));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '请求失败');
    } finally {
      setLoading(false);
    }
  }, [repo, route.params.designId]);

  useEffect(() => {
    void load();
  }, [load]);

  /* FX-2237i：打开表盘就开始在后台静默连回上次的手表，用户不用再等/手动点连接。 */
  useEffect(() => {
    void watchConnection.connectSilently();
  }, []);

  /* FX-2237bs（站长）：「表盘详情页不应该有评论，会大大增加审核压力」——
     评论列表与发表入口、以及它们的状态/请求整个移除（服务端接口保留，网页端如需再开）。 */

  const installState: InstallState = useMemo(() => {
    if (forcedState !== 'auto') return forcedState;
    // 第二轮起所有作品都能在本地编译，所以「没有设计包」不再是终点；
    // 真正的门槛是：能不能编译（引擎舱）+ 有没有登录 + 有没有连手表。
    if (downloaded) return 'downloaded';
    if (offline) return 'offline';
    return 'not-downloaded';
  }, [downloaded, offline, forcedState]);

  const doDownload = async (): Promise<boolean> => {
    if (!design) return false;
    setBusy(true);
    try {
      const key = design.key || design.id;
      /* FX-2304：网页/目录不再要求用户选机型；App 只按当前连接手表的目标分辨率编译。
         未连接时沿用默认目标（安装向导里连接后仍会按实际手表校验）。 */
      const targetId = bleSession.connected?.target?.id ?? 'pace-4';

      /* FX-2218（站长 2026-12-12 再定口径）：
         「浏览的和网页一模一样；要装就直接拉 ZIP，拉下来自己编译成 BIN 再装。
           服务器不再默认帮用户存 BIN。」
         ⇒ 有 ZIP：下载 ZIP → 本机编译；**编译失败就如实报错，不再偷偷换成服务器 BIN**。
         ⇒ 没 ZIP（老作品）：才走服务器按机型现渲染的过渡路径。
         FX-2304：新作品只有一份 ZIP，下载不再带机型参数。 */
      let bin: Uint8Array | null = null;
      setDownloadProgress(0);
      setDownloadStage('正在下载表盘…');
      const pkg = await downloadBytesWithProgress(
        `${API_BASE}/api/public/design-package?key=${encodeURIComponent(key)}`,
        {label: '正在下载表盘…', silent: true, onProgress: ratio => setDownloadProgress(ratio)},
      );
      if (pkg.ok && pkg.bytes) {
        const zip = pkg.bytes;
        setDownloadProgress(null);
        setDownloadStage('正在打包表盘…');
        try {
          const out = await compilePackage(zip, targetId, (ratio, stage) => {
            setDownloadProgress(ratio);
            if (stage) setDownloadStage(stage);
          });
          bin = out.bytes;
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          throw new Error(`服务器有 ZIP，但在这台手机上没编译成功（${why}）；请重试，持续失败请反馈`);
        }
      } else if (pkg.status !== 404) {
        throw new Error(`取 ZIP 失败（${pkg.status || pkg.error || '网络错误'}）`);
      }
      if (!bin) {
        /* 老作品没有 ZIP 才走这条：服务器按机型现渲染成品（过渡口径，不是默认）。 */
        setDownloadProgress(0);
        setDownloadStage('正在下载表盘…');
        const art = await downloadBytesWithProgress(
          `${API_BASE}/api/public/catalog/artifact?key=${encodeURIComponent(key)}&target=${encodeURIComponent(targetId)}`,
          {label: '正在下载表盘…', silent: true, onProgress: ratio => setDownloadProgress(ratio)},
        );
        if (!art.ok || !art.bytes) {
          throw new Error(
            art.status === 404 || pkg.status === 404
              ? '这款表盘在服务器上还没有生成可安装包（不是你的网络或账号问题），请稍后重试或联系站长'
              : art.error
                ? `这款表盘没有下载成功：${art.error}`
                : '这款表盘还没有可安装的 ZIP',
          );
        }
        bin = art.bytes;
      }
      assertWatchfaceBin(bin);
      await files.savePackage(design.id, bin);
      await kv.set(`package:target:${design.id}`, targetId);
      /* 2026-12-14：记下名字与封面（离线中心不再只显示一串作品 id）。 */
      await rememberPackage({id: design.id, name: design.name, coverUrl: design.coverUrl, targetId}).catch(() => {});
      void enforceCacheLimit(undefined, {keepId: design.id}).catch(() => {});
      /* 2026-12-15（站长）：下载后也要进创作中心草稿（官方/社区作品都落一份可再编辑的稿）。
         同一个作品重复下载只更新同一份草稿（id 稳定），不产生重复卡。 */
      if (pkg.ok && pkg.bytes) {
        try {
          const parsed = await parseDesignPackage(pkg.bytes);
          const rawDesign = parsed?.design && typeof parsed.design === 'object' ? parsed.design as Record<string, any> : null;
          if (rawDesign && (Array.isArray(rawDesign.components) || Array.isArray(rawDesign.layers))) {
            const draftId = `dl-${String(key).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)}`;
            const coverUrl = String(design.coverUrl || '');
            const coverUri = /^(https?:|data:|file:)/i.test(coverUrl)
              ? coverUrl
              : coverUrl
                ? `${API_BASE}${coverUrl.startsWith('/') ? '' : '/'}${coverUrl}`
                : undefined;
            const savedDesign: Record<string, any> = {...(rawDesign as Record<string, any>), ...(coverUri ? {coverUri} : null), name: design.name};
            const simple = Array.isArray(savedDesign.layers) && !Array.isArray(savedDesign.components);
            await saveDraft({
              id: draftId,
              name: design.name,
              targetId,
              updatedAt: new Date().toISOString(),
              design: savedDesign as any,
              editorMode: simple ? 'wizard' : 'advanced',
              ...(simple ? {wizardStep: 'model'} : null),
            }).catch(() => {});
            if (!simple) {
              await saveProProject(draftId, createProject({design: savedDesign as any, manifest: parsed.manifest as any, name: design.name})).catch(() => {});
            }
          }
        } catch {
          /* 解析失败不影响下载/安装；草稿只是附带保存。 */
        }
      }
      setDownloaded(true);
      toast.show('已准备好，可以装到手表了', 'ok');
      return true;
    } catch (e) {
      toast.show(e instanceof Error ? `下载失败：${e.message}` : '下载失败', 'err');
      return false;
    } finally {
      setDownloadProgress(undefined);
      setDownloadStage('');
      setBusy(false);
    }
  };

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
      : busy
      ? downloadStage || '正在下载…'
      : '下载并安装';

  const primaryDisabled =
    waitingForAdapter ||
    installState === 'no-package' ||
    installState === 'offline';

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

          {/* 点赞 / 收藏 / 分享 / 更多：网页有的能力在 App 里补齐，不再只留一个心。 */}
          <View style={styles.actions}>
            <Pressable onPress={() => void toggleLike()} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="点赞">
              <Icon name="heart" size={22} color={liked ? 'accent' : 'ink'} filled={liked} />
              <Text variant="label" weight="700" color={liked ? 'accent' : 'muted'}>
                点赞{likes > 0 ? ` ${likes}` : ''}
              </Text>
            </Pressable>
            <Pressable onPress={() => void toggleFavorite()} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="收藏">
              <Icon name="star" size={22} color={favorited ? 'accent' : 'ink'} filled={favorited} />
              <Text variant="label" weight="700" color={favorited ? 'accent' : 'muted'}>
                收藏
              </Text>
            </Pressable>
            <Pressable onPress={openShare} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="分享">
              <Icon name="share" size={22} color="ink" />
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
          label={primaryLabel}
          onPress={() => {
            if (busy || waitingForAdapter) return;
            if (installState === 'not-downloaded') {
              void doDownload().then(ok => {
                if (ok) nav.navigate('Install', {designId: design.id, name: design.name, coverUrl: design.coverUrl});
              });
            } else if (installState === 'downloaded') {
              nav.navigate('Install', {designId: design.id, name: design.name, coverUrl: design.coverUrl});
            }
          }}
          disabled={primaryDisabled}
          loading={busy}
          progress={busy ? (downloadProgress ?? null) : undefined}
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
            首次装表需要登录一次 COROS 账号（只保存在内存）
          </Text>
        ) : null}
        <Button
          label="改编"
          variant="secondary"
          size="small"
          onPress={() => void openMarketDesignAsDraft(nav, design)}
          style={styles.secondary}
        />
      </View>

        <Sheet visible={shareOpen} onClose={() => setShareOpen(false)} heightRatio={0.62}>
          <View style={styles.shareSheet}>
            <Text variant="headline" weight="700" align="center">分享这款表盘</Text>
            <Text variant="caption" color="muted2" align="center" numberOfLines={1}>
              {design.name}
            </Text>
            <View style={[styles.qrBox, {width: qrSize + 24, height: qrSize + 24}]}>
              {qrLoading ? (
                <Skeleton width={qrSize} height={qrSize} borderRadius={radius.md} />
              ) : qrError ? (
                <Text variant="label" color="muted2" align="center">{qrError}</Text>
              ) : qrXml ? (
                <SvgXml xml={qrXml} width={qrSize} height={qrSize} />
              ) : qrUri ? (
                <Image source={{uri: qrUri}} style={{width: qrSize, height: qrSize}} resizeMode="contain" />
              ) : null}
            </View>
            <Text variant="label" color="muted2" align="center">
              手机扫码查看表盘详情并选择机型安装
            </Text>
            <Button label="一键分享" full onPress={() => void shareFace()} />
            <View style={styles.shareBtns}>
              <Button
                label="复制链接"
                variant="secondary"
                onPress={() => {
                  if (!shareKey) return;
                  Clipboard.setString(`${API_BASE}/user#d=${encodeURIComponent(shareKey)}`);
                  toast.show('链接已复制', 'ok');
                }}
                style={styles.shareBtn}
              />
              <Button
                label="在浏览器打开"
                variant="secondary"
                onPress={() => {
                  setShareOpen(false);
                  openInBrowser();
                }}
                style={styles.shareBtn}
              />
            </View>
            <Button label="取消" variant="ghost" full onPress={() => setShareOpen(false)} />
          </View>
        </Sheet>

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
  /* FX-2290：专用分享面板（与网页同一张二维码码面）。 */
  shareSheet: {paddingHorizontal: space.l, paddingBottom: space.l, gap: space.s},
  qrBox: {
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.lg,
    backgroundColor: '#ffffff',
    marginVertical: space.s,
  },
  shareBtns: {flexDirection: 'row', gap: space.s},
  shareBtn: {flex: 1},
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

