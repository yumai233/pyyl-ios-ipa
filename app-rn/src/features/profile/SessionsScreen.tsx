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
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Session = {id: string; title: string; meta: string};

function pickArray(body: Record<string, unknown>, keys: string[]): unknown[] {
  for (const key of keys) {
    const v = body[key];
    if (Array.isArray(v)) return v;
  }
  return [];
}

function toSession(raw: unknown, i: number): Session {
  const o = (raw ?? {}) as Record<string, unknown>;
  const title = String(o.deviceName ?? o.device ?? o.userAgent ?? o.title ?? o.name ?? `设备 ${i + 1}`);
  const parts = [
    o.ip ? String(o.ip) : '',
    o.lastSeenAt ? String(o.lastSeenAt).slice(0, 16).replace('T', ' ') : '',
    o.createdAt ? String(o.createdAt).slice(0, 10) : '',
  ].filter(Boolean);
  return {id: String(o.id ?? o.sessionId ?? i), title, meta: parts.join(' · ')};
}

/** 「登录设备」：单独一页，只列正在登录的手机，可以逐台退出。 */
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
      setSessions(pickArray(res.body, ['sessions', 'items']).map(toSession));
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

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          登录设备
        </Text>
        <View style={styles.back} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {!account.user ? (
          <View style={styles.card}>
            <Text variant="caption" color="muted">
              登录后才能查看正在登录的设备。
            </Text>
          </View>
        ) : loading ? (
          <View style={styles.card}>
            <Skeleton height={16} width={'40%'} />
            <Skeleton height={40} style={styles.gapTop} />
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
            <Text variant="caption" color="muted2">
              {sessions.length} 台设备正在登录
            </Text>
            {sessions.length ? (
              sessions.map((s, i) => (
                <View key={s.id}>
                  {i > 0 ? <Divider /> : null}
                  <View style={styles.row}>
                    <View style={styles.rowTitle}>
                      <Text variant="caption" numberOfLines={1}>
                        {s.title}
                      </Text>
                      {s.meta ? (
                        <Text variant="label" color="muted2">
                          {s.meta}
                        </Text>
                      ) : null}
                    </View>
                    <Button
                      label="退出"
                      variant="ghost"
                      size="small"
                      onPress={() => {
                        accountCall('POST', '/api/account/sessions/revoke', {id: s.id})
                          .then(() => {
                            toast.show('已退出该设备', 'ok');
                            void load();
                          })
                          .catch(() => toast.show('操作失败', 'err'));
                      }}
                    />
                  </View>
                </View>
              ))
            ) : (
              <Text variant="label" color="muted2" style={styles.gapTop}>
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
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 96},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  row: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.s},
  rowTitle: {flex: 1, marginRight: space.m},
  gapTop: {marginTop: space.s},
});
