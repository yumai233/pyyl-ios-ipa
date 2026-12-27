import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  Image,
  Linking,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, {Circle, Defs, LinearGradient, Rect, Stop} from 'react-native-svg';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect, useIsFocused} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, shadow, space} from '../../design/tokens';
import {dur, easing, motionMs} from '../../design/motion';
import type {Design, MarketGroup} from '../../domain/types';
import {Cover} from '../../ui/Cover';
import {Avatar} from '../../ui/Avatar';
import {Chip} from '../../ui/Chip';
import {Skeleton} from '../../ui/Skeleton';
import {CardSkeleton} from '../../ui/CardSkeleton';
import {CARD_CHROME, CARD_GEOMETRY, gridCardWidth} from '../../ui/cardGeometry';
import {EmptyState} from '../../ui/EmptyState';
import {SegmentedControl} from '../../ui/SegmentedControl';
import {DynamicBrand} from '../../ui/DynamicBrand';
import {TopBarBackdrop} from '../../ui/TopBarBackdrop';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Button} from '../../ui/Button';
import {LoadHelpActions} from '../../ui/LoadHelpActions';
import {Icon} from '../../ui/Icon';
import {VerifiedBadge} from '../../ui/VerifiedBadge';
import {useToast} from '../../ui/Toast';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useSiteConfig} from '../../app/providers/SiteConfigProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {DesignCard} from './DesignCard';
import {bannerLoopList, nextBannerSlot, resolveBannerSlot, bannerSlotOf} from './bannerLoop';
import {AnnouncementDialog} from '../../components/AnnouncementDialog';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';
import type {RootStackParamList} from '../../app/navigation/types';

type BannerDialogModel = {
  kind: 'notice' | 'confirm';
  title: string;
  body: string;
  imageUrl?: string;
  linkUrl?: string;
};

const GROUPS = [
  {id: undefined, label: '全部'},
  {id: 'new', label: '新品'},
  {id: 'minimal', label: '简约'},
  {id: 'data', label: '数据流'},
  {id: 'race', label: '赛事'},
] as const;

type Nav = NativeStackNavigationProp<RootStackParamList>;

type HomeTab = 'featured' | 'collections' | 'ranking' | 'all' | 'authors';
type HomeSort = 'recommend' | 'likes' | 'installs' | 'updated';
type RankBy = 'likes' | 'favs' | 'installs';
type AuthorSort = 'works' | 'likes' | 'verified';

type AuthorRow = {
  slug: string;
  name: string;
  avatarUrl: string;
  bio: string;
  verified: boolean;
  /** 后台填的「认证说明」（网页 `.au-badge` 显示的就是这句话）。 */
  verifiedNote: string;
  works: number;
  totalWorks: number;
  likes: number;
};

const HOME_TABS: {id: HomeTab; label: string; icon: 'star' | 'folder' | 'dial' | 'clock' | 'profile'}[] = [
  {id: 'featured', label: '精选', icon: 'star'},
  /* 2026-12-14（站长：「合集暂时用不上」）：先不露出「合集」页签；
     页面代码与后台数据都保留，接回来只需要把这一行放回去。 */
  {id: 'ranking', label: '排行榜', icon: 'dial'},
  {id: 'all', label: '全部表盘', icon: 'clock'},
  {id: 'authors', label: '优质作者', icon: 'profile'},
];

const RANK_SEGMENTS: {id: RankBy; label: string; icon: 'heart' | 'star' | 'download'}[] = [
  {id: 'likes', label: '最多点赞', icon: 'heart'},
  {id: 'favs', label: '最多收藏', icon: 'star'},
  {id: 'installs', label: '最多安装', icon: 'download'},
];

const AUTHOR_SEGMENTS: {id: AuthorSort; label: string; icon: 'dial' | 'heart' | 'check'}[] = [
  {id: 'works', label: '作品数', icon: 'dial'},
  {id: 'likes', label: '最多点赞', icon: 'heart'},
  {id: 'verified', label: '认证优先', icon: 'check'},
];

const HOME_SORTS: {id: HomeSort; label: string; icon: 'star' | 'heart' | 'download' | 'refresh'}[] = [
  {id: 'recommend', label: '推荐最新', icon: 'star'},
  {id: 'likes', label: '最多点赞', icon: 'heart'},
  {id: 'installs', label: '最多安装', icon: 'download'},
  {id: 'updated', label: '最近更新', icon: 'refresh'},
];

