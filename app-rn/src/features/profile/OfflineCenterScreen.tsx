import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import type {OutboxItem} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Divider} from '../../ui/Divider';
import {Button} from '../../ui/Button';
import {files} from '../../data/local/files';
import {readOutbox, updateOutbox} from '../../data/local/outbox';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function OfflineCenterScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const [packages, setPackages] = useState<{id: string; bytes: number}[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [usage, setUsage] = useState({files: 0, bytes: 0});

  const load = useCallback(() => {
    void files.listPackages().then(p => setPackages(p.map(x => ({id: x.id, bytes: x.bytes}))));
    void files.storageUsage().then(setUsage);
    void readOutbox().then(setOutbox);
  }, []);
  useFocusEffect(load);

  const pending = outbox.filter(o => o.status === 'pending');
  const failed = outbox.filter(o => o.status === 'failed');
  const empty = !packages.length && !outbox.length;

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          离线内容
        </Text>
        <View style={styles.back} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {empty ? (
          <View style={styles.okBox}>
            <Icon name="check" size={22} color="ok" strokeWidth={2.2} />
            <Text variant="secondary" weight="600" style={styles.okText}>
              一切正常
            </Text>
            <Text variant="caption" color="muted" align="center">
              没有缓存文件，也没有待上传的内容。
            </Text>
          </View>
        ) : null}

        <Section
          title="已缓存表盘"
          value={`${packages.length} 款 · ${mb(usage.bytes)} MB`}
          rows={packages.map(p => ({
            id: p.id,
            label: p.id,
            meta: `${mb(p.bytes)} MB`,
          }))}
        />

        <Section
          title="待上传队列"
          value={`${pending.length} 条`}
          rows={pending.map(p => ({id: p.id, label: p.label, meta: p.kind === 'publish' ? '发布' : '安装'}))}
        />

        <View style={styles.card}>
          <Text variant="caption" weight="600">
            失败记录
          </Text>
          <Text variant="label" color="muted2" style={styles.mb}>
            {failed.length} 条
          </Text>
          {failed.map(f => (
            <View key={f.id} style={styles.failRow}>
              <View style={styles.failMeta}>
                <Text variant="caption">{f.label}</Text>
                <Text variant="label" color="err">
                  {f.reason ?? '原因未知'}
                </Text>
              </View>
              <Button
                label="立即重试"
                variant="secondary"
                size="small"
                onPress={() => {
                  void updateOutbox(f.id, {status: 'pending', reason: undefined}).then(setOutbox);
                }}
              />
            </View>
          ))}
          {!failed.length ? (
            <Text variant="label" color="muted2" style={styles.mb}>
              没有失败记录
            </Text>
          ) : null}
        </View>

        <Divider style={styles.divider} />
        <Text variant="label" color="muted2">
          缓存文件保存在 App 私有目录；待上传队列只是本地记录，本期不联网发送。
        </Text>
      </ScrollView>
    </View>
  );
}

function Section({
  title,
  value,
  rows,
}: {
  title: string;
  value: string;
  rows: {id: string; label: string; meta: string}[];
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text variant="caption" weight="600">
          {title}
        </Text>
        <Text variant="label" color="muted2">
          {value}
        </Text>
      </View>
      {rows.map(r => (
        <View key={r.id} style={styles.row}>
          <Text variant="caption" numberOfLines={1} style={styles.rowLabel}>
            {r.label}
          </Text>
          <Text variant="label" color="muted2">
            {r.meta}
          </Text>
        </View>
      ))}
      {!rows.length ? (
        <Text variant="label" color="muted2">
          空
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m},
  okBox: {
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.xl,
    gap: space.xs,
  },
  okText: {marginTop: space.xs},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  cardHead: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: space.s},
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowLabel: {flex: 1, marginRight: space.m},
  failRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  failMeta: {flex: 1},
  mb: {marginBottom: space.xs},
  divider: {marginVertical: space.s},
});
