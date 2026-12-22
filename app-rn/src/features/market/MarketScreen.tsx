import {BackButton} from '../../ui/BackButton';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  FlatList,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type ListRenderItem,
} from 'react-native';
import Animated, {FadeIn, FadeOut} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {dur, easing, motionMs} from '../../design/motion';
import type {Design} from '../../domain/types';
import {Icon} from '../../ui/Icon';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {CardSkeleton} from '../../ui/CardSkeleton';
import {CARD_GEOMETRY, gridCardWidth} from '../../ui/cardGeometry';
import {EmptyState} from '../../ui/EmptyState';
import {ErrorState} from '../../ui/ErrorState';
import {OfflineBanner} from '../../ui/OfflineBanner';
import {TopBarBackdrop} from '../../ui/TopBarBackdrop';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {DesignCard} from './DesignCard';
import {useDesignList} from './useDesignList';
import {devFlags, type MarketEmptyMode} from './devFlags';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

export function MarketScreen() {
  const {width} = useWindowDimensions();
  /* 两列卡片：左右各 12、列间 8 ⇒ 与首页同一个算法（CARD_GEOMETRY）。 */
  const cardWidth = gridCardWidth(width);
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Market'>>();
  const {repo, isExample, offline} = useDataSource();
  const {isFavorite, toggle} = useFavorites();
  const account = useAccount();

  const [q, setQ] = useState(route.params?.q ?? '');
  const [emptyMode, setEmptyMode] = useState<MarketEmptyMode>(devFlags.emptyMode);

  /* 2026-12-15（站长）：搜索就是搜索 —— 去掉分类/我的收藏/机型等所有筛选胶囊，
     只按关键词搜全库（未来所有机型都能编译，不再按机型过滤）。 */
  const list = useDesignList({repo, q, pageSize: 12});
  const items = list.items;

  const openDetail = useCallback(
    (id: string) => nav.navigate('Detail', {designId: id, ids: list.items.map(d => d.id)}),
    [nav, list.items],
  );
  const toggleFavorite = useCallback(
    (id: string) => {
      if (!account.user) {
        openLoginPrompt('登录后才能收藏表盘');
        return;
      }
      void toggle(id);
    },
    [account.user, toggle],
  );

  const renderItem: ListRenderItem<Design> = useCallback(
    ({item, index}) => (
      <DesignCard
        design={item}
        index={index}
        width={cardWidth}
        favorite={isFavorite(item.id)}
        onPress={() => openDetail(item.id)}
        onToggleFavorite={() => toggleFavorite(item.id)}
      />
    ),
    [cardWidth, isFavorite, toggleFavorite, openDetail],
  );

  const blank = emptyMode !== 'off';
  const showLoading = list.loading && !blank;

  /* 搜索词一变就把列表拉回顶部：
     否则列表会保留上一次的滚动位置，看起来就是「上面空一大块」。 */
  const listRef = useRef<FlatList<Design>>(null);
  useEffect(() => {
    listRef.current?.scrollToOffset({offset: 0, animated: false});
  }, [q]);

  /* 2026-12-15（站长）：同样的顶部渐进式模糊 —— 顶栏 + 搜索框悬浮（zIndex 3），
     模糊层放它们下面（zIndex 2），列表从下方起步、滚动时从模糊层下面穿过。 */
  const headerH = 108;
  const showingList =
    !showLoading &&
    emptyMode !== 'offline' &&
    emptyMode !== 'search' &&
    !(q && !items.length) &&
    !(emptyMode === 'none' && !items.length) &&
    !(list.error && !items.length) &&
    items.length > 0;
  return (
    <View style={styles.root}>
      <View style={[styles.body, showingList ? null : {paddingTop: insets.top + headerH}]}>
      {emptyMode !== 'off' ? (
        <Animated.View
          entering={FadeIn.duration(motionMs(dur.normal)).easing(easing.standard)}
          style={styles.devBar}>
          <Text variant="label" color="warn">
            验收开关：{emptyMode === 'none' ? '无数据' : emptyMode === 'search' ? '搜索无结果' : '断网无缓存'}
          </Text>
          <Pressable
            onPress={() => {
              setEmptyMode('off');
              devFlags.emptyMode = 'off';
            }}
            scaleTo={0.94}>
            <Text variant="label" color="accent">
              关掉
            </Text>
          </Pressable>
        </Animated.View>
      ) : null}

      {showLoading ? (
        <View style={styles.grid}>
          {Array.from({length: 6}, (_, i) => (
            <CardSkeleton key={i} width={cardWidth} />
          ))}
        </View>
      ) : emptyMode === 'offline' ? (
        <EmptyState
          variant="offline"
          title="还没有离线内容"
          body="联网后会自动下载一批表盘"
          actionLabel="重试"
          onAction={list.reload}
        />
      ) : emptyMode === 'search' || (q && !items.length) ? (
        <EmptyState
          variant="search"
          title={`没有找到「${q || '关键词'}」`}
          body="换个词试试，或清除搜索看看全部"
          secondaryLabel="清除搜索"
          onSecondary={() => setQ('')}
        />
      ) : emptyMode === 'none' && !items.length ? (
        <EmptyState
          title="市场还没有表盘"
          body="你做的第一块，就会出现在这里"
          actionLabel="去创作"
          onAction={() => nav.navigate('Tabs', {screen: 'Create'})}
          secondaryLabel="刷新"
          onSecondary={list.reload}
        />
      ) : list.error && !items.length ? (
        <ErrorState reason={`请求失败：${list.error}`} onRetry={list.reload} />
      ) : !items.length ? (
        <EmptyState
          title="市场还没有表盘"
          body="你做的第一块，就会出现在这里"
          actionLabel="去创作"
          onAction={() => nav.navigate('Tabs', {screen: 'Create'})}
          secondaryLabel="刷新"
          onSecondary={list.reload}
        />
      ) : (
        <View style={styles.listWrap}>
          <FlatList
            ref={listRef}
            data={items}
            keyExtractor={item => item.id}
            renderItem={renderItem}
            numColumns={2}
            columnWrapperStyle={styles.column}
            contentContainerStyle={{paddingTop: insets.top + headerH + space.s, paddingBottom: insets.bottom + 96}}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            initialNumToRender={4}
            maxToRenderPerBatch={6}
            updateCellsBatchingPeriod={50}
            windowSize={11}
            removeClippedSubviews={false}
            ListFooterComponent={
              <View style={styles.footer}>
                {list.hasMore ? (
                  <Pressable
                    onPress={list.loadMore}
                    accessibilityLabel="加载更多"
                    style={styles.loadMoreBtn}>
                    <Text variant="label" weight="700" color="accent">
                      加载更多
                    </Text>
                  </Pressable>
                ) : null}
                {isExample ? (
                  <Text variant="label" color="warn" style={styles.example}>
                    示例数据
                  </Text>
                ) : null}
              </View>
            }
          />
        </View>
      )}
      </View>
      <TopBarBackdrop height={insets.top + headerH} />
      <View style={[styles.headerOverlay, {top: insets.top}]}>
        <View style={styles.topbar}>
          <BackButton onPress={() => nav.goBack()} />
          <Pressable
            onPress={() => {
              const next = emptyMode === 'off' ? 'none' : emptyMode === 'none' ? 'search' : emptyMode === 'search' ? 'offline' : 'off';
              setEmptyMode(next);
              devFlags.emptyMode = next;
            }}
            scaleTo={0.98}
            accessibilityLabel="市场标题（长按切换空态示例）">
            <Text variant="headline" weight="700">
              市场
            </Text>
          </Pressable>
          <View style={styles.back} />
        </View>
        <View style={styles.searchWrap}>
          <View style={styles.search}>
            <Icon name="search" size={18} color="muted2" />
            <TextInput
              value={q}
              onChangeText={setQ}
              placeholder="搜表盘、作者或标签"
              placeholderTextColor={colors.muted2}
              style={styles.input}
              returnKeyType="search"
              accessibilityLabel="搜索表盘"
              autoCorrect={false}
            />
            {q ? (
              <Animated.View
                entering={FadeIn.duration(motionMs(dur.fast)).easing(easing.standard)}
                exiting={FadeOut.duration(motionMs(dur.fast)).easing(easing.standard)}>
                <Pressable onPress={() => setQ('')} scaleTo={0.9} accessibilityLabel="清除搜索">
                  <Icon name="close" size={16} color="muted2" />
                </Pressable>
              </Animated.View>
            ) : null}
          </View>
        </View>
      </View>
      <View style={[styles.offlineFloat, {top: insets.top + headerH}]}>
        <OfflineBanner visible={offline} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  body: {flex: 1},
  headerOverlay: {position: 'absolute', left: 0, right: 0, zIndex: 3},
  offlineFloat: {position: 'absolute', left: 0, right: 0, zIndex: 4},
  topbar: {
    height: 52,
    paddingHorizontal: space.l,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  searchWrap: {paddingHorizontal: space.screenPadding, paddingBottom: space.m},
  search: {
    height: 44,
    borderRadius: radius.pill,
    backgroundColor: colors.panel2,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.l,
  },
  input: {flex: 1, marginLeft: space.s, fontSize: 15, color: colors.text, paddingVertical: 0},

  devBar: {
    marginHorizontal: space.screenPadding,
    marginBottom: space.m,
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  grid: {
    paddingHorizontal: CARD_GEOMETRY.rowPadH,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: CARD_GEOMETRY.rowGap,
  },
  listWrap: {flex: 1},
  column: {
    paddingHorizontal: CARD_GEOMETRY.rowPadH,
    justifyContent: 'space-between',
    marginBottom: CARD_GEOMETRY.rowGap,
  },
  footer: {alignItems: 'center', paddingVertical: space.xl},
  loadMoreBtn: {
    paddingHorizontal: space.l,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  example: {marginTop: space.xs},
});
