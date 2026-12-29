import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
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
import {accountCall, getAccountToken} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import {deviceLabelOf} from './deviceLabel';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Session = {
  key: string;
  label: string;
  ids: string[];
  /** 服务端按当前 Bearer 会话标出「本机正在用的这一行」。 */
  current: boolean;
  /** 这台设备最早/最近一次登录与最近活动（毫秒时间戳，0 = 服务端没给）。 */
  createdAt: number;
  lastSeenAt: number;
};

/** 「3 分钟前」这种人话；超过 30 天直接给日期。 */
function agoOf(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) return `${Math.max(1, Math.round(diff / 3_600_000))} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.max(1, Math.round(diff / 86_400_000))} 天前`;
  return new Date(ms).toLocaleDateString();
}

function clockOf(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const timeOf = (value: unknown): number => {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n;
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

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
    const isCurrent = o.current === true;
    const createdAt = timeOf(o.createdAt);
    const lastSeenAt = timeOf(o.lastSeenAt);
    const row = map.get(label);
    if (row) {
      if (id) row.ids.push(id);
      if (isCurrent) row.current = true;
      row.createdAt = Math.min(row.createdAt || createdAt, createdAt || row.createdAt);
      row.lastSeenAt = Math.max(row.lastSeenAt, lastSeenAt);
    } else {
      map.set(label, {
        key: label,
        label,
        ids: id ? [id] : [],
        current: isCurrent,
        createdAt,
        lastSeenAt: lastSeenAt || createdAt,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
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
      const results = await Promise.all(row.ids.map(id => accountCall('POST', '/api/account/sessions/revoke', {id})));
      if (row.current) {
        /* 在「登录设备」里退出当前这台设备：服务端会话已删，立刻清掉本机 token 和账号界面，
           返回个人页马上是未登录态（有登录入口），不能只删服务端却还显示已登录。 */
        await account.logout();
        toast.show('已退出当前设备', 'ok');
        nav.goBack();
        return;
      }
      /* 兜底：服务端没给 current 标记（旧服务端）时，刷新一次 /api/account/me；
         如果本机 token 已被这次撤销连带清掉，说明退的就是当前设备，同样立刻回未登录态。 */
      await account.refresh();
      const tokenLeft = await getAccountToken().catch(() => '');
      if (!tokenLeft) {
        toast.show('已退出当前设备', 'ok');
        nav.goBack();
        return;
      }
      toast.show(results.some(r => r.body?.ok === true) ? '已退出该设备' : '操作失败', results.some(r => r.body?.ok === true) ? 'ok' : 'err');
      void load();
    } catch {
      toast.show('操作失败', 'err');
    }
  };

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="登录设备" onBack={() => nav.goBack()} />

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
                    <View style={styles.rowMeta}>
                      <View style={styles.rowTitle}>
                        <Text variant="secondary" weight="700" numberOfLines={1}>
                          {row.label}
                        </Text>
                        {row.current ? (
                          <View style={styles.currentTag}>
                            <Text variant="label" weight="700" color="accent">当前设备</Text>
                          </View>
                        ) : null}
                      </View>
                      <View style={styles.rowSub}>
                        {row.createdAt ? (
                          <Text variant="label" color="muted2" numberOfLines={1}>
                            登录于 {clockOf(row.createdAt)}
                          </Text>
                        ) : null}
                        {row.lastSeenAt ? (
                          <Text variant="label" color="muted2" numberOfLines={1}>
                            上次活动 {agoOf(row.lastSeenAt)}
                          </Text>
                        ) : null}
                      </View>
                    </View>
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
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  row: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.m},
  rowMeta: {flex: 1, marginRight: space.m, gap: 3},
  rowTitle: {flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0},
  currentTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
  },
  rowSub: {gap: 1},
  gapTop: {marginTop: space.s},
});
