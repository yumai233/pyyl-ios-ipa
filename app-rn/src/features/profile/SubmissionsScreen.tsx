import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useState} from 'react';
import {Alert, ScrollView, StyleSheet, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Skeleton} from '../../ui/Skeleton';
import {EmptyState} from '../../ui/EmptyState';
import {useToast} from '../../ui/Toast';
import {accountCall} from '../../web/account/client';
import {useAccount} from '../../app/providers/AccountProvider';
import {openLoginPrompt} from '../../app/loginPrompt';
import {getDraft} from '../../data/local/drafts';
import {draftIdForPublishedWork, unlinkPublishedWork} from '../../data/local/publishedLinks';
import {openDraftInEditor} from '../editor/openAsEditor';
import {ResubmitDraftSheet, type ResubmitTarget} from '../drafts/ResubmitDraftSheet';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

type Submission = {
  id: string;
  appKey?: string;
  title: string;
  status: string;
  sourceKind: string;
  platformLabel?: string;
  bytes: number;
  reviewNote: string;
  createdAt: string;
  reviewedAt: string;
  designKey: string | null;
};

const STATUS_LABEL: Record<string, string> = {
  pending: '审核中',
  approved: '已通过',
  imported: '已上架',
  rejected: '已退回',
  deleted: '已删除',
};

function statusTone(status: string): 'ok' | 'err' | 'warn' | 'muted' {
  if (status === 'approved' || status === 'imported') return 'ok';
  if (status === 'rejected' || status === 'deleted') return 'err';
  if (status === 'pending') return 'warn';
  return 'muted';
}

function fmtDate(value: string): string {
  if (!value) return '';
  return value.slice(0, 10);
}

