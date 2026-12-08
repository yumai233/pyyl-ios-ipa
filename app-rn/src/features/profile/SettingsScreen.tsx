import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Linking, ScrollView, StyleSheet, View} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {Slider} from '../../ui/Slider';
import {Divider} from '../../ui/Divider';
import {kv} from '../../data/local/kv';
import {getMotionLevel, setMotionLevel, type MotionLevel} from '../../design/motion';
import {Chip} from '../../ui/Chip';
import {files} from '../../data/local/files';
import {clearCache} from '../../data/local/cache';
import type {RootStackParamList} from '../../app/navigation/types';
import {API_BASE} from '../../data/remote/RemoteMarketRepository';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const LIMIT_KEY = 'settings:cacheLimitMb';
const MOTION_KEY = 'settings:motionLevel';

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function SettingsScreen({version}: {version: string}) {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const [limit, setLimit] = useState(300);
  const [usage, setUsage] = useState({files: 0, bytes: 0});
  const [motionLevel, setLevel] = useState<MotionLevel>(getMotionLevel());
  const [latest, setLatest] = useState<{version: string; versionCode: number; size: number; sha256: string} | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void kv.get<number>(LIMIT_KEY).then(v => {
      if (typeof v === 'number') setLimit(v);
    });
    void kv.get<MotionLevel>(MOTION_KEY).then(v => {
      if (v === 'standard' || v === 'minimal' || v === 'off') {
        setMotionLevel(v);
        setLevel(v);
      }
    });
    void files.storageUsage().then(setUsage);
  }, []);

  const mb = (usage.bytes / (1024 * 1024)).toFixed(1);

  const confirmClear = useCallback(() => {
    Alert.alert('清空缓存', `会释放约 ${mb} MB，已下载的表盘文件也会被删除。`, [
      {text: '取消', style: 'cancel'},
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await files.clearPackages();
            await clearCache();
            setUsage({files: 0, bytes: 0});
          })();
        },
      },
    ]);
  }, [mb]);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()} accessibilityLabel="返回" scaleTo={0.9} style={styles.back}>
          <Icon name="back" size={20} color="text" />
        </Pressable>
        <Text variant="headline" weight="700">
          设置
        </Text>
        <View style={styles.back} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            主题
          </Text>
          <View style={styles.themeRow}>
            <View style={[styles.swatch, {backgroundColor: colors.bg}]} />
            <View style={styles.themeMeta}>
              <Text variant="secondary">暖象牙</Text>
              <Text variant="label" color="muted2">
                与网页端唯一可达主题一致
              </Text>
            </View>
            <Icon name="check" size={18} color="accent" strokeWidth={2.2} />
          </View>
          <Divider style={styles.divider} />
          <View style={styles.themeRowDisabled}>
            <Text variant="caption" color="muted2">
              深色 / 跟随系统
            </Text>
            <Text variant="label" color="muted2">
              即将支持
            </Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            动效
          </Text>
          <View style={styles.motionRow}>
            {(
              [
                ['standard', '标准'],
                ['minimal', '轻量'],
                ['off', '关闭'],
              ] as [MotionLevel, string][]
            ).map(([value, label]) => (
              <Chip
                key={value}
                label={label}
                selected={motionLevel === value}
                onPress={() => {
                  setMotionLevel(value);
                  setLevel(value);
                  void kv.set(MOTION_KEY, value);
                }}
              />
            ))}
          </View>
          <Text variant="label" color="muted2" style={styles.note}>
            与网页同一套：切页 180ms 横移 18px、卡片进场 260ms、按钮按压 0.965。
          </Text>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            离线缓存上限
          </Text>
          <View style={styles.sliderRow}>
            <Slider
              value={limit}
              min={100}
              max={1000}
              step={50}
              onLive={setLimit}
              onCommit={v => {
                setLimit(v);
                void kv.set(LIMIT_KEY, v);
              }}
              accessibilityLabel="离线缓存上限"
            />
            <Text variant="caption" color="muted" style={styles.limit}>
              {limit} MB
            </Text>
          </View>
          <Text variant="label" color="muted2">
            当前已用 {mb} MB / {usage.files} 个文件。上限只做展示与后续清理策略，本期不自动删。
          </Text>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            存储
          </Text>
          <Button label={`清空缓存（释放约 ${mb} MB）`} variant="danger" onPress={confirmClear} full />
          <View style={styles.gap} />
          <Button
            label="重新进入「连接手表」引导"
            variant="secondary"
            onPress={() =>
              Alert.alert('重新配对', '下次启动 App 会重新进入连接手表的引导页。', [
                {text: '取消', style: 'cancel'},
                {
                  text: '确定',
                  onPress: () => {
                    void kv.set('onboarding:done', false);
                  },
                },
              ])
            }
            full
          />
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            版本更新
          </Text>
          <Row label="当前版本" value={version} />
          {latest ? (
            <Row label="云端最新" value={`v${latest.version}（${latest.versionCode}）`} />
          ) : null}
          {latest && latest.version !== version ? (
            <Text variant="caption" color="accent" style={styles.note}>
              有新版本可用，直接下载覆盖安装，不会丢数据。
            </Text>
          ) : null}
          <View style={styles.gap} />
          <Button
            label={checking ? '正在检查…' : '检查更新'}
            variant="secondary"
            loading={checking}
            full
            onPress={() => {
              setChecking(true);
              void (async () => {
                try {
                  const res = await fetch(`${API_BASE}/api/public/app/latest`, {headers: {Accept: 'application/json'}});
                  const body = await res.json();
                  if (!res.ok || body?.ok !== true) throw new Error(String(body?.message || `HTTP ${res.status}`));
                  setLatest({
                    version: String(body.version || ''),
                    versionCode: Number(body.versionCode) || 0,
                    size: Number(body.size) || 0,
                    sha256: String(body.sha256 || ''),
                  });
                  Alert.alert(
                    '检查完成',
                    body.version === version
                      ? `已经是最新版 v${body.version}。`
                      : `云端最新 v${body.version}（versionCode ${body.versionCode}），可以下载覆盖安装。`,
                  );
                } catch (e) {
                  Alert.alert('检查失败', e instanceof Error ? e.message : String(e));
                } finally {
                  setChecking(false);
                }
              })();
            }}
          />
          <View style={styles.gap} />
          <Button
            label="打开下载页"
            full
            onPress={() => {
              void Linking.openURL(`${API_BASE}/download`);
            }}
          />
          <Text variant="label" color="muted2" style={styles.note}>
            固定下载地址：{API_BASE}/download/latest.apk
          </Text>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            关于
          </Text>
          <Row label="版本" value={version} />
          <Row label="构建时间" value="内置" />
          <Row label="包名" value="club.pyyl.watchface" />
          <Pressable onPress={() => nav.navigate('Diagnostics')} scaleTo={0.98} style={styles.linkRow}>
            <Text variant="caption" color="accent">
              诊断日志
            </Text>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Text variant="label" color="muted2" style={styles.note}>
            账号信息只保存在这台手机上。
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

function Row({label, value}: {label: string; value: string}) {
  return (
    <View style={styles.row}>
      <Text variant="caption" color="muted">
        {label}
      </Text>
      <Text variant="caption">{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  header: {height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.l},
  back: {width: 36, height: 36, alignItems: 'center', justifyContent: 'center'},
  body: {padding: space.screenPadding, gap: space.m},
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l},
  cardTitle: {marginBottom: space.m},
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.s,
  },
  themeRow: {flexDirection: 'row', alignItems: 'center'},
  themeRowDisabled: {flexDirection: 'row', justifyContent: 'space-between', opacity: 0.7},
  swatch: {width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: colors.line2},
  themeMeta: {flex: 1, marginLeft: space.m},
  divider: {marginVertical: space.m},
  motionRow: {flexDirection: 'row', gap: space.s, marginBottom: space.s},
  sliderRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  limit: {width: 66, textAlign: 'right'},
  gap: {height: 12},
  row: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.s},
  note: {marginTop: space.s},
});
