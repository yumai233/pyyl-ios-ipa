/**
 * AuthorScreen —— App 里的公开作者主页（与网页 `#/author/<slug>` 对齐）。
 *
 * 站长 2026-12-12：
 *   「手机端点不开作者页面；作者页要与网页内容完全对齐，要非常美观；
 *    详情页要引导用户点开作者页 —— 作者页是接下来重点开发的地方。」
 *
 * 内容：头像 / 名字 / 认证 / UID·第 N 位注册 / 简介 / 外链 / 累计获赞·已上架 /
 *      最近作品（8 个）+ 查看全部 / 分享主页。访客可看（与列表同一份公开投影）。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {FlatList, Linking, StyleSheet, useWindowDimensions, View} from 'react-native';
import {useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {SpinningAvatar} from '../../ui/Avatar';
import {PageHeader} from '../../ui/PageHeader';
import {IconButton} from '../../ui/IconButton';
import {Button} from '../../ui/Button';
import {Skeleton} from '../../ui/Skeleton';
import {Divider} from '../../ui/Divider';
import {EmptyState} from '../../ui/EmptyState';
import {ErrorState} from '../../ui/ErrorState';
import {useToast} from '../../ui/Toast';
import {DesignCard} from '../market/DesignCard';
import {CARD_GEOMETRY, gridCardWidth} from '../../ui/cardGeometry';
import {VerifiedBadge} from '../../ui/VerifiedBadge';
import {ShareSheet} from '../../components/ShareSheet';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {fetchAuthorPage, authorPageUrl, type AuthorPageResult, type PublicAuthor, type AuthorStats} from '../../data/remote/authorPage';
import {fetchInstallCounts} from '../../data/remote/RemoteMarketRepository';
import {douyinConfigFromUrl, openFollowTarget} from '../../app/follow-links';
import type {RootStackParamList} from '../../app/navigation/types';
import type {Design} from '../../domain/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
const PREVIEW = 8;
/* FX-2675：作者主页内存缓存 —— 再次打开立即出内容，后台静默刷新（不再等网络才显示）。 */
const authorPageCache = new Map<string, AuthorPageResult>();

const LINK_LABEL: Record<string, string> = {
  coros: '高驰社区',
  bilibili: '哔哩哔哩',
  xiaohongshu: '小红书',
  douyin: '抖音',
  weibo: '微博',
  github: 'GitHub',
  website: '个人主页',
};