/** 我的投稿：每一条独立成卡，点进对应作品详情（不再一律跳个人中心）。 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function SubmissionsScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const account = useAccount();
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<Submission[]>([]);
  const [resubmitTarget, setResubmitTarget] = useState<ResubmitTarget | null>(null);

  const load = useCallback(async () => {
    if (!account.user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await accountCall('GET', '/api/account/submissions');
      if (res.status !== 200 || res.body?.ok !== true) {
        throw new Error(String(res.body?.message || '读取投稿失败'));
      }
      setItems(Array.isArray(res.body.submissions) ? (res.body.submissions as Submission[]) : []);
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

  const resubmit = useCallback(async (item: Submission) => {
    const workKey = String(item.appKey || String(item.id || '').replace(/^binwork:/, '') || '').trim();
    if (!workKey) return;
    const linkedId = await draftIdForPublishedWork(workKey).catch(() => '');
    if (linkedId) {
      const draft = await getDraft(linkedId).catch(() => null);
      if (draft?.design) {
        openDraftInEditor(nav, linkedId, draft.design, false, {resubmitWorkKey: workKey});
        return;
      }
    }
    setResubmitTarget({key: workKey, name: item.title});
  }, [nav]);

  const askDelete = useCallback((item: Submission) => {
    const workKey = String(item.appKey || String(item.id || '').replace(/^binwork:/, '') || '').trim();
    if (!workKey) return;
    Alert.alert('删除这条 App 投稿？', `「${item.title || '未命名投稿'}」删除后不能自己恢复。`, [
      {text: '取消', style: 'cancel'},
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              const res = await accountCall('POST', '/api/account/works', {key: workKey, action: 'delete', confirm: true}, 30000);
              if (res.status !== 200 || res.body?.ok !== true) {
                throw new Error(String(res.body?.message || '删除失败'));
              }
              await unlinkPublishedWork(workKey).catch(() => {});
              toast.show(String(res.body?.message || '已删除'), 'ok');
              await load();
            } catch (e) {
              toast.show(e instanceof Error ? e.message : '删除失败', 'err');
            }
          })();
        },
      },
    ]);
  }, [load, toast]);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="我的投稿" onBack={() => nav.goBack()} />

      {!account.user ? (
        <EmptyState title="还没有登录" body="登录引力号后才能查看投稿记录。" actionLabel="登录引力号" onAction={() => openLoginPrompt('投稿记录需要登录引力号')} />
      ) : loading ? (
        <View style={styles.list}>
          {[0, 1, 2].map(i => (
            <Skeleton key={i} height={84} style={{borderRadius: radius.lg}} />
          ))}
        </View>
      ) : error ? (
        <EmptyState title="读取失败" body={error} actionLabel="重试" onAction={() => void load()} />
      ) : !items.length ? (
        <EmptyState
          title="还没有投稿记录"
          body="在创作页完成并提交表盘后，审核状态会出现在这里。"
          actionLabel="去创作"
          onAction={() => nav.navigate('Tabs', {screen: 'Create'})}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
          {items.map(item => {
            const tone = statusTone(item.status);
            const listed = (item.status === 'approved' || item.status === 'imported') && !!item.designKey;
            const isApp = item.sourceKind === 'app' || String(item.id || '').startsWith('binwork:');
            return (
              <View key={item.id} style={styles.card}>
                <Pressable
                  scaleTo={0.99}
                  onPress={() => {
                    /* 2026-12-14：已上架 → 作品详情；未上架 → 投稿详情页（写明「还未通过」），
                       不再出现「点了没反应」的卡片。 */
                    if (listed && item.designKey) {
                      nav.navigate('Detail', {designId: item.designKey});
                      return;
                    }
                    nav.navigate('SubmissionDetail', {
                      id: item.id,
                      title: item.title,
                      status: item.status,
                      reviewNote: item.reviewNote,
                      createdAt: item.createdAt,
                      sourceKind: item.sourceKind,
                      bytes: item.bytes,
                    });
                  }}>
                  <View style={styles.cardHead}>
                    <Text variant="secondary" weight="700" numberOfLines={2} style={styles.title}>
                      {item.title || '未命名投稿'}
                    </Text>
                    <View style={[styles.pill, tone === 'ok' ? styles.pillOk : tone === 'err' ? styles.pillErr : styles.pillWarn]}>
                      <Text variant="label" weight="700" color={tone === 'ok' ? 'ok' : tone === 'err' ? 'err' : 'warn'}>
                        {STATUS_LABEL[item.status] || item.status || '未知'}
                      </Text>
                    </View>
                  </View>
                  <Text variant="label" color="muted2" style={styles.meta}>
                    {fmtDate(item.createdAt)}
                    {item.bytes ? ` · ${Math.max(1, Math.round(item.bytes / 1024))} KB` : ''}
                    {item.sourceKind ? ` · ${item.platformLabel || (item.sourceKind === 'app' ? 'APP投稿' : item.sourceKind)}` : ''}
                  </Text>
                  {item.reviewNote ? (
                    <Text variant="label" color={tone === 'err' ? 'err' : 'muted'} style={styles.note}>
                      {tone === 'err' ? '退回原因：' : '审核备注：'}
                      {item.reviewNote}
                    </Text>
                  ) : null}
                  <View style={styles.footer}>
                    <Text variant="label" color="accent" weight="600">
                      {listed ? '查看作品' : '查看投稿状态'}
                    </Text>
                    <Icon name="chevronRight" size={15} color="accent" />
                  </View>
                </Pressable>
                {isApp ? (
                  <View style={styles.appActions}>
                    <Pressable onPress={() => void resubmit(item)} style={styles.appAction} scaleTo={0.96}>
                      <Text variant="label" weight="600" color="accent">改稿重提</Text>
                    </Pressable>
                    <Pressable onPress={() => askDelete(item)} style={styles.appAction} scaleTo={0.96}>
                      <Text variant="label" weight="600" color="err">删除</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      )}
      <ResubmitDraftSheet target={resubmitTarget} onClose={() => setResubmitTarget(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  list: {padding: space.screenPadding, gap: space.m, paddingBottom: 48},
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  cardHead: {flexDirection: 'row', alignItems: 'flex-start', gap: space.s},
  title: {flex: 1},
  pill: {paddingHorizontal: space.s, paddingVertical: 3, borderRadius: radius.pill},
  pillOk: {backgroundColor: 'rgba(31,122,77,0.12)'},
  pillErr: {backgroundColor: 'rgba(179,38,30,0.10)'},
  pillWarn: {backgroundColor: 'rgba(138,90,0,0.12)'},
  meta: {marginTop: space.s},
  note: {marginTop: space.xs, lineHeight: 17},
  footer: {flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2, marginTop: space.m},
  appActions: {flexDirection: 'row', gap: space.s, marginTop: space.m, paddingTop: space.m, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  appAction: {paddingHorizontal: space.m, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.panel2},
});