export function HomeScreen() {
  const {width} = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const {repo, firstPage, setFirstPage, refreshSource} = useDataSource();
  const site = useSiteConfig();
  const {favorites, isFavorite, toggle} = useFavorites();
  const account = useAccount();

  const [items, setItems] = useState<Design[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /* FX-2711：默认进表盘页后很久都没加载出来（服务器拥堵/卡死），不能一直让用户看骨架图，
     10 秒后改成「服务器可能有问题」并引导去创作 / 设备页。 */
  const [slowLoad, setSlowLoad] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<HomeTab>('featured');
  const [sort, setSort] = useState<HomeSort>('recommend');

  /**
   * FX-2205（站长 2026-12-12）：「胶囊像水滴一样流过去：前沿先到、后沿半拍跟上，
   * 中途被拉长、高度略变扁，最后带轻微回弹的弹簧停稳；新图标先缩再弹；文字渐变；
   * 页面内容沿点击方向轻微推入。约 400ms。」旧的「左右一起弹」已删。
   *
   * 实现：把胶囊拆成**左右两条边**分别跑弹簧 —— 前沿先走、后沿延迟 70ms，
   * 两条边不同刚度 ⇒ 中途宽度自然被拉长；末尾的过冲就是那点回弹。
   */
  const chipPos = useRef<Record<string, {x: number; w: number}>>({});
  const pillLeft = useSharedValue(0);
  const pillRight = useSharedValue(0);
  const lastTabRef = useRef<HomeTab>(tab);

  /**
   * 2026-12-14（站长：「这几个 tab 之间切换的动画太 low，每次都要卡一下才弹过去」）：
   * 旧实现有三件事同时发生：两条边分别跑弹簧（后沿延迟 70ms）、胶囊压扁再回弹、
   * **整块内容**再横向推 12px 回 0。安卓上后者会让几百张卡片每帧重新合成 ——
   * 看起来就是「先卡一下，然后胶囊才弹过去」。
   *
   * 现在只做主流做法：一条弹簧（左右同拍，~240ms）把胶囊直接移到目标位置；
   * 内容立即切换、不做横向位移。图标不再额外弹跳。
   */
  const placePill = useCallback(
    (id: HomeTab, animate: boolean) => {
      const pos = chipPos.current[id];
      if (!pos) return;
      if (animate && lastTabRef.current === id) return;
      lastTabRef.current = id;
      const targetLeft = pos.x;
      const targetRight = pos.x + pos.w;
      if (!animate) {
        pillLeft.value = targetLeft;
        pillRight.value = targetRight;
        return;
      }
      const spring = {damping: 30, stiffness: 320, mass: 0.7};
      pillLeft.value = withSpring(targetLeft, spring);
      pillRight.value = withSpring(targetRight, spring);
    },
    [pillLeft, pillRight],
  );

  useEffect(() => {
    placePill(tab, true);
  }, [tab, placePill]);

  const chipPillStyle = useAnimatedStyle(() => ({
    width: Math.max(0, pillRight.value - pillLeft.value),
    transform: [{translateX: pillLeft.value}],
    opacity: pillRight.value - pillLeft.value > 0 ? 1 : 0,
  }));

  const [groups, setGroups] = useState<MarketGroup[]>([]);
  const [authors, setAuthors] = useState<AuthorRow[]>([]);
  const [authorSort, setAuthorSort] = useState<AuthorSort>('works');
  const [rankBy, setRankBy] = useState<RankBy>('likes');
  const [favMap, setFavMap] = useState<Record<string, number>>({});
  const [installMap, setInstallMap] = useState<Record<string, number>>({});
  const [bannerDialog, setBannerDialog] = useState<BannerDialogModel | null>(null);

  const firstPageRef = useRef(firstPage);
  const itemsRef = useRef<Design[]>([]);
  useEffect(() => {
    firstPageRef.current = firstPage;
  }, [firstPage]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(() => {
    if (!loading || items.length) {
      setSlowLoad(false);
      return;
    }
    const timer = setTimeout(() => setSlowLoad(true), 10_000);
    return () => clearTimeout(timer);
  }, [loading, items.length]);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else if (!itemsRef.current.length) setLoading(true);
      setError(null);
      try {
        const page = await repo.listDesigns({offset: 0, limit: 500});
        setItems(page.items);
        setFirstPage(page.items);
        const gs = await repo.getGroups().catch(() => []);
        setGroups(gs);
        const ar = await fetch(`${API_BASE}/api/public/authors`, {headers: {Accept: 'application/json'}})
          .then(r => (r.ok ? r.json() : null))
          .catch(() => null);
        const list = ar && Array.isArray(ar.authors) ? (ar.authors as Record<string, unknown>[]) : [];
        setAuthors(
          list
            .map(a => ({
              slug: String(a.slug || ''),
              name: String(a.name || a.slug || ''),
              avatarUrl: String(a.avatarUrl || '').startsWith('/')
                ? `${API_BASE}${String(a.avatarUrl)}`
                : String(a.avatarUrl || ''),
              bio: String(a.bio || ''),
              verified: a.verified === true,
              verifiedNote: String(a.verifiedNote || ''),
              works: Number(a.works || 0),
              totalWorks: Number(a.totalWorks || 0),
              likes: Number(a.likes || 0),
            }))
            .filter(a => a.name)
            .sort((a, b) => b.works - a.works),
        );
      } catch {
        /* 2026-12-24 站长：不要切到离线空态或顶部离线横条，
           断网 / 请求失败统一只显示「服务器暂时有点忙」；已有列表时保留上次内容。 */
        if (firstPageRef.current.length) setItems(firstPageRef.current);
        else setError('服务器暂时有点忙');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [repo, setFirstPage],
  );

  const lastFocusLoad = useRef(0);
  useFocusEffect(
    useCallback(() => {
      /* 无论系统是否报告离线，都直接尝试请求；失败统一落到「服务器暂时有点忙」。 */
      /* 从详情返回不该整页重载：60 秒内且有数据就跳过；
         真正需要刷新（下拉、上架后回来）走 RefreshControl / 手动。
         FX-2172：不再 clearCache —— 清掉目录会让「详情页找设计」重新拉 500 条。 */
      if (itemsRef.current.length && Date.now() - lastFocusLoad.current < 60_000) return;
      lastFocusLoad.current = Date.now();
      void load();
    }, [repo, load]),
  );

  useEffect(() => {
    const keys = items.map(d => d.key || d.id).filter(Boolean);
    /* 两个榜单指标进首页就先取，切到「点赞/收藏/热度」时不用再等一次网络。 */
    if (!Object.keys(installMap).length) {
      void fetch(`${API_BASE}/api/public/installcounts`)
        .then(r => (r.ok ? r.json() : null))
        .then(j => setInstallMap((j && j.counts) || {}))
        .catch(() => {});
    }
    if (!Object.keys(favMap).length && keys.length) {
      const batches: string[][] = [];
      for (let i = 0; i < keys.length; i += 60) batches.push(keys.slice(i, i + 60));
      void Promise.all(
        batches.map(batch =>
          fetch(`${API_BASE}/api/public/favcounts?keys=${encodeURIComponent(batch.join(','))}`)
            .then(r => (r.ok ? r.json() : null))
            .then(j => (j && j.counts) || {})
            .catch(() => ({})),
        ),
      ).then(parts => setFavMap(Object.assign({}, ...parts)));
    }
  }, [tab, rankBy, items, favMap, installMap]);

  const cardWidth = gridCardWidth(width);

  const sorted = useMemo(() => {
    const arr = items;
    const effectiveSort = tab === 'ranking' && sort === 'recommend' ? 'installs' : sort;
    const bySort = (list: Design[]) => {
      if (effectiveSort === 'likes') return list.slice().sort((a, b) => (b.stats?.likes || 0) - (a.stats?.likes || 0));
      if (effectiveSort === 'installs') return list.slice().sort((a, b) => (b.stats?.installs || 0) - (a.stats?.installs || 0));
      if (effectiveSort === 'updated') {
        return list.slice().sort((a, b) => String(b.listedAt || b.createdAt || '').localeCompare(String(a.listedAt || a.createdAt || '')));
      }
      return list;
    };
    return bySort(arr);
  }, [items, sort, tab]);

  /* 2026-12-26（站长）：精选只认后台标了 featured 的手挑名单 —— 一个都没标就是空（下面走「还没有精选」空态），
     不再回退「按点赞取前 12」。以前这里和网页 chooseFeatured() 各写了一份一模一样的回退算法，
     结果后台把已精选全取消成 0 之后，App 精选档还挂着一堆按点赞凑出来的作品。 */
  const featured = useMemo(() => {
    return items
      .filter(d => d.featured === true)
      .slice()
      .sort(
        (a, b) =>
          String(b.featuredAt || '').localeCompare(String(a.featuredAt || '')) ||
          (b.stats?.likes || 0) - (a.stats?.likes || 0),
      );
  }, [items]);

  const rankMetric = useCallback(
    (d: Design) => {
      const key = d.key || d.id;
      if (rankBy === 'favs') return Number(favMap[key] || 0);
      if (rankBy === 'installs') return Number(installMap[key] || 0);
      return Number(d.stats?.likes || 0);
    },
    [rankBy, favMap, installMap],
  );

  const ranked = useMemo(
    () =>
      items
        .slice()
        .sort((a, b) => rankMetric(b) - rankMetric(a))
        .filter(d => rankMetric(d) > 0)
        .slice(0, 10),
    [items, rankMetric],
  );

  const rankMax = ranked.length ? rankMetric(ranked[0]) : 0;

  /* 优质作者排序：作品数 / 点赞 / 认证优先。 */
  const sortedAuthors = useMemo(() => {
    const list = authors.slice();
    if (authorSort === 'likes') return list.sort((a, b) => (b.likes || 0) - (a.likes || 0));
    if (authorSort === 'verified') {
      return list.sort(
        (a, b) => Number(Boolean(b.verified)) - Number(Boolean(a.verified)) || (b.likes || 0) - (a.likes || 0),
      );
    }
    return list.sort(
      (a, b) => (b.works || b.totalWorks || 0) - (a.works || a.totalWorks || 0) || (b.likes || 0) - (a.likes || 0),
    );
  }, [authors, authorSort]);

  const openDetail = useCallback(
    (id: string) => nav.navigate('Detail', {designId: id, ids: itemsRef.current.map(d => d.id)}),
    [nav],
  );
  const toggleFavoriteWithLogin = useCallback(
    (id: string) => {
      if (!account.user) {
        openLoginPrompt('登录后才能收藏表盘');
        return;
      }
      void toggle(id);
    },
    [account.user, toggle],
  );

  /* 只有「精选 / 全部表盘」是网格，其余几个 Tab 是少量块，直接放进表头。
     2026-12-15（站长）：「表盘页快速上下滑动非常卡」—— 以前 500 款一次全挂进 FlatList。
     现在每页只铺 24 款，滑到底给「加载更多」按钮，点一下再铺下一批。 */
  const allGridItems = tab === 'featured' ? featured : tab === 'all' ? sorted : [];
  const [gridShown, setGridShown] = useState(24);
  /* 2026-12-18（站长：全部表盘最下方一大片空白、加载更多点了没反应）：
     旧代码把 `allGridItems.length` 也放进重置依赖 —— 首页每次在后台刷新（条数变化），
     或者刚点完「加载更多」还没稳定时 gridShown 都被重置回 24，列表内容突然缩水、
     滚动位置却停在原处，看到的就是一大片空白（要再往下滑才看到「加载更多」）。
     现在只在切 tab / 换排序时重置；条数变多不会把已铺开的收起，变少由 slice 自然截断。 */
  useEffect(() => {
    setGridShown(24);
  }, [tab, sort]);
  const gridItems = allGridItems.slice(0, Math.max(24, gridShown));
  const hasMoreGrid = gridItems.length < allGridItems.length;
  const loadMoreGrid = useCallback(() => {
    setGridShown(n => Math.min(allGridItems.length, Math.max(24, n) + 24));
  }, [allGridItems.length]);

  /* 2026-12-15（站长）：快速上下滑卡顿/白屏修复 ——
     卡片本身不再挂 Reanimated 动画（DesignCard/Cover 已改纯 View+Image）；
     列表窗口放大一点避免快速滑动时回收后一片空白；renderItem / 详情回调保持稳定引用，
     父级任何状态变化（收藏/计数/刷新）不再让可见卡片整批重建。 */
  const renderGridItem = useCallback(
    ({item, index}: {item: Design; index: number}) => (
      <DesignCard
        design={item}
        index={index}
        width={cardWidth}
        favorite={isFavorite(item.id)}
        onPress={() => openDetail(item.id)}
        onToggleFavorite={() => toggleFavoriteWithLogin(item.id)}
      />
    ),
    [cardWidth, isFavorite, toggleFavoriteWithLogin, openDetail],
  );

  /* 2026-12-15（站长）：顶部渐进式模糊真正落位 —— 顶栏悬浮在列表之上（zIndex 3），
     渐进模糊层在内容之上、顶栏之下（zIndex 2），列表内容从顶栏下方起步、滚动时从模糊层下面穿过。
     这样两端都能看到毛玻璃渐隐，且顶栏 Logo/搜索永远清晰不被盖成空白。 */
  const listTopPad = insets.top + 52 + space.s;
  const barHeight = insets.top + 52;
  return (
    <Animated.View style={styles.root}>
      <View style={[styles.fill, styles.fillZ0]}>
        <FlatList
          data={gridItems}
          numColumns={2}
          keyExtractor={d => d.id}
          extraData={favorites}
          renderItem={renderGridItem}
          columnWrapperStyle={gridItems.length ? styles.gridRow : undefined}
          ListHeaderComponent={
            <>
        {/* Banner 与网页一致：首页浏览区顶部的普通内容，跟着页面一起滚走（不是固定挂件）。 */}
        <BannerCarousel banners={site.banners} loading={site.loading} width={width} onOpenWork={openDetail} onOpenDialog={setBannerDialog} />

        {/* 2026-12-23（站长）：四个入口平分整行、两端对齐（对齐网页 FX-1076 的 flex:1 规则）；
            旧版用 horizontal ScrollView + 自然宽，安卓上「优质作者」右边会空一大片。 */}
        <View style={[styles.chipRow, styles.chipScroll]}>
          <Animated.View pointerEvents="none" style={[styles.chipPill, chipPillStyle]} />
          {HOME_TABS.map(t => (
            <HomeTabChip
              key={t.id}
              item={t}
              on={tab === t.id}
              onPress={() => {
                setTab(t.id);
                placePill(t.id, true);
              }}
              onLayoutChip={e => {
                const {x, width: w} = e.nativeEvent.layout;
                chipPos.current[t.id] = {x, w};
                if (tab === t.id) placePill(t.id, false);
              }}
            />
          ))}
        </View>

        {tab === 'all' ? <SegmentedControl items={HOME_SORTS} value={sort} onChange={setSort} /> : null}

        {tab === 'ranking' ? <SegmentedControl items={RANK_SEGMENTS} value={rankBy} onChange={setRankBy} /> : null}

        {loading ? (
          slowLoad ? (
            <View style={styles.slowWrap}>
              <View style={styles.slowIcon}>
                <Icon name="info" size={26} color="accent" />
              </View>
              <Text variant="headline" weight="700" align="center">
                服务器暂时有点忙
              </Text>
              <Text variant="secondary" color="muted" align="center" style={styles.slowText}>
                当前使用人数较多或服务器暂时有问题，内容没能加载出来。可以先到创作或设备页看看，稍后再回来刷新。
              </Text>
              <LoadHelpActions
                onCreate={() => nav.navigate('Tabs', {screen: 'Create'})}
                onDevice={() => nav.navigate('Tabs', {screen: 'Device'})}
                onRetry={() => {
                  setSlowLoad(false);
                  void load(true);
                }}
              />
            </View>
          ) : (
          <View style={styles.loading}>
            <View style={styles.skeletonRow}>
              <CardSkeleton width={cardWidth} />
              <CardSkeleton width={cardWidth} />
            </View>
            <View style={styles.skeletonRow}>
              <CardSkeleton width={cardWidth} />
              <CardSkeleton width={cardWidth} />
            </View>
          </View>
          )
        ) : error ? (
          <View style={styles.slowWrap}>
            <View style={styles.slowIcon}>
              <Icon name="info" size={26} color="accent" />
            </View>
            <Text variant="headline" weight="700" align="center">
              服务器暂时有点忙
            </Text>
            <Text variant="secondary" color="muted" align="center" style={styles.slowText}>
              当前使用人数较多或服务器暂时有问题，内容没能加载出来。可以先到创作或设备页看看，稍后再回来刷新。
            </Text>
            <LoadHelpActions
              onCreate={() => nav.navigate('Tabs', {screen: 'Create'})}
              onDevice={() => nav.navigate('Tabs', {screen: 'Device'})}
              onRetry={() => void load(true)}
            />
          </View>
        ) : !items.length ? (
          <EmptyState
            title="还没有表盘"
            body="第一款表盘，等你来做"
            actionLabel="去创作"
            onAction={() => nav.navigate('Tabs', {screen: 'Create'})}
          />
        ) : tab === 'featured' ? (
          featured.length ? null : (
            <EmptyState title="还没有精选" body="等站长挑出精选后，这里就会出现。" />
          )
        ) : tab === 'all' ? (
          sorted.length ? null : (
            <EmptyState title="没有符合条件的表盘" body="换一个筛选看看" />
          )
        ) : tab === 'collections' ? (
          groups.length ? (
            <View style={styles.collections}>
              {groups.map(group => {
                const keys = new Set(group.keys ?? []);
                const members = items.filter(d => keys.has(d.key || d.id));
                return (
                  <Pressable
                    key={group.id}
                    onPress={() => nav.navigate('GroupDetail', {id: group.id, title: group.name})}
                    scaleTo={0.985}
                    ripple
                    containerStyle={styles.cardClip}
                    style={styles.groupCard}>
                    <View style={styles.groupCovers}>
                      {(members.length ? members : items).slice(0, 3).map((d, i) => (
                        <View key={d.id} style={[styles.groupCover, i > 0 && styles.groupCoverOverlap]}>
                          <Cover coverUrl={d.coverUrl} palette={d.palette} seed={d.id} size={64} rounded />
                        </View>
                      ))}
                    </View>
                    <View style={styles.groupMeta}>
                      <Text variant="secondary" weight="700" numberOfLines={1}>
                        {group.name}
                      </Text>
                      <Text variant="label" color="muted2" numberOfLines={1}>
                        {group.count || members.length} 款 · {group.description || '合集'}
                      </Text>
                    </View>
                    <Icon name="chevronRight" size={16} color="muted2" />
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <EmptyState title="还没有合集" body="后台把作品归入合集后，这里就会出现。" />
          )
        ) : tab === 'ranking' ? (
          ranked.length ? (
            <View style={styles.rankList}>
              {ranked.map((d, i) => {
                const value = rankMetric(d);
                const pct = rankMax > 0 ? Math.max(0.04, value / rankMax) : 0;
                const top = i < 3;
                return (
                  <Pressable
                    key={d.id}
                    onPress={() => openDetail(d.key || d.id)}
                    scaleTo={0.985}
                    ripple
                    containerStyle={styles.cardClip}
                    style={styles.rankRow}>
                    <View style={[styles.rankNo, top && styles.rankNoTop]}>
                      <Text variant="label" weight="700" color={top ? 'onAccent' : 'muted2'}>
                        {i + 1}
                      </Text>
                    </View>
                    <Cover coverUrl={d.coverUrl} palette={d.palette} seed={d.id} size={44} rounded />
                    <View style={styles.rankMeta}>
                      <Text variant="caption" weight="600" numberOfLines={1}>
                        {d.name}
                      </Text>
                      <View style={styles.rankBarTrack}>
                        <View style={[styles.rankBar, {width: `${Math.round(pct * 100)}%`}]} />
                      </View>
                      <Text variant="label" color="muted2" numberOfLines={1}>
                        {d.author || '未署名'}
                      </Text>
                    </View>
                    <Text variant="label" weight="700" color={top ? 'accent' : 'muted'}>
                      {rankBy === 'installs' ? `${Math.round(pct * 100)}%` : value.toLocaleString('zh-CN')}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <EmptyState title="这一档还没有数据" body="换一个维度看看，或者等作品多起来。" />
          )
        ) : tab === 'authors' ? (
          <>
            <SegmentedControl items={AUTHOR_SEGMENTS} value={authorSort} onChange={setAuthorSort} />
            <View style={styles.authorList}>
            {sortedAuthors.map(a => (
              <Pressable
                key={a.slug || a.name}
                onPress={() => {
                  /* 2026-12-14（站长）：「点谁就进谁的详情页，彻底去掉筛选」——
                     以前是 setAuthor(name) + 切到「全部表盘」做筛选；现在直接进作者主页。
                     没有 slug 的作者没有公开主页，就如实说一句，不再落到筛选。 */
                  if (a.slug) nav.navigate('Author', {slug: a.slug});
                  else toast.show('这位作者还没有作者主页', 'normal');
                }}
                scaleTo={0.985}
                ripple
                containerStyle={styles.cardClip}
                style={styles.authorRow}>
                <Avatar name={a.name} size={44} uri={a.avatarUrl} />
                <View style={styles.authorMeta}>
                  <View style={styles.authorNameRow}>
                    <Text variant="secondary" weight="600" numberOfLines={1} style={styles.authorName}>
                      {a.name}
                    </Text>
                    {a.verified ? <VerifiedBadge note={a.verifiedNote} /> : null}
                  </View>
                  <Text variant="label" color="muted2" numberOfLines={1}>
                    {a.works || a.totalWorks} 款表盘{a.bio ? ` · ${a.bio}` : ''}
                  </Text>
                </View>
                <Icon name="chevronRight" size={16} color="muted2" />
              </Pressable>
            ))}
            {!authors.length ? (
              <EmptyState title="还没有优质作者" body="作者登记并上架作品后，这里就会出现。" />
            ) : null}
            </View>
          </>
        ) : null}
            {gridItems.length ? <View style={styles.gridPad} /> : null}
            </>
          }
          contentContainerStyle={{paddingTop: listTopPad, paddingBottom: insets.bottom + 100}}
          showsVerticalScrollIndicator={false}
          initialNumToRender={4}
          maxToRenderPerBatch={6}
          updateCellsBatchingPeriod={50}
          windowSize={11}
          removeClippedSubviews={false}
          /* 2026-12-18：滑到接近底部就自动铺下一批（底部按钮仍保留，双通道）。 */
          onEndReached={hasMoreGrid ? loadMoreGrid : undefined}
          onEndReachedThreshold={0.5}
          ListFooterComponent={
            <View style={styles.loadMoreWrap}>
              {hasMoreGrid ? (
                <Pressable
                  onPress={loadMoreGrid}
                  accessibilityLabel="加载更多"
                  style={styles.loadMoreBtn}>
                  <Text variant="label" weight="700" color="accent">
                    加载更多
                  </Text>
                </Pressable>
              ) : (tab === 'featured' || tab === 'all') && allGridItems.length > 0 ? (
                <Text variant="label" color="muted2">
                  已经到底了
                </Text>
              ) : null}
            </View>
          }
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                void Promise.resolve(refreshSource()).then(() => load(true));
              }}
              tintColor="transparent"
              colors={[colors.accent]}
              progressBackgroundColor={colors.panel}
            />
          }
        />
      </View>
      <TopBarBackdrop height={barHeight} />
      <View style={[styles.topbar, styles.topbarOverlay, {top: insets.top}]}>
        <BrandMark />
        <Pressable
          onPress={() => nav.navigate('Market')}
          scaleTo={0.94}
          style={styles.searchBtn}
          accessibilityLabel="搜索表盘">
          <Icon name="search" size={20} color="text" />
        </Pressable>
      </View>
      <AnnouncementDialog
        visible={Boolean(bannerDialog)}
        title={bannerDialog?.title || ''}
        body={bannerDialog?.body || ''}
        imageUrl={bannerDialog?.kind === 'notice' ? bannerDialog.imageUrl : undefined}
        secondaryLabel={
          bannerDialog?.kind === 'confirm' ? '取消' : bannerDialog?.linkUrl ? '去看看' : undefined
        }
        onSecondary={() => {
          if (!bannerDialog) return;
          if (bannerDialog.kind === 'confirm') {
            setBannerDialog(null);
            return;
          }
          const url = bannerDialog.linkUrl;
          setBannerDialog(null);
          if (url) void Linking.openURL(url).catch(() => toast.show('打不开这个链接', 'err'));
        }}
        primaryLabel={bannerDialog?.kind === 'confirm' ? '打开' : '知道了'}
        onPrimary={() => {
          if (!bannerDialog) return;
          if (bannerDialog.kind === 'confirm' && bannerDialog.linkUrl) {
            const url = bannerDialog.linkUrl;
            setBannerDialog(null);
            void Linking.openURL(url).catch(() => toast.show('打不开这个链接', 'err'));
            return;
          }
          setBannerDialog(null);
        }}
        onClose={() => setBannerDialog(null)}
      />
    </Animated.View>
  );
}

/**
 * 首页分类按钮。
 *
 * 2026-12-14（站长：「动画太 low、每次要卡一下才弹过去」）：
 * 去掉「选中图标先缩到 0.78 再弹回」和整块内容的横向位移 —— 一次点击只做
 * 颜色交叉淡入（120ms，快于胶囊滑动），不再有多余的弹跳。
 */
function HomeTabChip({
  item,
  on,
  onPress,
  onLayoutChip,
}: {
  item: (typeof HOME_TABS)[number];
  on: boolean;
  onPress: () => void;
  onLayoutChip: (e: any) => void;
}) {
  const active = useSharedValue(on ? 1 : 0);

  useEffect(() => {
    active.value = withTiming(on ? 1 : 0, {duration: motionMs(dur.fast), easing: easing.standard});
  }, [on, active]);

  const offStyle = useAnimatedStyle(() => ({opacity: 1 - active.value}));
  const onStyle = useAnimatedStyle(() => ({opacity: active.value}));

  return (
    <Pressable
      onPress={onPress}
      scaleTo={0.97}
      ripple
      containerStyle={[styles.chipClip, styles.chipFill]}
      onLayout={onLayoutChip}
      style={[styles.chip, on ? styles.chipClear : null]}>
      <Animated.View style={[styles.chipLayer, offStyle]}>
        <Icon name={item.icon} size={13} color="cocoa" />
        <Text variant="label" weight="700" color="cocoa" numberOfLines={1}>
          {item.label}
        </Text>
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.chipLayer, styles.chipLayerOn, onStyle]}>
        <Icon name={item.icon} size={13} color="onAccent" />
        <Text variant="label" weight="700" color="onAccent" numberOfLines={1}>
          {item.label}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

function BrandMark() {
  const site = useSiteConfig();
  /* 网页左上角是动态 logo（brand.dynamic.mode=dynamic）：同一张上传图 + 流光。 */
  return <DynamicBrand brand={site.brand} height={36} />;
}

function BannerCarousel({
  banners,
  loading,
  width,
  onOpenWork,
  onOpenDialog,
}: {
  banners: ReturnType<typeof useSiteConfig>['banners'];
  loading?: boolean;
  width: number;
  onOpenWork: (designKey: string) => void;
  onOpenDialog: (dialog: BannerDialogModel) => void;
}) {
  const scRef = useRef<ScrollView | null>(null);
  const [index, setIndex] = useState(0);
  const list = banners.slice(0, 8);
  /* 2026-12-16（站长）：最后一页继续滑要能自然滑到第一页，不许倒拖回第一页。
     做法 = 首尾各复制一页夹住真实列表；滑到首尾副本后静默跳回真身。 */
  const loop = bannerLoopList(list);
  const pageWidth = width;
  const cardWidth = width - space.screenPadding * 2;
  /* 网页 Banner 比例全站唯一：23.5 : 10（2.35）。 */
  const cardHeight = Math.round((cardWidth * 10) / 23.5);

  useLayoutEffect(() => {
    setIndex(0);
    const slot = bannerSlotOf(0, list.length);
    scRef.current?.scrollTo({x: slot * pageWidth, animated: false});
  }, [list.length, pageWidth]);

  /* 2026-12-18（站长：去过创作中心回首页很卡）：轮播只在首页真正可见时走 ——
     首页是常驻挂载的（lazy:false），以前到了别页/进了编辑器它仍每 5 秒滚一次横向 ScrollView，
     在别的页面上也在触发滚动动画。 */
  const bannerFocused = useIsFocused();
  useEffect(() => {
    if (list.length < 2 || !bannerFocused) return;
    const timer = setInterval(() => {
      setIndex(prev => {
        const step = nextBannerSlot(prev, list.length);
        scRef.current?.scrollTo({x: step.slot * pageWidth, animated: true});
        return step.index;
      });
    }, 5000);
    return () => clearInterval(timer);
  }, [list.length, pageWidth, bannerFocused]);

  if (!list.length) {
    /* FX-2675（站长：Banner 上来就要有，不能等加载出来才让位）：配置没回来前一直占位。 */
    return loading ? (
      <View style={styles.bannerBlock}>
        <View style={{marginHorizontal: space.screenPadding, height: cardHeight, borderRadius: radius.lg, overflow: 'hidden'}}>
          <Skeleton width="100%" height={cardHeight} borderRadius={radius.lg} />
          <View style={{position: 'absolute', left: 16, right: 16, bottom: 16, gap: 8}}>
            <Skeleton width="55%" height={14} />
            <Skeleton width="35%" height={10} />
          </View>
        </View>
      </View>
    ) : null;
  }

  return (
    <View style={styles.bannerBlock}>
      <ScrollView
        ref={scRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        decelerationRate="fast"
        contentOffset={{x: bannerSlotOf(0, list.length) * pageWidth, y: 0}}
        onMomentumScrollEnd={e => {
          const raw = pageWidth > 0 ? e.nativeEvent.contentOffset.x / pageWidth : 0;
          const resolved = resolveBannerSlot(raw, list.length);
          setIndex(resolved.index);
          const target = resolved.slot * pageWidth;
          if (Math.abs(e.nativeEvent.contentOffset.x - target) > 0.5) {
            scRef.current?.scrollTo({x: target, animated: false});
          }
        }}>
        {loop.map((banner, slot) => {
          const caption = banner.title || banner.text || banner.notice;
          const open = () => {
            /* 点击行为只看 App 后台配的 action：
               work=打开作品、notice=站内公告弹窗、link=站内确认后外开、none=不跳转。
               旧数据里那些 "#pick" / 相对路径不会再被当成网页打开。 */
            if (banner.action === 'work' && banner.workKey) {
              onOpenWork(banner.workKey);
              return;
            }
            if (banner.action === 'notice') {
              onOpenDialog({
                kind: 'notice',
                title: banner.title || '公告',
                body: banner.noticeText || banner.text || banner.notice || '',
                imageUrl: banner.imageUrl || undefined,
                linkUrl: /^https?:\/\//i.test(banner.linkUrl || '') ? banner.linkUrl : undefined,
              });
              return;
            }
            if (banner.action === 'link' && /^https?:\/\//i.test(banner.linkUrl)) {
              onOpenDialog({
                kind: 'confirm',
                title: banner.title || '打开外部链接',
                body: banner.linkUrl,
                linkUrl: banner.linkUrl,
              });
            }
          };
          return (
            <View key={`${banner.id}-${slot}`} style={{width: pageWidth}}>
              <Pressable
                onPress={open}
                scaleTo={0.995}
                style={[styles.bannerCard, {marginHorizontal: space.screenPadding}]}
                accessibilityLabel={caption || '公告'}>
                {banner.imageUrl ? (
                  <View style={[styles.bannerImageWrap, {height: cardHeight}]}>
                    <Image
                      source={{uri: banner.imageUrl}}
                      style={{width: cardWidth, height: cardHeight}}
                      resizeMode="cover"
                    />
                    {caption ? (
                      <>
                        <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
                          <Defs>
                            <LinearGradient id="bannerScrim" x1="0" y1="0" x2="0" y2="1">
                              <Stop offset="0" stopColor="#000000" stopOpacity="0" />
                              <Stop offset="1" stopColor="#000000" stopOpacity="0.62" />
                            </LinearGradient>
                          </Defs>
                          <Rect width="100%" height="100%" fill="url(#bannerScrim)" />
                        </Svg>
                        <View style={styles.bannerCaption}>
                          <Text variant="caption" color="onAccent" weight="600" numberOfLines={2}>
                            {caption}
                          </Text>
                        </View>
                      </>
                    ) : null}
                  </View>
                ) : (
                  <View style={[styles.bannerTextCard, {height: cardHeight}]}>
                    {/* 2026-12-25：纯文字 Banner 也做成品牌主视觉——渐变底 + 光斑 + 按字数自适应大标题；
                        哪怕只写两个字（如「测试」），也能撑满卡片、居中大字，不再是一行小字。 */}
                    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
                      <Defs>
                        <LinearGradient id={`bannerTextBg${slot}`} x1="0" y1="0" x2="1" y2="1">
                          <Stop offset="0" stopColor="#FF9A4D" />
                          <Stop offset="0.55" stopColor="#F26B2A" />
                          <Stop offset="1" stopColor="#D9481A" />
                        </LinearGradient>
                      </Defs>
                      <Rect width="100%" height="100%" fill={`url(#bannerTextBg${slot})`} />
                      <Circle cx="88%" cy="10%" r={cardHeight * 0.62} fill="#FFFFFF" fillOpacity={0.12} />
                      <Circle cx="72%" cy="105%" r={cardHeight * 0.46} fill="#FFFFFF" fillOpacity={0.08} />
                    </Svg>
                    <View style={styles.bannerTextInner}>
                      <View style={styles.bannerTextKicker}>
                        <View style={styles.bannerTextKickerDot} />
                        <Text variant="label" weight="700" color="onAccent" style={styles.bannerTextKickerLabel}>
                          跑有引力 · 公告
                        </Text>
                      </View>
                      {(() => {
                        const title = String(banner.title || '公告').trim() || '公告';
                        const len = [...title].length;
                        const titleSize = len <= 4 ? 42 : len <= 8 ? 31 : len <= 14 ? 24 : 20;
                        return (
                          <Text
                            weight="800"
                            color="onAccent"
                            numberOfLines={2}
                            style={[styles.bannerTextTitle, {fontSize: titleSize, lineHeight: Math.round(titleSize * 1.2)}]}>
                            {title}
                          </Text>
                        );
                      })()}
                      {banner.text || banner.notice ? (
                        <Text variant="caption" color="onAccent" numberOfLines={2} style={styles.bannerNotice}>
                          {banner.text || banner.notice}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                )}
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
      {list.length > 1 ? (
        <View style={styles.dots}>
          {list.map((banner, i) => (
            <View key={banner.id} style={[styles.dot, i === index && styles.dotOn]} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/* 卡片外壳与市场卡片同一份（CARD_CHROME）：1px 暖色描边 + 桃色柔光，两端同形。 */
const cardChrome = CARD_CHROME;

const styles = StyleSheet.create({
  searchBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    ...cardChrome,
  },
  chipScroll: {marginTop: space.s},
  chipPill: {
    position: 'absolute',
    left: 0,
    top: 0,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.accent,
  },
  chipClear: {backgroundColor: 'transparent'},
  chipRow: {flexDirection: 'row', gap: 8, paddingHorizontal: space.screenPadding, paddingBottom: 2},
  chipFill: {flex: 1, minWidth: 0},
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    height: 32,
    paddingHorizontal: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  chipLayer: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4},
  chipLayerOn: {position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center'},
  chipOn: {backgroundColor: colors.accent},
  chipClip: {borderRadius: 16, overflow: 'hidden'},  cardClip: {borderRadius: radius.card, overflow: 'hidden'},
  sortBar: {paddingHorizontal: space.screenPadding, paddingTop: space.m, paddingBottom: space.s},
  sortPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    padding: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  sortItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
  sortItemOn: {backgroundColor: colors.sand},
  sortText: {marginLeft: 4},
  rankTabs: {flexDirection: 'row', gap: space.s, paddingHorizontal: space.screenPadding, paddingTop: space.m},
  rankTab: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.m,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
  },
  rankTabOn: {backgroundColor: colors.accent},
  rankTabText: {marginLeft: 4},
  rankList: {paddingHorizontal: space.screenPadding, paddingTop: space.m, gap: space.m},
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    padding: 14,
    ...cardChrome,
  },
  rankNo: {width: 26, alignItems: 'center'},
  rankNoTop: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.cocoa,
    justifyContent: 'center',
  },
  rankMeta: {flex: 1, marginHorizontal: space.m, minWidth: 0},
  rankBarTrack: {height: 4, borderRadius: 2, backgroundColor: colors.sandDeep, marginTop: 4, marginBottom: 3},
  rankBar: {height: 4, borderRadius: 2, backgroundColor: colors.caramel},
  groupCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    padding: 14,
    marginBottom: space.m,
    ...cardChrome,
  },
  groupCovers: {flexDirection: 'row'},
  groupCover: {marginRight: -26},
  groupCoverOverlap: {marginLeft: 0},
  groupMeta: {flex: 1, marginHorizontal: space.m, minWidth: 0},
  authorNameRow: {flexDirection: 'row', alignItems: 'center', gap: 6},
  authorName: {flexShrink: 1},
  collections: {paddingHorizontal: space.screenPadding},
  collectionBlock: {marginBottom: space.l},
  collectionHead: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: space.s},
  collectionRow: {gap: space.s, paddingRight: space.screenPadding},
  collectionCard: {width: 104, alignItems: 'center'},
  collectionName: {marginTop: 6, maxWidth: 100},
  authorList: {paddingHorizontal: space.screenPadding, gap: space.m},
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    padding: 14,
    ...cardChrome,
  },
  authorMeta: {flex: 1, marginLeft: space.m},

  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    paddingHorizontal: space.screenPadding,
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topbarOverlay: {position: 'absolute', left: 0, right: 0, zIndex: 3},
  fillZ0: {zIndex: 0},
  offlineFloat: {position: 'absolute', left: 0, right: 0, zIndex: 4},
  brandClip: {width: 118, height: 34, overflow: 'hidden', borderRadius: radius.sm, backgroundColor: colors.panel2},
  brandImage: {width: 120, height: 34},
  bannerBlock: {marginTop: space.s, marginBottom: space.l},
  bannerCard: {borderRadius: radius.lg, overflow: 'hidden'},
  bannerImageWrap: {borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.panel2},
  bannerCaption: {position: 'absolute', left: 0, right: 0, bottom: 0, padding: space.m},
  bannerTextCard: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: '#E85A1B',
  },
  bannerTextInner: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: space.l,
    paddingVertical: space.m,
  },
  bannerTextKicker: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.18)',
    marginBottom: 8,
  },
  bannerTextKickerDot: {width: 5, height: 5, borderRadius: 3, backgroundColor: '#FFFFFF'},
  bannerTextKickerLabel: {fontSize: 10, letterSpacing: 0.5},
  bannerTextTitle: {letterSpacing: 0.3, textShadowColor: 'rgba(120,35,0,0.22)', textShadowRadius: 8, textShadowOffset: {width: 0, height: 1}},
  bannerNotice: {marginTop: 6, opacity: 0.92},
  dots: {flexDirection: 'row', justifyContent: 'center', paddingTop: space.s, gap: 6},
  dot: {width: 6, height: 6, borderRadius: 3, backgroundColor: colors.line2},
  dotOn: {backgroundColor: colors.accent, width: 16},
  progress: {height: 2, backgroundColor: colors.bg2},
  progressBar: {height: 2, width: '45%', backgroundColor: colors.accent},
  header: {paddingHorizontal: space.screenPadding, paddingTop: space.s, paddingBottom: space.l},
  title: {fontWeight: '700', color: colors.text, letterSpacing: 0},
  subtitle: {marginTop: space.xs, fontSize: 13, lineHeight: 19, color: colors.muted},
  /* 加载骨架用与真实网格（gridRow）完全相同的左右留白与行距，卡片不会左右/上下错位。 */
  errorWrap: {alignItems: 'center', paddingBottom: space.xl},
  slowWrap: {paddingHorizontal: space.screenPadding, paddingTop: 72, alignItems: 'center'},
  slowIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.l,
  },
  slowText: {marginTop: space.s, lineHeight: 21, maxWidth: 300},
  slowActions: {width: '100%', maxWidth: 280, gap: space.s, marginTop: space.xl},
  loading: {paddingHorizontal: CARD_GEOMETRY.rowPadH, paddingTop: space.l},
  skeletonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: CARD_GEOMETRY.rowGap,
  },
  featured: {marginHorizontal: space.screenPadding, borderRadius: radius.xl, overflow: 'hidden'},
  scrim: {position: 'absolute', left: 0, right: 0, bottom: 0, height: 120},
  featuredMeta: {position: 'absolute', left: space.l, bottom: space.l},
  featuredAuthor: {opacity: 0.85, marginTop: 2},
  featuredGo: {
    position: 'absolute',
    right: space.l,
    bottom: space.l,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.panel,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.sm,
  },
  sectionRow: {
    marginTop: space.xxl,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  viewAll: {paddingHorizontal: space.m, height: 32},
  grid: {
    marginTop: space.l,
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: space.l,
  },
  /* 虚拟化列表（FlatList）版本：一行两列，列距 = space.m，与卡片宽度算法一致。 */
  fill: {flex: 1},
  gridRow: {
    paddingHorizontal: CARD_GEOMETRY.rowPadH,
    justifyContent: 'space-between',
    marginBottom: CARD_GEOMETRY.rowGap,
  },
  gridPad: {height: 12},
  loadMoreWrap: {alignItems: 'center', paddingVertical: space.l},
  loadMoreBtn: {
    paddingHorizontal: space.l,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  explore: {marginTop: space.xl},
  example: {alignItems: 'center', paddingVertical: space.l},
});
