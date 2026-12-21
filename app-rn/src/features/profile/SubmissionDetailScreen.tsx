import React from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useRoute, type RouteProp} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {PageHeader} from '../../ui/PageHeader';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Icon} from '../../ui/Icon';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Params = RootStackParamList['SubmissionDetail'];

const STATUS_LABEL: Record<string, string> = {
  pending: '审核中',
  approved: '已通过',
  imported: '已上架',
  rejected: '已退回',
  deleted: '已删除',
};

const statusTone = (status: string): 'ok' | 'err' | 'warn' | 'muted' => {
  if (status === 'approved' || status === 'imported') return 'ok';
  if (status === 'rejected' || status === 'deleted') return 'err';
  if (status === 'pending') return 'warn';
  return 'muted';
};

const fmtDate = (value?: string) => (value ? value.slice(0, 10) : '');

/**
 * 投稿详情（未上架时的落地页）。
 *
 * 2026-12-14（站长）：「我的投稿里，已上架的可以点进去看；没上架的点开也要有一个页面，
 * 只是上面会显示还未通过。」以前 `designKey` 为空时卡片直接不可点 —— 点了没反应。
 */
export function SubmissionDetailScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const route = useRoute<RouteProp<RootStackParamList, 'SubmissionDetail'>>();
  const p: Params = route.params || {};
  const status = String(p.status || '');
  const tone = statusTone(status);
  const label = STATUS_LABEL[status] || status || '未知';
  const passed = status === 'approved' || status === 'imported';

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="投稿详情" onBack={() => nav.goBack()} />
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <View style={styles.head}>
            <Text variant="title" weight="800" numberOfLines={2} style={styles.title}>
              {p.title || '未命名投稿'}
            </Text>
            <View
              style={[
                styles.pill,
                tone === 'ok' ? styles.pillOk : tone === 'err' ? styles.pillErr : tone === 'warn' ? styles.pillWarn : styles.pillMuted,
              ]}>
              <Text variant="label" weight="700" color={tone === 'ok' ? 'ok' : tone === 'err' ? 'err' : tone === 'warn' ? 'warn' : 'muted'}>
                {label}
              </Text>
            </View>
          </View>

          <Text variant="label" color="muted2" style={styles.meta}>
            {fmtDate(p.createdAt)}
            {p.bytes ? ` · ${Math.max(1, Math.round(p.bytes / 1024))} KB` : ''}
            {p.sourceKind ? ` · ${p.sourceKind === 'app' ? 'APP投稿' : p.sourceKind}` : ''}
          </Text>
        </View>

        <View style={[styles.card, styles.stateCard]}>
          <Icon name={passed ? 'check' : status === 'rejected' ? 'info' : 'clock'} size={20} color={passed ? 'ok' : status === 'rejected' ? 'err' : 'warn'} />
          <Text variant="secondary" weight="700" style={styles.stateTitle}>
            {passed ? '已经通过审核' : status === 'rejected' ? '还未通过：这次被退回了' : '还未通过：正在审核'}
          </Text>
          <Text variant="caption" color="muted" style={styles.stateBody}>
            {passed
              ? '作品已经通过审核。已上架的作品可以在市场里打开；如果市场还没出现，稍等一会儿或下拉刷新。'
              : status === 'rejected'
              ? '审核没有通过，按下面的说明修改后可以重新提交。'
              : '审核通过后会出现在网页和 App 的市场里；通过前你可以在「我的表盘」里把这份草稿装到自己手表。'}
          </Text>
          {p.reviewNote ? (
            <View style={styles.note}>
              <Text variant="label" weight="600" color={status === 'rejected' ? 'err' : 'muted'}>
                {status === 'rejected' ? '退回原因' : '审核备注'}
              </Text>
              <Text variant="caption" color={status === 'rejected' ? 'err' : 'muted'} style={styles.noteBody}>
                {p.reviewNote}
              </Text>
            </View>
          ) : null}
        </View>

        <Text variant="label" color="muted2" align="center" style={styles.foot}>
          投稿审核由站长人工处理；重复提交不会加快审核。
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  body: {padding: space.screenPadding, gap: space.m, paddingBottom: 48},
  card: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  head: {flexDirection: 'row', alignItems: 'flex-start', gap: space.s},
  title: {flex: 1},
  pill: {paddingHorizontal: space.s, paddingVertical: 3, borderRadius: radius.pill},
  pillOk: {backgroundColor: 'rgba(31,122,77,0.12)'},
  pillErr: {backgroundColor: 'rgba(179,38,30,0.10)'},
  pillWarn: {backgroundColor: 'rgba(138,90,0,0.12)'},
  pillMuted: {backgroundColor: colors.panel2},
  meta: {marginTop: space.s},
  stateCard: {gap: space.s},
  stateTitle: {marginTop: 2},
  stateBody: {lineHeight: 19},
  note: {marginTop: space.s, paddingTop: space.s, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line},
  noteBody: {marginTop: 4, lineHeight: 19},
  foot: {marginTop: space.m},
});
