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
import Animated, {FadeIn, interpolate, runOnJS, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withTiming} from 'react-native-reanimated';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation, useRoute, useFocusEffect, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, shadow, space} from '../../design/tokens';
import {isIOS} from '../../design/platform';
import {dur, easing, motionMs} from '../../design/motion';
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
import {getHeroFrame} from '../../ui/hero';
import {ErrorState} from '../../ui/ErrorState';
import {OfflineBanner} from '../../ui/OfflineBanner';
import {RevealOnScroll} from '../../ui/RevealOnScroll';
import {useToast} from '../../ui/Toast';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {accountCall} from '../../web/account/client';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';import {FavoriteButton} from '../market/FavoriteButton';
import {files} from '../../data/local/files';
import {kv} from '../../data/local/kv';
import {bleSession} from '../../ble/session';
import {assertWatchfaceBin} from '../../engine/bridge';
import {auth} from '../../ble/auth';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type InstallState = 'no-package' | 'not-downloaded' | 'downloaded' | 'offline';

export function DetailScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Detail'>>();
  const insets = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();

  const {repo, offline, isExample} = useDataSource();
  const {isFavorite, toggle} = useFavorites();
  const account = useAccount();
  const [comments, setComments] = useState<{id: string; author: string; content: string; reply?: string}[]>([]);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
  const toast = useToast();

  const [design, setDesign] = useState<Design | null>(null);

  /* 共享封面：起点是卡片（hero.ts），终点是详情页这颗封面圆。 */
  const coverSize = Math.min(240, Math.round(width * 0.6));
  const [heroFrame] = useState(() => (isIOS ? null : getHeroFrame()));
  const reveal = useSharedValue(heroFrame ? 0 : 1);
  /* 正文「淡入上移」用的滚动偏移；只观察，不改布局。 */
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(e => {
    scrollY.value = e.contentOffset.y;
  });
  const progress = useSharedValue(heroFrame ? 0 : 1);
  const backdropStyle = useAnimatedStyle(() => ({opacity: reveal.value}));
  const contentRootStyle = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{translateY: (1 - reveal.value) * 10}],
  }));
  const heroTarget = design
    ? {
        x: (width - coverSize) / 2,
        y: insets.top + 66,
        w: coverSize,
        h: coverSize,
        coverUrl: design.coverUrl,
        palette: design.palette,
        seed: design.id,
        at: Date.now(),
      }
    : null;
  useEffect(() => {
    if (!heroTarget) return;
    reveal.value = withTiming(1, {duration: motionMs(dur.transition), easing: easing.decel});
    if (heroFrame) {
      progress.value = withTiming(1, {duration: motionMs(dur.transition), easing: easing.decel});
    }
  }, [design?.id]);

  const coverStyle = useAnimatedStyle(() => {
    if (!heroFrame || !heroTarget) return {opacity: 0};
    const p = progress.value;
    const w = heroFrame.w + (heroTarget.w - heroFrame.w) * p;
    const h = heroFrame.h + (heroTarget.h - heroFrame.h) * p;
    const fromCx = heroFrame.x + heroFrame.w / 2;
    const fromCy = heroFrame.y + heroFrame.h / 2;
    const toCx = heroTarget.x + heroTarget.w / 2;
    const toCy = heroTarget.y + heroTarget.h / 2;
    const cx = fromCx + (toCx - fromCx) * p;
    const cy = fromCy + (toCy - fromCy) * p;
    return {
      opacity: 1,
      borderRadius: width / 2,
      transform: [
        {translateX: cx - width / 2},
        {translateY: cy - height / 2},
        {scaleX: w / width},
        {scaleY: h / height},
      ],
    };
  }, [heroFrame, heroTarget, width, height]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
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
      {text: '用这个做底稿', onPress: () => nav.navigate('Editor', {designId: design.id, startStep: 1})},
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
    if (isIOS || !heroFrame) {
      nav.goBack();
      return;
    }
    reveal.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel});
    progress.value = withTiming(0, {duration: motionMs(dur.normal), easing: easing.decel}, finished => {
      if (finished) runOnJS(nav.goBack)();
    });
  }, [nav, reveal, progress, heroFrame, isIOS]);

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

  /* 左右滑：在同一个详情里换下一款/上一款（不新开页面，所以没有"卡一下"的转场）。 */
  const siblings = useMemo(
    () => (Array.isArray(route.params.ids) ? route.params.ids.filter(Boolean) : []),
    [route.params.ids],
  );
  const goSibling = useCallback(
    (dir: -1 | 1) => {
      const i = siblings.indexOf(route.params.designId);
      const next = i >= 0 ? siblings[i + dir] : undefined;
      if (next) nav.setParams({designId: next});
    },
    [siblings, route.params.designId, nav],
  );
  const swipe = Gesture.Pan()
    .enabled(false)
    .activeOffsetX([-24, 24])
    .failOffsetY([-18, 18])
    .onEnd(e => {
      if (e.translationX <= -56) runOnJS(goSibling)(1);
      else if (e.translationX >= 56) runOnJS(goSibling)(-1);
    });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const found = await repo.getDesign(route.params.designId);
      if (!found) {
        setError('没有找到这款表盘');
      } else {
        setDesign(found);
        setDownloaded(Boolean(await files.readPackage(found.id)));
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
      /* 唯一安装源：后台 BIN 表盘按 key + target 取成品。 */
      const key = design.key || design.id;
      const targetId = bleSession.connected?.target?.id ?? design.models?.[0]?.targetId ?? 'pace-4';
      const res = await fetch(
        `${API_BASE}/api/public/catalog/artifact?key=${encodeURIComponent(key)}&target=${encodeURIComponent(targetId)}`,
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(String(body.message || '这台手表还没有可安装的版本'));
      }
      const bin = new Uint8Array(await res.arrayBuffer());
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
      ? '正在下载…'
      : '下载并安装（蓝牙）';

  const primaryDisabled =
    installState === 'no-package' ||
    installState === 'offline' ||
    busy;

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
    <GestureDetector gesture={swipe}>
      <Animated.View style={[styles.root, isIOS && styles.rootOpaque]}>
        <Animated.View pointerEvents="none" style={[styles.backdrop, backdropStyle]} />
        <Animated.View style={[styles.contentRoot, contentRootStyle]}>
        <OfflineBanner visible={offline} />
        {/* 顶栏：左返回，右分享 / 更多（36 圆，和全站关闭按钮同形）。 */}
        <View style={[styles.topBar, {paddingTop: insets.top + 8}]}>
          <Pressable onPress={closeDetail} scaleTo={0.92} style={styles.topBtn} accessibilityLabel="返回">
            <Icon name="back" size={20} color="ink" />
          </Pressable>
        </View>

        <Animated.ScrollView
          contentContainerStyle={{paddingBottom: 132 + insets.bottom}}
          showsVerticalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={16}>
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

          <View style={[styles.authorRow, styles.centered]}>
            <Avatar name={design.author} size={22} />
            <Text variant="caption" color="muted" style={styles.authorName}>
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
          </View>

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

          <RevealOnScroll scrollY={scrollY}>
            <Text
              variant="secondary"
              color="muted"
              numberOfLines={expanded ? undefined : 3}
              style={styles.summary}>
              {design.summary ?? '作者还没写简介。'}
            </Text>
          </RevealOnScroll>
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
            <Text variant="label" color="muted2" style={styles.commentBody}>
              登录引力号后可以评论
            </Text>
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
      </Animated.ScrollView>


      <Pressable
        onPress={closeDetail}
        accessibilityLabel="返回"
        scaleTo={0.92}
        style={[styles.floatingBack, {top: insets.top + space.s}]}>
        <Icon name="back" size={20} color="text" />
      </Pressable>
      <View style={[styles.floatingFav, {top: insets.top + space.s}]}>
        <FavoriteButton
          active={isFavorite(design.id)}
          onPress={() => {
            const adding = !isFavorite(design.id);
            void toggle(design.id);
            if (account.user) {
              void accountCall('POST', '/api/account/favorites', {
                targetType: 'design',
                targetId: design.key || design.id,
                action: adding ? 'add' : 'remove',
              }).catch(() => {});
            }
          }}
          size={36}
          tone="onImage"
        />
        <Pressable
          onPress={() =>
            void Share.share({
              message: `${design.name} · 引力表盘\nhttps://pyyl.club/#d=${encodeURIComponent(design.key || design.id)}`,
            })
          }
          accessibilityLabel="分享这款表盘"
          scaleTo={0.92}
          style={styles.shareBtn}>
          <Icon name="forward" size={18} color="text" />
        </Pressable>
      </View>

      <View style={[styles.bottomBar, {paddingBottom: insets.bottom + space.m}]}>
        <Button
          label={primaryLabel}
          onPress={() => {
            if (installState === 'not-downloaded') {
              void doDownload().then(ok => {
                if (ok) nav.navigate('Device', {designId: design.id, useSavedBin: true});
              });
            } else if (installState === 'downloaded') {
              nav.navigate('Device', {designId: design.id, useSavedBin: true});
            }
          }}
          disabled={primaryDisabled}
          loading={busy}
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
          onPress={() => nav.navigate('Editor', {designId: design.id, startStep: 1})}
          style={styles.secondary}
        />
      </View>

        </Animated.View>

        {!isIOS && heroFrame && heroTarget ? (
          <Animated.View
            pointerEvents="none"
            renderToHardwareTextureAndroid
            shouldRasterizeIOS
            style={[styles.coverOverlay, {width, height}, coverStyle]}>
            {heroFrame.coverUrl ? (
              <Image source={{uri: heroFrame.coverUrl}} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} />
            ) : (
              <View style={[StyleSheet.absoluteFill, {backgroundColor: heroFrame.palette?.[0] ?? colors.sand}]} />
            )}
          </Animated.View>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: 'transparent', overflow: 'hidden'},
  rootOpaque: {backgroundColor: colors.bg},
  backdrop: {...StyleSheet.absoluteFillObject, backgroundColor: colors.bg},
  contentRoot: {flex: 1},
  coverOverlay: {position: 'absolute', left: 0, top: 0, zIndex: 40, overflow: 'hidden', backgroundColor: colors.bg},
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  topRight: {flexDirection: 'row', gap: 10},
  topBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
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
  actionItem: {alignItems: 'center', gap: 6, minWidth: 64, minHeight: 44, justifyContent: 'center'},
  closeBtn: {
    position: 'absolute',
    right: 16,
    zIndex: 20,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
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
  floatingFav: {position: 'absolute', right: space.l, flexDirection: 'row', gap: space.s},
  shareBtn: {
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
