import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {Divider} from '../../ui/Divider';
import {Skeleton} from '../../ui/Skeleton';
import {useToast} from '../../ui/Toast';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import {deviceLabelOf} from './deviceLabel';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Session = {key: string; label: string; ids: string[]};

function pickArray(body: Record<string, unknown>, keys: string[]): unknown[] {
  for (const key of keys) {
    const v = body[key];
    if (Array.isArray(v)) return v;
  }
  return [];
}

/** 同一台设备只留一行（多个 session 合并），避免出现一堆分不清的登录记录。 */
function groupSessions(raw: unknown[]): Session[] {
  const map = new Map<string, Session>();
  for (const item of raw) {
    const o = (item ?? {}) as Record<string, unknown>;
    const label = deviceLabelOf(o.userAgent);
    const id = String(o.id ?? '');
    const row = map.get(label);
    if (row) {
      if (id) row.ids.push(id);
    } else {
      map.set(label, {key: label, label, ids: id ? [id] : []});
    }
  }
  return [...map.values()];
}

/** 「登录设备」：只回答「现在有哪些设备在登录」，一台设备一行。 */
export function SessionsScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const account = useAccount();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!account.user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await accountCall('GET', '/api/account/sessions');
      setSessions(groupSessions(pickArray(res.body, ['sessions', 'items'])));
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [account.user]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const revoke = async (row: Session) => {
    if (!row.ids.length) return;
    try {
      await Promise.all(row.ids.map(id => accountCall('POST', '/api/account/sessions/revoke', {id})));
      toast.show('已退出该设备', 'ok');
      void load();
    } catch {
      toast.show('操作失败', 'err');
    }
  };

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="title" weight="700">
          登录设备
        </Text>
        <View style={styles.back} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {!account.user ? (
          <View style={styles.card}>
            <Text variant="secondary" color="muted">
              登录后才能查看登录设备。
            </Text>
          </View>
        ) : loading ? (
          <View style={styles.card}>
            <Skeleton height={18} width={'46%'} />
            <Skeleton height={38} style={styles.gapTop} />
          </View>
        ) : error ? (
          <View style={styles.card}>
            <Text variant="caption" color="err">
              {error}
            </Text>
            <Button label="重试" variant="secondary" size="small" onPress={() => void load()} style={styles.gapTop} />
          </View>
        ) : (
          <View style={styles.card}>
            {sessions.length ? (
              sessions.map((row, i) => (
                <View key={row.key}>
                  {i > 0 ? <Divider /> : null}
                  <View style={styles.row}>
                    <Text variant="secondary" weight="700" numberOfLines={1} style={styles.rowTitle}>
                      {row.label}
                    </Text>
                    <Button
                      label="退出"
                      variant="ghost"
                      size="small"
                      onPress={() => void revoke(row)}
                    />
                  </View>
                </View>
              ))
            ) : (
              <Text variant="secondary" weight="600" color="muted">
                没有其他登录设备
              </Text>
            )}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 96},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  row: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.m},
  rowTitle: {flex: 1, marginRight: space.m},
  gapTop: {marginTop: space.s},
});
