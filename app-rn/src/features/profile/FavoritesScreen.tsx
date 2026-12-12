import React, {useCallback, useEffect, useState} from 'react';
import {ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, space} from '../../design/tokens';
import type {Design} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {CardSkeleton} from '../../ui/CardSkeleton';
import {CARD_GEOMETRY, gridCardWidth} from '../../ui/cardGeometry';
import {EmptyState} from '../../ui/EmptyState';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import {useFavorites} from '../../app/providers/FavoritesProvider';
import {useAccount} from '../../app/providers/AccountProvider';
import {accountCall} from '../../web/account/client';
import {DesignCard} from '../market/DesignCard';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function FavoritesScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const {width} = useWindowDimensions();
  const {repo} = useDataSource();
  const {favorites, isFavorite, toggle} = useFavorites();
  const account = useAccount();
  const [items, setItems] = useState<Design[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const page = await repo.listDesigns({offset: 0, limit: 100});
      const local = page.items.filter(d => favorites.includes(d.id));
      const map = new Map(local.map(d => [d.id, d] as const));
      if (account.user) {
        try {
          const res = await accountCall('GET', '/api/account/favorites');
          const rows = Array.isArray(res.body?.items) ? (res.body.items as Record<string, unknown>[]) : [];
          const keys = rows
            .filter(r => String(r.target_type ?? r.targetType ?? 'design') === 'design')
            .map(r => String(r.target_id ?? r.targetId ?? ''))
            .filter(Boolean);
          for (const key of keys.slice(0, 60)) {
            if (map.has(key)) continue;
            const d = await repo.getDesign(key);
            if (d) map.set(d.id, d);
          }
        } catch {
          // 未登录/离线时只显示本机收藏
        }
      }
      setItems(Array.from(map.values()));
    } finally {
      setLoading(false);
    }
  }, [repo, favorites, account.user]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useEffect(() => {
    void load();
  }, [load]);

  const cardWidth = gridCardWidth(width, space.screenPadding, space.l);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          我的收藏
        </Text>
        <View style={styles.back} />
      </View>

      {loading ? (
        <View style={styles.grid}>
          <CardSkeleton width={cardWidth} />
          <CardSkeleton width={cardWidth} />
        </View>
      ) : !items.length ? (
        <EmptyState
          title="还没有收藏"
          body="在市场上点一下心形，就会出现在这里。"
          actionLabel="去市场"
          onAction={() => nav.navigate('Market')}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
          {items.map((d, i) => (
            <DesignCard
              key={d.id}
              design={d}
              index={i}
              width={cardWidth}
              favorite={isFavorite(d.id)}
              onPress={() => nav.navigate('Detail', {designId: d.id})}
              onToggleFavorite={() => {
                const adding = !isFavorite(d.id);
                void toggle(d.id);
                if (account.user) {
                  void accountCall('POST', '/api/account/favorites', {
                    targetType: 'design',
                    targetId: d.key || d.id,
                    action: adding ? 'add' : 'remove',
                  }).catch(() => {});
                }
              }}
            />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  grid: {
    paddingHorizontal: space.screenPadding,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: space.l,
  },
});
