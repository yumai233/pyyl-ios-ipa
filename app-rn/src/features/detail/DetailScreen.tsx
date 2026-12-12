import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  Alert,
  BackHandler,
  Image,
  Linking,
  ScrollView,
  Share,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {FadeIn} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation, useRoute, useFocusEffect, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, shadow, space} from '../../design/tokens';
import type {Design} from '../../domain/types';
import {Cover} from '../../ui/Cover';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {Icon} from '../../ui/Icon';
import {Avatar} from '../../ui/Avatar';
import {Chip} from '../../ui/Chip';
import {Divider} from '../../ui/Divider';
import {Skeleton} from '../../ui/Skeleton';
import {ErrorState} from '../../ui/ErrorState';
import {OfflineBanner} from '../../ui/OfflineBanner';
import {useToast} from '../../ui/Toast';
import {Confetti} from '../onboarding/Confetti';
import {hapticLight, hapticSuccess} from '../../ui/haptics';
import {openLoginPrompt} from '../../app/loginPrompt';
import {openMarketDesignAsDraft} from '../editor/openAsEditor';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {accountCall} from '../../web/account/client';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {downloadBytesWithProgress} from '../../data/local/downloadBytes';
import {bleSession} from '../../ble/session';
import {watchConnection} from '../../ble/connection';
import {assertWatchfaceBin, compilePackage} from '../../engine/bridge';
import {auth} from '../../ble/auth';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type InstallState = 'no-package' | 'not-downloaded' | 'downloaded' | 'offline';

