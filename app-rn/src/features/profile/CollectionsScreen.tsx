import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Cover} from '../../ui/Cover';
import {Skeleton} from '../../ui/Skeleton';
import {EmptyState} from '../../ui/EmptyState';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type Collection = {
  id: string;
  slug: string;
  title: string;
  description: string;
  coverUrl: string;
  tags: string[];
  visibility: string;
  reviewStatus: string;
  featured?: boolean;
  itemCount: number;
};

/** 我的合集：独立列表页；点进某一合集看它收录的作品。 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function CollectionsScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const account = useAccount();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<Collection[]>([]);

  const load = useCallback(async () => {
    if (!account.user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await accountCall('GET', '/api/account/collections');
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || '读取合集失败'));
      }
      setItems(Array.isArray(res.body.items) ? (res.body.items as Collection[]) : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoading(false);
    }
  }, [account.user]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          我的合集
        </Text>
        <View style={styles.back} />
      </View>

      {!account.user ? (
        <EmptyState title="还没有登录" body="登录引力号后才能查看自己建的合集。" actionLabel="登录引力号" onAction={() => openLoginPrompt('合集需要登录引力号')} />
      ) : loading ? (
        <View style={styles.list}>
          {[0, 1, 2].map(i => (
            <Skeleton key={i} height={92} style={{borderRadius: radius.lg}} />
          ))}
        </View>
      ) : error ? (
        <EmptyState title="读取失败" body={error} actionLabel="重试" onAction={() => void load()} />
      ) : !items.length ? (
        <EmptyState
          title="还没有合集"
          body="在网页端把喜欢的表盘收进合集后，这里会出现。"
          actionLabel="去表盘页"
          onAction={() => nav.navigate('Tabs', {screen: 'Home'})}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
          {items.map(item => (
            <Pressable
              key={item.id}
              scaleTo={0.99}
              onPress={() => nav.navigate('CollectionDetail', {id: item.id, title: item.title})}
              style={styles.card}>
              <Cover coverUrl={item.coverUrl} seed={item.id} size={64} rounded={12} />
              <View style={styles.meta}>
                <Text variant="secondary" weight="700" numberOfLines={1}>
                  {item.title || '未命名合集'}
                </Text>
                <Text variant="label" color="muted2" numberOfLines={1} style={styles.sub}>
                  {item.itemCount} 款 · {item.visibility === 'public' ? '公开' : item.visibility === 'unlisted' ? '不列出' : '仅自己'}
                  {item.reviewStatus && item.reviewStatus !== 'approved' ? ` · ${item.reviewStatus}` : ''}
                  {item.featured ? ' · 精选' : ''}
                </Text>
                {item.description ? (
                  <Text variant="label" color="muted" numberOfLines={1} style={styles.sub}>
                    {item.description}
                  </Text>
                ) : null}
              </View>
              <Icon name="chevronRight" size={16} color="muted2" />
            </Pressable>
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
  list: {padding: space.screenPadding, gap: space.m, paddingBottom: 48},
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.m,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: space.m,
  },
  meta: {flex: 1, minWidth: 0},
  sub: {marginTop: 2},
});
