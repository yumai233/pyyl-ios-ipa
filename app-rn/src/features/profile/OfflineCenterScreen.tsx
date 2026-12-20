import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Alert, ScrollView, StyleSheet, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import type {OutboxItem} from '../../domain/types';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Divider} from '../../ui/Divider';
import {Button} from '../../ui/Button';
import {Cover} from '../../ui/Cover';
import {files} from '../../data/local/files';
import {clearLibrary, readLibrary, realPackageName, rememberPackage} from '../../data/local/library';
import {clearCache} from '../../data/local/cache';
import {listDrafts} from '../../data/local/drafts';
import {readOutbox} from '../../data/local/outbox';
import {retryOutboxItem, retryPendingOutbox} from '../../data/local/outboxRunner';
import {enforceCacheLimit} from '../../data/local/cachePolicy';
import {useDataSource} from '../../app/providers/DataSourceProvider';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
const safeId = (id: string) => String(id || '').replace(/[^a-zA-Z0-9._-]/g, '_');

type CachedFace = {
  id: string;
  bytes: number;
  name: string;
  coverUrl?: string;
  /** 目录里查到了（能点进详情）；查不到就是纯本地包。 */
  resolved: boolean;
};

import {useSafeAreaInsets} from 'react-native-safe-area-context';

/**
 * 离线内容（原「我的下载」，2026-12-14 站长统一叫法）。
 *
 * 「已缓存表盘」以前只显示作品 id —— 现在读 `library.ts` 的索引拿名字/封面；
 * 老版本装过的包没有索引时，用目录接口补一次（离线就退回「本地表盘」占位，不白屏）。
 */