export function AuthorScreen() {
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Author'>>();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const {width} = useWindowDimensions();
  const {isFavorite, toggle} = useFavorites();
  const account = useAccount();
  const slug = String(route.params?.slug || '');

  const cached = authorPageCache.get(slug);
  const cachedOk = cached && cached.ok ? cached : null;
  const [loading, setLoading] = useState(!cachedOk);
  const [error, setError] = useState('');
  const [author, setAuthor] = useState<PublicAuthor | null>(cachedOk ? cachedOk.author : null);
  const [designs, setDesigns] = useState<Design[]>(cachedOk ? cachedOk.designs : []);
  const [stats, setStats] = useState<AuthorStats | null>(cachedOk ? cachedOk.stats : null);
  const [all, setAll] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  /* FX-2678：作者页也展示安装次数（公开安装量聚合口，按作品 key 求和）。 */
  const [installCounts, setInstallCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let alive = true;
    void fetchInstallCounts().then(counts => {
      if (alive) setInstallCounts(counts || {});
    });
    return () => {
      alive = false;
    };
  }, [slug]);

  const load = useCallback(async () => {
    if (!authorPageCache.has(slug)) setLoading(true);
    setError('');
    const res: AuthorPageResult = await fetchAuthorPage(slug);
    if (res.ok) {
      authorPageCache.set(slug, res);
      setAuthor(res.author);
      setDesigns(res.designs);
      setStats(res.stats);
    } else {
      if (!authorPageCache.has(slug)) {
        setAuthor(null);
        setError(res.message);
      }
    }
    setLoading(false);
  }, [slug]);

  useEffect(() => {
    const hit = authorPageCache.get(slug);
    if (hit && hit.ok) {
      setAuthor(hit.author);
      setDesigns(hit.designs);
      setStats(hit.stats);
      setError('');
      setLoading(false);
    }
    /* FX-2676（站长：点作者页要立即响应，数据加载后面再说）：
       先把页面/骨架渲染出来（让导航转场当帧开始），下一拍再发请求解析数据。 */
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load, slug]);

  /* 布局：与首页 / 市场**同一套几何**（cardGeometry）。
     2026-12-14（站长）：「作者页瀑布流的卡片上下间隙跟首页不一样」——
     旧实现自己写 `(width - screenPadding*2 - space.m)/2` + `row.gap = space.m`，
     而首页是 `gridCardWidth()`（12px 页边 + 8px 列距）+ `marginBottom 8`。
     两套数字导致卡片更窄、上下贴在一起；现在只取那一份。 */
  const cardWidth = gridCardWidth(width);

  const shown = useMemo(() => (all ? designs : designs.slice(0, PREVIEW)), [all, designs]);
  const totalInstalls = useMemo(() => {
    const inline = Number((stats as unknown as {installs?: number} | null)?.installs);
    if (Number.isFinite(inline) && inline > 0) return inline;
    return designs.reduce((sum, d) => {
      const key = String(d.key || d.id || '');
      const own = Number(d.stats?.installs);
      const count = Number.isFinite(own) && own > 0 ? own : Number(installCounts[key] || 0);
      return sum + (Number.isFinite(count) ? count : 0);
    }, 0);
  }, [designs, installCounts, stats]);
  const avatarUri = author?.avatarUrl
    ? /^https?:\/\//i.test(author.avatarUrl)
      ? author.avatarUrl
      : `https://pyyl.club${author.avatarUrl.startsWith('/') ? '' : '/'}${author.avatarUrl}`
    : undefined;

  const shareUrl = author ? authorPageUrl(author.slug) : '';

  /* FX-2682：作者的外链也走统一跳转。抖音有数字 UID 时直接 snssdk1128:// 进 App 主页，
     不再把 https 丢给 iOS 开 Safari（安卓之前已靠 App Links 直接进抖音，双端要一致）。 */
  const openAuthorLink = async (link: {type: string; url: string}) => {
    if (link.type === 'douyin') {
      const cfg = douyinConfigFromUrl(link.url);
      if (cfg) {
        const res = await openFollowTarget('douyin', cfg);
        if (res.ok) return;
      }
    }
    try {
      await Linking.openURL(link.url);
    } catch {
      toast.show('打不开这个链接', 'err');
    }
  };

  const openDesignRef = useRef(0);
  const openDesign = (d: Design) => {
    /* 2026-12-14：从「作者页」再点一款表盘，必须和首页一样有「从卡片长到详情」的动画。
       以前用 navigate：栈里已经有一个 Detail（是上一款）时会被**复用**而不是新开一屏，
       看起来就是「没有动画 / 打开的还是上一款」。这里改用 push，新实例挂载时才会用
       DesignCard 量到的卡片矩形做连续放大。
       FX-2670：push 每次都会真入栈 —— 700ms 内只放行一次，连点不会叠出五六个详情页。 */
    const now = Date.now();
    if (now - openDesignRef.current < 700) return;
    openDesignRef.current = now;
    nav.push('Detail', {designId: d.id, ids: designs.map(x => x.id)});
  };

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader
        title="作者主页"
        onBack={() => nav.goBack()}
        right={<IconButton name="share" label="分享作者主页" onPress={() => setShareOpen(true)} />}
      />

      {loading ? (
        <View style={styles.body}>
          <View style={styles.heroCard}>
            <Skeleton width={72} height={72} style={{borderRadius: 36}} />
            <View style={{flex: 1, gap: 8, marginLeft: space.m}}>
              <Skeleton width={'55%'} height={20} />
              <Skeleton width={'80%'} height={14} />
              <Skeleton width={'40%'} height={12} />
            </View>
          </View>
          <Skeleton width={'100%'} height={88} style={{marginTop: space.m, borderRadius: radius.lg}} />
        </View>
      ) : error ? (
        <ErrorState reason={error} onRetry={() => void load()} />
      ) : !author ? (
        <EmptyState title="作者主页打不开" body="可能已被隐藏，或这位作者还没有已上架的作品。" actionLabel="重试" onAction={() => void load()} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={d => d.id}
          numColumns={2}
          columnWrapperStyle={shown.length ? styles.row : undefined}
          contentContainerStyle={{paddingBottom: insets.bottom + 32}}
          showsVerticalScrollIndicator={false}
          initialNumToRender={6}
          maxToRenderPerBatch={6}
          windowSize={5}
          removeClippedSubviews
          ListHeaderComponent={
            <View>
              <View style={styles.heroCard}>
                <SpinningAvatar name={author.name} uri={avatarUri} size={72} />
                <View style={styles.heroMain}>
                  <View style={styles.nameRow}>
                    <Text variant="secondary" weight="800" numberOfLines={1} style={styles.name}>
                      {author.name}
                    </Text>
                    {author.verified ? <VerifiedBadge note={author.verifiedNote} /> : null}
                  </View>
                  {author.uid != null || author.regNo != null ? (
                    <Text variant="label" color="muted2" numberOfLines={1}>
                      {author.uid != null ? `UID ${author.uid}` : ''}
                      {author.uid != null && author.regNo != null ? ' · ' : ''}
                      {author.regNo != null ? `第 ${author.regNo} 位注册的跑友` : ''}
                    </Text>
                  ) : null}
                  {author.bio ? (
                    <Text variant="caption" color="muted" style={styles.bio}>
                      {author.bio}
                    </Text>
                  ) : null}
                  {author.links.length ? (
                    <View style={styles.links}>
                      {author.links.slice(0, 4).map((l, i) => (
                        <Pressable
                          key={`${l.type}-${i}`}
                          onPress={() => void openAuthorLink(l)}
                          scaleTo={0.96}
                          style={styles.linkChip}>
                          <Icon name="share" size={12} color="accent" />
                          <Text variant="label" weight="600" color="accent">
                            跳转到{LINK_LABEL[l.type] || l.type}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </View>
              </View>

              <View style={styles.statsRow}>
                <Stat label="累计获赞" value={stats?.likes ?? 0} />
                <View style={styles.statDivider} />
                <Stat label="安装次数" value={totalInstalls} />
                <View style={styles.statDivider} />
                <Stat label="已上架" value={stats?.listed ?? designs.length} />
              </View>

              <View style={styles.worksHead}>
                <Text variant="secondary" weight="700">
                  {all ? '全部作品' : '最近作品'}
                </Text>
                {designs.length > PREVIEW ? (
                  <Pressable onPress={() => setAll(v => !v)} scaleTo={0.96} style={styles.allBtn}>
                    <Text variant="label" weight="600" color="accent">
                      {all ? '收起' : `查看全部作品（${designs.length}）`}
                    </Text>
                    <Icon name={all ? 'chevronUp' : 'chevronRight'} size={13} color="accent" />
                  </Pressable>
                ) : null}
              </View>
            </View>
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text variant="caption" color="muted" align="center">
                这位作者还没有已上架的表盘。TA 可能刚注册、作品还在审核，或者作品还没归属到主页下。
              </Text>
            </View>
          }
          renderItem={({item, index}) => (
            <DesignCard
              design={item}
              index={index}
              width={cardWidth}
              favorite={isFavorite(item.id)}
              onPress={() => openDesign(item)}
              onToggleFavorite={() => {
                if (!account.user) {
                  openLoginPrompt('登录后才能收藏表盘');
                  return;
                }
                void toggle(item.id);
              }}
            />
          )}
        />
      )}

      <ShareSheet
        visible={shareOpen}
        onClose={() => setShareOpen(false)}
        title="分享作者主页"
        subtitle={author?.name}
        shareTitle={author ? `${author.name} 的作者主页` : '作者主页'}
        shareText={author ? `${author.name} 的表盘主页\n${shareUrl}` : shareUrl}
        url={shareUrl}
        qrCaption="手机扫码查看作者主页与全部作品"
      />
    </View>
  );
}

function Stat({label, value}: {label: string; value: number}) {
  return (
    <View style={styles.stat}>
      <Text variant="title" weight="800">
        {value}
      </Text>
      <Text variant="label" color="muted2">
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.s},
  headBtn: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  headTitle: {flex: 1, textAlign: 'center'},
  body: {padding: space.screenPadding},
  heroCard: {
    flexDirection: 'row',
    margin: space.screenPadding,
    marginBottom: 0,
    padding: space.l,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
  },
  heroMain: {flex: 1, marginLeft: space.m, minWidth: 0, gap: 4},
  nameRow: {flexDirection: 'row', alignItems: 'center', gap: 6},
  /* FX-2678（站长：作者名字太大了）：从 title(28) 收到 secondary(17) + 800。 */
  name: {flexShrink: 1, fontSize: 18, lineHeight: 24},
  bio: {lineHeight: 19, marginTop: 2},
  links: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6},
  linkChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: space.screenPadding,
    marginTop: space.m,
    paddingVertical: space.m,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  stat: {flex: 1, alignItems: 'center', gap: 2},
  statDivider: {width: StyleSheet.hairlineWidth, height: 24, backgroundColor: colors.line},
  worksHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
    marginTop: space.l,
    marginBottom: space.s,
  },
  allBtn: {flexDirection: 'row', alignItems: 'center', gap: 2},
  row: {
    paddingHorizontal: CARD_GEOMETRY.rowPadH,
    justifyContent: 'space-between',
    /* 与首页 `gridRow` 同一份上下间隙（以前是 0，所以作者页卡片贴在一起）。 */
    marginBottom: CARD_GEOMETRY.rowGap,
  },
  empty: {paddingHorizontal: space.xl, paddingTop: space.l},
});
