import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {useFocusEffect, useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, space} from '../../design/tokens';
import type {Design, MarketGroup} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {CardSkeleton} from '../../ui/CardSkeleton';
import {gridCardWidth} from '../../ui/cardGeometry';
import {EmptyState} from '../../ui/EmptyState';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {DesignCard} from '../market/DesignCard';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Route = RouteProp<RootStackParamList, 'GroupDetail'>;

/** 公开合集：与网页 group 卡片同一个数据源（/api/public/designs 的 groups）。 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function GroupDetailScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const route = useRoute<Route>();
  const {width} = useWindowDimensions();
  const {repo} = useDataSource();
  const {isFavorite, toggle} = useFavorites();
  const account = useAccount();
  const [group, setGroup] = useState<MarketGroup | null>(null);
  const [items, setItems] = useState<Design[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const groups = await repo.getGroups();
      const found = groups.find(g => g.id === route.params.id) ?? null;
      setGroup(found);
      const page = await repo.listDesigns({offset: 0, limit: 500});
      const keys = new Set(found?.keys ?? []);
      setItems(keys.size ? page.items.filter(d => keys.has(d.key || d.id)) : page.items);
    } finally {
      setLoading(false);
    }
  }, [repo, route.params.id]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const cardWidth = gridCardWidth(width, space.screenPadding, space.l);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title={group?.name || route.params.title || '合集'} onBack={() => nav.goBack()} />
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {group?.description ? (
          <Text variant="caption" color="muted" style={styles.desc}>
            {group.description}
          </Text>
        ) : null}
        <Text variant="label" color="muted2" style={styles.count}>
          {items.length} 款表盘
        </Text>
        {loading ? (
          <View style={styles.grid}>
            {[0, 1, 2, 3].map(i => (
              <CardSkeleton key={i} width={cardWidth} />
            ))}
          </View>
        ) : !items.length ? (
          <EmptyState title="这个合集还是空的" body="等作者加作品后会出现在这里。" />
        ) : (
          <View style={styles.grid}>
            {items.map((d, i) => (
              <DesignCard
                key={d.id}
                design={d}
                index={i}
                width={cardWidth}
                favorite={isFavorite(d.id)}
                onPress={() => nav.navigate('Detail', {designId: d.key || d.id})}
                onToggleFavorite={() => {
                  if (!account.user) {
                    openLoginPrompt('登录后才能收藏表盘');
                    return;
                  }
                  void toggle(d.id);
                }}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  headTitle: {flex: 1, textAlign: 'center'},
  body: {padding: space.screenPadding, paddingBottom: 40},
  desc: {lineHeight: 19, marginBottom: space.s},
  count: {marginBottom: space.m},
  grid: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: space.l},
});