export function OfflineCenterScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const {repo} = useDataSource();
  const [faces, setFaces] = useState<CachedFace[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [usage, setUsage] = useState({files: 0, bytes: 0});
  const [retrying, setRetrying] = useState(false);
  const [notice, setNotice] = useState('');
  const retryingRef = useRef(false);

  const load = useCallback(() => {
    void (async () => {
      await enforceCacheLimit().catch(() => {});
      const packs = await files.listPackages();
      const library = await readLibrary();
      /* 草稿索引也是本机真源：简易/完整编辑器的草稿名字写在这里，缓存包 id 常常就是草稿 id。 */
      const drafts = await listDrafts().catch(() => []);
      const known = new Map<string, {name?: string; coverUrl?: string}>();
      for (const e of library) {
        known.set(e.id, {name: realPackageName(e.name), coverUrl: e.coverUrl});
        known.set(safeId(e.id), {name: realPackageName(e.name), coverUrl: e.coverUrl});
      }
      for (const d of drafts) {
        const prev = known.get(d.id) || known.get(safeId(d.id));
        const name = realPackageName(d.name) || prev?.name || '';
        const coverUri = (d as {coverUri?: string}).coverUri || prev?.coverUrl;
        known.set(d.id, {name, coverUrl: coverUri});
        known.set(safeId(d.id), {name, coverUrl: coverUri});
      }
      /* 老缓存没有索引：**一次**取整份目录来补名字/封面（逐条 getDesign 会并发拉多次整表）。 */
      let catalog = new Map<string, {name?: string; coverUrl?: string}>();
      if (packs.some(p => !known.get(p.id)?.name && !known.get(safeId(p.id))?.name)) {
        const list = await repo.listDesigns({offset: 0, limit: 500}).catch(() => null);
        catalog = new Map(
          (list?.items ?? []).flatMap(d => {
            const hit = {name: realPackageName(d.name), coverUrl: d.coverUrl};
            const out: [string, typeof hit][] = [[d.id, hit], [safeId(d.id), hit]];
            if (d.key) out.push([d.key, hit], [safeId(d.key), hit]);
            return out;
          }),
        );
      }
      const rows = packs.map(p => {
        const meta = known.get(p.id) || known.get(safeId(p.id));
        const hit = catalog.get(p.id) || catalog.get(safeId(p.id));
        const name = realPackageName(meta?.name) || realPackageName(hit?.name);
        const coverUrl = meta?.coverUrl || hit?.coverUrl;
        /* 补到真名字就回写索引：下次断开目录也能显示，不再退回占位名。 */
        if (name) void rememberPackage({id: p.id, name, coverUrl}).catch(() => {});
        return {
          id: p.id,
          bytes: p.bytes,
          name: name || `表盘 ${p.id.slice(-6).toUpperCase()}`,
          coverUrl,
          resolved: Boolean(name),
        };
      });
      setFaces(rows);
      void files.storageUsage().then(setUsage);
    })();
    void readOutbox().then(setOutbox);
  }, [repo]);
  useFocusEffect(load);

  /* 离线内容清空 = 删除已缓存 BIN、索引和缓存（草稿、待上传队列保留）。 */
  const confirmClear = useCallback(() => {
    if (!faces.length) return;
    Alert.alert(
      '清空离线内容',
      `会删除 ${faces.length} 款已缓存表盘（约 ${mb(usage.bytes)} MB）。草稿和待上传队列不会被删除。`,
      [
        {text: '取消', style: 'cancel'},
        {
          text: '清空',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              await files.clearPackages().catch(() => {});
              await clearLibrary().catch(() => {});
              await clearCache().catch(() => {});
              setFaces([]);
              setUsage({files: 0, bytes: 0});
              setNotice('已清空离线内容');
            })();
          },
        },
      ],
    );
  }, [faces.length, usage.bytes]);

  /* 进入页面 / 回到前台时自动重试 pending；失败会写成 failed 并带原因，不会无限循环。 */
  useEffect(() => {
    if (retryingRef.current) return;
    if (!outbox.some(item => item.status === 'pending')) return;
    retryingRef.current = true;
    setRetrying(true);
    setNotice('正在重试待上传…');
    void retryPendingOutbox().finally(async () => {
      const list = await readOutbox();
      setOutbox(list);
      setUsage(await files.storageUsage());
      retryingRef.current = false;
      setRetrying(false);
      setNotice('');
    });
  }, [outbox]);

  const retryOne = useCallback(async (item: OutboxItem) => {
    setNotice(`正在重试「${item.label}」…`);
    const result = await retryOutboxItem(item);
    const list = await readOutbox();
    setOutbox(list);
    setUsage(await files.storageUsage());
    setNotice(result.message);
  }, []);

  const pending = outbox.filter(o => o.status === 'pending');
  const failed = outbox.filter(o => o.status === 'failed');
  const empty = !faces.length && !outbox.length;

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="离线内容" onBack={() => nav.goBack()} />

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {notice ? (
          <View style={styles.noticeBox}>
            <Text variant="label" color="muted">{notice}</Text>
          </View>
        ) : null}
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

        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Text variant="caption" weight="600">
              已缓存表盘
            </Text>
            <Text variant="label" color="muted2">
              {faces.length} 款 · {mb(usage.bytes)} MB
            </Text>
          </View>
          {faces.map(f => (
            <Pressable
              key={f.id}
              disabled={!f.resolved}
              onPress={() => {
                if (f.resolved) nav.navigate('Detail', {designId: f.id});
              }}
              scaleTo={0.99}
              accessibilityLabel={`${f.name}，${mb(f.bytes)} MB`}
              style={styles.faceRow}>
              <Cover coverUrl={f.coverUrl} seed={f.id} size={44} />
              <View style={styles.faceMeta}>
                <Text variant="caption" weight="600" numberOfLines={1}>
                  {f.name}
                </Text>
                <Text variant="label" color="muted2">
                  {mb(f.bytes)} MB{f.resolved ? '' : ' · 只在本地'}
                </Text>
              </View>
              {f.resolved ? <Icon name="chevronRight" size={16} color="muted2" /> : null}
            </Pressable>
          ))}
          {!faces.length ? (
            <Text variant="label" color="muted2">
              还没有缓存过表盘。在市场里点「下载并安装」后会出现在这里。
            </Text>
          ) : null}
          {faces.length ? (
            <Button
              label="清空离线内容"
              variant="danger"
              size="small"
              full
              onPress={confirmClear}
              style={styles.clearBtn}
            />
          ) : null}
        </View>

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
                loading={retrying}
                disabled={retrying}
                onPress={() => void retryOne(f)}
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
          缓存文件保存在 App 私有目录；超过设置里的上限会自动清最旧的。待上传队列会在打开本页时自动重试（需已登录引力号），失败记录可点「立即重试」。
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
  body: {padding: space.screenPadding, gap: space.m},
  okBox: {
    alignItems: 'center',
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    padding: space.xl,
    gap: space.xs,
  },
  okText: {marginTop: space.xs},
  noticeBox: {backgroundColor: colors.panel2, borderRadius: radius.md, padding: space.m, marginBottom: space.s},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  cardHead: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: space.s},
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowLabel: {flex: 1, marginRight: space.m},
  faceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  faceMeta: {flex: 1, minWidth: 0},
  failRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  failMeta: {flex: 1},
  mb: {marginBottom: space.xs},
  clearBtn: {marginTop: space.m},
  divider: {marginVertical: space.s},
});
