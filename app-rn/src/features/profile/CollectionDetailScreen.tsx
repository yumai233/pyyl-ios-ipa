import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, View, useWindowDimensions} from 'react-native';
import {useFocusEffect, useNavigation, useRoute, type RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Cover} from '../../ui/Cover';
import {Skeleton} from '../../ui/Skeleton';
import {EmptyState} from '../../ui/EmptyState';
import {useToast} from '../../ui/Toast';
import {accountCall} from '../../web/account/client';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Route = RouteProp<RootStackParamList, 'CollectionDetail'>;

type CollectionItem = {key: string; sort: number; public: boolean; name: string; coverUrl: string};

/** 合集的独立子页：收录作品逐张显示；公开作品可进详情，未公开的给出明确提示。 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function CollectionDetailScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const route = useRoute<Route>();
  const toast = useToast();
  const {width} = useWindowDimensions();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<CollectionItem[]>([]);
  const [meta, setMeta] = useState<{title: string; description: string; visibility: string; reviewStatus: string} | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await accountCall('GET', `/api/account/collections/${encodeURIComponent(route.params.id)}`);
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || '读取合集失败'));
      }
      const data = (res.body.data || {}) as Record<string, unknown>;
      setMeta({
        title: String(data.title || route.params.title || '合集'),
        description: String(data.description || ''),
        visibility: String(data.visibility || ''),
        reviewStatus: String(data.reviewStatus || ''),
      });
      const list = Array.isArray(data.items) ? (data.items as CollectionItem[]) : [];
      setItems(list.slice().sort((a, b) => (a.sort || 0) - (b.sort || 0)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoading(false);
    }
  }, [route.params.id, route.params.title]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const cardWidth = Math.floor((width - space.screenPadding * 2 - space.m) / 2);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700" numberOfLines={1} style={styles.headTitle}>
          {meta?.title || route.params.title || '合集'}
        </Text>
        <View style={styles.back} />
      </View>

      {loading ? (
        <View style={styles.grid}>
          {[0, 1, 2, 3].map(i => (
            /* 与真实合集卡同形：面板底 + 12 内边距 + 正圆封面 + 两行名称（FX-2237ak）。 */
            <View key={i} style={[styles.card, {width: cardWidth}]}>
              <Skeleton
                width={cardWidth - space.m * 2}
                height={cardWidth - space.m * 2}
                borderRadius={(cardWidth - space.m * 2) / 2}
              />
              <Skeleton width={'86%'} height={11} style={{marginTop: space.s}} />
              <Skeleton width={'54%'} height={11} style={{marginTop: 6}} />
            </View>
          ))}
        </View>
      ) : error ? (
        <EmptyState title="读取失败" body={error} actionLabel="重试" onAction={() => void load()} />
      ) : !items.length ? (
        <EmptyState title="合集还是空的" body="在网页端把作品加入这个合集后，这里会显示。" actionLabel="返回" onAction={() => nav.goBack()} />
      ) : (
        <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          {meta?.description ? (
            <Text variant="caption" color="muted" style={styles.desc}>
              {meta.description}
            </Text>
          ) : null}
          <Text variant="label" color="muted2" style={styles.count}>
            {items.length} 款作品
          </Text>
          <View style={styles.grid}>
            {items.map(item => (
              <Pressable
                key={item.key}
                scaleTo={0.98}
                onPress={() => {
                  if (!item.public) {
                    toast.show('这款作品未公开（可能已下架）', 'err');
                    return;
                  }
                  nav.navigate('Detail', {designId: item.key});
                }}
                style={[styles.card, {width: cardWidth}]}>
                <Cover coverUrl={item.coverUrl} seed={item.key} size={cardWidth - space.m * 2} rounded />
                <Text variant="caption" weight="600" numberOfLines={2} style={styles.itemName}>
                  {item.name || item.key}
                </Text>
                {!item.public ? (
                  <Text variant="label" color="muted2" style={styles.itemMeta}>
                    未公开
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  headTitle: {flex: 1, textAlign: 'center'},
  scroll: {padding: space.screenPadding, paddingBottom: 48},
  desc: {lineHeight: 20},
  count: {marginTop: space.s},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.m, paddingTop: space.m},
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.m,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  itemName: {marginTop: space.s},
  itemMeta: {marginTop: 2},
});