export function DetailScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Detail'>>();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  /* 封面尺寸只由宽度决定（详情页头图与骨架共用）。 */
  const coverSize = Math.min(240, Math.round(width * 0.6));

  const {repo, offline, isExample} = useDataSource();
  const {isFavorite, toggle} = useFavorites();
  const account = useAccount();
  const [comments, setComments] = useState<{id: string; author: string; content: string; reply?: string}[]>([]);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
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
  const [burst, setBurst] = useState(false);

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
      setBurst(true);
      setTimeout(() => setBurst(false), 900);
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
      setBurst(true);
      setTimeout(() => setBurst(false), 900);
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

  const openMore = useCallback(() => {
    if (!design) return;
    const url = `${API_BASE}/user#d=${encodeURIComponent(design.key || design.id)}`;
    Alert.alert(design.name, undefined, [
      {text: '用这个做底稿', onPress: () => void openMarketDesignAsDraft(nav, design)},
      {text: '在浏览器打开', onPress: () => void Linking.openURL(url)},
      {text: '取消', style: 'cancel'},
    ]);
  }, [design, nav]);

  useFocusEffect(
    useCallback(() => {
      setLoggedIn(auth.isLoggedIn());
    }, []),
  );

  /*
   * 展开/收回不在这里画：HeroTransitionHost 在导航前/后各放一张封面图，
   * 详情页只负责「已经到全屏」之后的内容，所以不会闪。
   */
  const closeDetail = useCallback(() => {
    nav.goBack();
  }, [nav]);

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
      const found = await repo.getDesign(route.params.designId);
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

  const loadComments = useCallback(async (key: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/public/feedback?design=${encodeURIComponent(key)}`, {
        headers: {accept: 'application/json', 'X-App-Client': 'pyyl-app'},
      });
      const json = (await res.json().catch(() => ({}))) as {items?: Record<string, unknown>[]};
      const items = Array.isArray(json.items) ? json.items : [];
      setComments(
        items.slice(0, 50).map(it => ({
          id: String(it.id ?? ''),
          author: String(it.author ?? '跑友'),
          content: String(it.content ?? ''),
          reply: it.reply ? String(it.reply) : undefined,
        })),
      );
    } catch {
      setComments([]);
    }
  }, []);

  useEffect(() => {
    if (design?.key) void loadComments(design.key);
  }, [design?.key, loadComments]);

  const submitComment = async () => {
    const key = design?.key;
    const content = commentText.trim();
    if (!key || content.length < 2) return;
    setSending(true);
    try {
      const res = await accountCall('POST', '/api/public/feedback', {designKey: key, content});
      if (res.status !== 201 && res.status !== 200) {
        throw new Error(String(res.body?.message || res.body?.error || '发送失败'));
      }
      setCommentText('');
      toast.show('评论已提交（审核后展示）', 'ok');
      void loadComments(key);
    } catch (e) {
      toast.show(e instanceof Error ? e.message : '发送失败', 'err');
    } finally {
      setSending(false);
    }
  };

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
      const targetId = bleSession.connected?.target?.id ?? design.models?.[0]?.targetId ?? 'pace-4';

      /* FX-2218（站长 2026-12-12 再定口径）：
         「浏览的和网页一模一样；要装就直接拉 ZIP，拉下来自己编译成 BIN 再装。
           服务器不再默认帮用户存 BIN。」
         ⇒ 有 ZIP：下载 ZIP → 本机编译；**编译失败就如实报错，不再偷偷换成服务器 BIN**。
         ⇒ 没 ZIP（老作品）：才走服务器按机型现渲染的过渡路径。 */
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
          throw new Error(art.error ? `这款表盘没有下载成功：${art.error}` : '这款表盘还没有可安装的 ZIP');
        }
        bin = art.bytes;
      }
      assertWatchfaceBin(bin);
      await files.savePackage(design.id, bin);
      await kv.set(`package:target:${design.id}`, targetId);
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

  const primaryLabel =
    installState === 'no-package'
      ? '这款暂不支持直接安装'
      : installState === 'offline'
      ? '需要联网下载一次'
      : installState === 'downloaded'
      ? loggedIn
        ? '安装到手表（蓝牙）'
        : '登录后安装（蓝牙）'
      : busy
      ? downloadStage || '正在下载…'
      : '下载并安装（蓝牙）';

  const primaryDisabled =
    installState === 'no-package' ||
    installState === 'offline';

  if (loading) {
    return (
      <View style={[styles.root, {paddingTop: insets.top + 8}]}>
        <View style={{alignItems: 'center', paddingTop: 56}}>
          <Skeleton width={Math.min(220, Math.round(width * 0.54))} height={Math.min(220, Math.round(width * 0.54))} style={{borderRadius: 110}} />
        </View>
        <View style={styles.skeletonBody}>
          <Skeleton width={'55%'} height={26} />
          <Skeleton width={'35%'} height={14} style={{marginTop: space.m}} />
          <Skeleton width={'100%'} height={14} style={{marginTop: space.xl}} />
          <Skeleton width={'90%'} height={14} style={{marginTop: space.s}} />
        </View>
      </View>
    );
  }

  if (error || !design) {
    return (
      <View style={[styles.root, {paddingTop: insets.top + 40}]}>
        <Pressable onPress={closeDetail} style={styles.floatingBack} accessibilityLabel="返回">
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <ErrorState reason={error ?? '没有找到这款表盘'} onRetry={() => void load()} />
      </View>
    );
  }

  const favorited = isFavorite(design.id);

  return (
      <Animated.View style={styles.root}>
        {burst ? (
          <View pointerEvents="none" style={styles.confetti}>
            <Confetti size={240} />
          </View>
        ) : null}
        <OfflineBanner visible={offline} />
        <ScrollView
          contentContainerStyle={{paddingBottom: 132 + insets.bottom}}
          showsVerticalScrollIndicator={false}>
          <Animated.View style={[styles.hero, {paddingTop: insets.top + 56}]}>
            <View style={[styles.coverRing, {borderRadius: coverSize / 2 + 10}]}>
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
                style={[styles.authorRow, styles.centered, slug ? styles.authorRowLink : null]}>
                <Avatar name={design.author} size={22} uri={design.authors?.[0]?.avatarUrl} />
                <Text variant="caption" color={slug ? 'accent' : 'muted'} weight={slug ? '600' : undefined} style={styles.authorName}>
                  {design.author ?? '未署名'}
                </Text>
                {design.authorVerified ? (
                  <>
                    <View style={styles.verified}>
                      <Icon name="check" size={10} color="onAccent" strokeWidth={2.6} />
                    </View>
                    <Text variant="label" color="muted2" style={styles.verifiedText}>
                      已认证作者
                    </Text>
                  </>
                ) : null}
                {slug ? <Icon name="chevronRight" size={14} color="accent" /> : null}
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
            <Pressable onPress={() => void shareFace()} scaleTo={0.94} style={styles.actionItem} accessibilityLabel="分享">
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
          <Text variant="secondary" weight="600">
            评论 {comments.length ? `(${comments.length})` : ''}
          </Text>
          {comments.length ? (
            comments.slice(0, 12).map(c => (
              <View key={c.id} style={styles.comment}>
                <Text variant="caption" weight="600">
                  {c.author}
                </Text>
                <Text variant="caption" color="muted" style={styles.commentBody}>
                  {c.content}
                </Text>
                {c.reply ? (
                  <Text variant="label" color="accent" style={styles.commentReply}>
                    回复：{c.reply}
                  </Text>
                ) : null}
              </View>
            ))
          ) : (
            <Text variant="label" color="muted2" style={styles.commentBody}>
              还没有评论
            </Text>
          )}

          {account.user ? (
            <View style={styles.commentForm}>
              <TextInput
                value={commentText}
                onChangeText={setCommentText}
                placeholder="说点什么（审核后展示）"
                placeholderTextColor={colors.muted2}
                multiline
                style={styles.commentInput}
              />
              <Button
                label={sending ? '发送中…' : '发表评论'}
                size="small"
                disabled={commentText.trim().length < 2 || sending}
                onPress={() => void submitComment()}
              />
            </View>
          ) : (
            <Pressable onPress={() => openLoginPrompt('登录引力号后可以评论')} scaleTo={0.98}>
              <Text variant="label" color="accent" style={styles.commentBody}>
                登录引力号后可以评论
              </Text>
            </Pressable>
          )}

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


      <Pressable
        onPress={closeDetail}
        accessibilityLabel="返回"
        scaleTo={0.92}
        style={[styles.floatingBack, {top: insets.top + space.s}]}>
        <Icon name="back" size={20} color="text" />
      </Pressable>
      <View style={[styles.bottomBar, {paddingBottom: insets.bottom + space.m}]}>
        <Button
          label={primaryLabel}
          onPress={() => {
            if (busy) return;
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
        {installState === 'offline' ? (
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
          label="用这个做底稿"
          variant="secondary"
          size="small"
          onPress={() => void openMarketDesignAsDraft(nav, design)}
          style={styles.secondary}
        />
      </View>

      </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg, overflow: 'hidden'},
  confetti: {...StyleSheet.absoluteFillObject, zIndex: 30},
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
  actionItem: {alignItems: 'center', gap: 6, minWidth: 64, minHeight: 44, justifyContent: 'center'},
  hero: {alignItems: 'center', backgroundColor: colors.bg, paddingBottom: space.l},
  coverRing: {
    padding: 10,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 18,
    shadowOffset: {width: 0, height: 8},
    elevation: 6,
  },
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
  authorRowLink: {backgroundColor: colors.accentSoft, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3},
  authorName: {marginLeft: space.s},
  verified: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: space.s,
  },
  verifiedText: {marginLeft: space.xs},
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
  comment: {
    marginTop: space.m,
    paddingTop: space.m,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  commentBody: {marginTop: space.xs},
  commentReply: {marginTop: space.xs},
  commentForm: {marginTop: space.m, gap: space.s},
  commentInput: {
    minHeight: 72,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.line2,
    textAlignVertical: 'top',
  },
  exampleText: {marginLeft: space.s, flex: 1},
  floatingBack: {
    position: 'absolute',
    left: space.l,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.panel,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.sm,
  },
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
