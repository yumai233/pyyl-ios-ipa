import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type ListRenderItem,
} from 'react-native';
import Animated, {FadeIn, FadeOut, ZoomIn} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {dur, easing, motionMs} from '../../design/motion';
import type {Design} from '../../domain/types';
import {WATCH_TARGETS} from '../../domain/fixtures';
import {Chip} from '../../ui/Chip';
import {Icon} from '../../ui/Icon';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Sheet} from '../../ui/Sheet';
import {Skeleton} from '../../ui/Skeleton';
import {CardSkeleton} from '../../ui/CardSkeleton';
import {CARD_GEOMETRY, gridCardWidth} from '../../ui/cardGeometry';
import {EmptyState} from '../../ui/EmptyState';
import {ErrorState} from '../../ui/ErrorState';
import {OfflineBanner} from '../../ui/OfflineBanner';
import {Divider} from '../../ui/Divider';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {DesignCard} from './DesignCard';
import {useDesignList} from './useDesignList';
import {devFlags, type MarketEmptyMode} from './devFlags';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const FILTERS = [
  {id: undefined, label: '全部'},
  {id: 'fav', label: '我的收藏'},
  {id: 'new', label: '新品'},
  {id: 'minimal', label: '简约'},
  {id: 'data', label: '数据流'},
  {id: 'race', label: '赛事'},
] as const;

export function MarketScreen() {
  const {width} = useWindowDimensions();
  /* 两列卡片：左右各 12、列间 8 ⇒ 与首页同一个算法（CARD_GEOMETRY）。 */
  const cardWidth = gridCardWidth(width);
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'Market'>>();
  const {repo, isExample, offline} = useDataSource();
  const {isFavorite, toggle, favorites} = useFavorites();

  const [q, setQ] = useState(route.params?.q ?? '');
  const [filter, setFilter] = useState<string | undefined>(route.params?.groupId);
  const [modelSheet, setModelSheet] = useState(false);
  const [modelId, setModelId] = useState<string | null>(null);
  const [emptyMode, setEmptyMode] = useState<MarketEmptyMode>(devFlags.emptyMode);

  const isFavFilter = filter === 'fav';
  const list = useDesignList({
    repo,
    q,
    groupId: isFavFilter ? undefined : filter,
    // 收藏页要一次拿够，避免只筛到第一页的 8 条。
    pageSize: isFavFilter ? 100 : 8,
  });

  const items = useMemo(() => {
    let out: Design[] = isFavFilter ? list.items.filter(d => favorites.includes(d.id)) : list.items;
    if (modelId) {
      out = out.filter(d => d.models?.some(m => m.targetId === modelId));
    }
    return out;
  }, [isFavFilter, list.items, favorites, modelId]);

  const renderItem: ListRenderItem<Design> = useCallback(
    ({item, index}) => {
      return (
        <DesignCard
          design={item}
          index={index}
          width={cardWidth}
          favorite={isFavorite(item.id)}
          onPress={() => nav.navigate('Detail', {designId: item.id, ids: items.map(d => d.id)})}
          onToggleFavorite={() => void toggle(item.id)}
        />
      );
    },
    [width, isFavorite, toggle, nav],
  );

  const blank = emptyMode !== 'off';
  const showLoading = list.loading && !blank;
  const modelLabel = WATCH_TARGETS.find(t => t.id === modelId)?.label;

  /* 搜索词 / 筛选 / 机型一变就把列表拉回顶部：
     否则列表会保留上一次的滚动位置，看起来就是「上面空一大块」。 */
  const listRef = useRef<FlatList<Design>>(null);
  useEffect(() => {
    listRef.current?.scrollToOffset({offset: 0, animated: false});
  }, [q, filter, modelId]);

  return (
    <Animated.View entering={ZoomIn.duration(260)} style={[styles.root, {paddingTop: insets.top}]}>
      <OfflineBanner visible={offline} />
      <View style={styles.topbar}>
        <Pressable onPress={() => nav.goBack()} scaleTo={0.9} style={styles.back} accessibilityLabel="返回">
          <Icon name="back" size={22} color="text" />
        </Pressable>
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

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filtersScroll}
        contentContainerStyle={styles.filters}>
        {FILTERS.map(f => (
          <Chip
            key={f.label}
            label={f.label}
            selected={filter === f.id}
            onPress={() => setFilter(f.id)}
            style={styles.chip}
          />
        ))}
        <Chip
          label={modelLabel ?? '机型'}
          selected={Boolean(modelId)}
          onPress={() => setModelSheet(true)}
          style={styles.chip}
          icon={<Icon name="sliders" size={13} color={modelId ? 'onAccent' : 'muted'} />}
        />
      </ScrollView>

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

      {showLoading && !isFavFilter ? (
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
            contentContainerStyle={{paddingBottom: insets.bottom + 96}}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            onEndReachedThreshold={0.4}
            onEndReached={list.loadMore}
            ListFooterComponent={
              <View style={styles.footer}>
                {list.loadingMore ? (
                  <Skeleton width={120} height={12} />
                ) : (
                  <Text variant="caption" color="muted2">
                    {list.hasMore ? '继续下滑加载' : `已经到底了 · 共 ${list.total} 款`}
                  </Text>
                )}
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

      <Sheet visible={modelSheet} onClose={() => setModelSheet(false)} heightRatio={0.6}>
        <View style={styles.sheetBody}>
          <Text variant="headline" weight="700" style={styles.sheetTitle}>
            按机型筛选
          </Text>
          <View style={styles.modelGrid}>
            <Chip label="全部机型" selected={!modelId} onPress={() => { setModelId(null); setModelSheet(false); }} style={styles.modelChip} />
            {WATCH_TARGETS.map(t => (
              <Chip
                key={t.id}
                label={t.label}
                selected={modelId === t.id}
                onPress={() => {
                  setModelId(t.id);
                  setModelSheet(false);
                }}
                style={styles.modelChip}
              />
            ))}
          </View>
          <Divider style={styles.sheetDivider} />
          <Text variant="caption" color="muted2">
            机型尺寸来自网页 targetId 约定；未真机核对的机型已在 UNKNOWNS 记录。
          </Text>
        </View>
      </Sheet>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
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
  filters: {flexDirection: 'row', paddingHorizontal: space.screenPadding, paddingBottom: space.m},
  /* 横向 ScrollView 是 flex 列的直接子级时会纵向撑开，吃掉半屏 —— 必须把高度钉死。 */
  filtersScroll: {flexGrow: 0, height: 44},
  chip: {marginRight: space.s},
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
  example: {marginTop: space.xs},
  sheetBody: {paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xxl},
  sheetTitle: {marginBottom: space.l},
  modelGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  modelChip: {marginRight: space.s, marginBottom: space.s},
  sheetDivider: {marginVertical: space.l},
});
