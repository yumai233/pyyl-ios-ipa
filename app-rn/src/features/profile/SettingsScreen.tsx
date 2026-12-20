import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Clipboard, Image, Modal, ScrollView, StyleSheet, Switch, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {Slider} from '../../ui/Slider';
import {useToast} from '../../ui/Toast';
import {kv} from '../../data/local/kv';
import {files} from '../../data/local/files';
import {clearCache} from '../../data/local/cache';
import {clearLibrary} from '../../data/local/library';
import type {RootStackParamList} from '../../app/navigation/types';
import {bleSession} from '../../ble/session';
import {auth, COROS_LOGIN_REGIONS, type CorosAccountSummary} from '../../ble/auth';
import {OnboardingScreen} from '../onboarding/OnboardingScreen';
import {DEFAULT_FOLLOW_CONFIG, openFollowTarget, type FollowTargetId} from '../../app/follow-links';
import {getWechatOaQr, setWechatOaQr} from '../../app/wechat-oa';
import {enforceCacheLimit, getCacheLimitMb} from '../../data/local/cachePolicy';
import {corosUserStatus} from '../../data/remote/corosAccount';
import {CorosLoginModal} from '../editor-pro/ui/CorosLoginModal';
import {photoDataUrl} from '../editor/panels/photoData';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const LIMIT_KEY = 'settings:cacheLimitMb';
const DEV_KEY = 'settings:developerMode';

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function SettingsScreen({version}: {version: string}) {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const [limit, setLimit] = useState(300);
  const [usage, setUsage] = useState({files: 0, bytes: 0});
  const [devMode, setDevMode] = useState(false);
  const [wechatQr, setWechatQr] = useState<string | null>(null);
  const [corosBound, setCorosBound] = useState<boolean | null>(null);
  const [corosSummary, setCorosSummary] = useState<CorosAccountSummary | null>(null);
  const [corosBusy, setCorosBusy] = useState(false);
  const [corosOpen, setCorosOpen] = useState(false);
  const [guide, setGuide] = useState(false);

  useEffect(() => {
    void kv.get<boolean>(DEV_KEY).then(v => setDevMode(v === true));
  }, []);

  useEffect(() => {
    void getCacheLimitMb().then(setLimit);
    void files.storageUsage().then(setUsage);
  }, []);

  const mb = (usage.bytes / (1024 * 1024)).toFixed(1);
  /* 2026-12-16（FX-2330）：按钮写着「复制公众号名」就真的写进剪贴板，不再只打开系统分享面板。 */
  const copyWechatName = useCallback(() => {
    Clipboard.setString(DEFAULT_FOLLOW_CONFIG.wechatName);
    toast.show(`已复制公众号名「${DEFAULT_FOLLOW_CONFIG.wechatName}」`, 'ok');
  }, [toast]);

  useEffect(() => {
    void getWechatOaQr().then(setWechatQr);
  }, []);

  /* 高驰账号状态：本机密钥（离线可用）+ 云端会话（官方目录同步）分开显示。 */
  useEffect(() => {
    let alive = true;
    void (async () => {
      await auth.restore().catch(() => false);
      const local = auth.getSummary();
      if (!alive) return;
      setCorosSummary(local);
      const status = await corosUserStatus().catch(() => null);
      if (!alive) return;
      setCorosBound(Boolean(status?.loggedIn));
      /* 被挤下线：服务器明确说这个用户的云端会话不在了，只丢云端会话；手表密钥仍保留。 */
      if (status?.ok && !status.loggedIn && local.hasSession) {
        await auth.dropCloudSession().catch(() => {});
        if (alive) setCorosSummary(auth.getSummary());
      }
    })();
    return () => {
      alive = false;
    };
  }, [corosOpen]);

  const refreshCoros = useCallback(async () => {
    await auth.restore().catch(() => false);
    setCorosSummary(auth.getSummary());
    const status = await corosUserStatus().catch(() => null);
    setCorosBound(Boolean(status?.loggedIn));
  }, []);

  const confirmLogoutCoros = useCallback(() => {
    Alert.alert(
      '退出高驰账号',
      '只退出云端会话；本机保存的手表认证密钥会保留，仍可蓝牙连接手表、读槽位和装表盘。之后要同步官方目录时再重新登录即可。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '退出云端会话',
          style: 'destructive',
          onPress: () => {
            setCorosBusy(true);
            void auth.logout().catch(() => {}).finally(async () => {
              await refreshCoros();
              setCorosBusy(false);
            });
          },
        },
      ],
    );
  }, [refreshCoros]);

  const confirmForgetWatchKey = useCallback(() => {
    Alert.alert(
      '移除手表密钥',
      '会删除本机保存的手表认证密钥（云端会话保留）。移除后蓝牙读槽位 / 装表盘前需要重新登录高驰账号；手表上已有的表盘不受影响。',
      [
        {text: '取消', style: 'cancel'},
        {
          text: '移除密钥',
          style: 'destructive',
          onPress: () => {
            setCorosBusy(true);
            void auth.forgetWatchKey().catch(() => {}).finally(async () => {
              await refreshCoros();
              setCorosBusy(false);
            });
          },
        },
      ],
    );
  }, [refreshCoros]);

  const whenOf = (ms?: number): string => {
    if (!ms || !Number.isFinite(ms)) return '—';
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const regionLabel = COROS_LOGIN_REGIONS.find(r => r.id === corosSummary?.region)?.label || '中国';

  const confirmClear = useCallback(() => {
    Alert.alert('清空缓存', `会释放约 ${mb} MB，已下载的表盘文件也会被删除。`, [
      {text: '取消', style: 'cancel'},
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await files.clearPackages();
            await clearLibrary();
            await clearCache();
            setUsage({files: 0, bytes: 0});
          })();
        },
      },
    ]);
  }, [mb]);

  /* 2026-12-15（站长）：设置页文案写着“开发者模式可以导入公众号二维码”，
     但这里一直没有那颗按钮（setWechatOaQr / 相册选择都没接），二维码永远导不进来。
     现在补上：选一张图 → 存本机 data URI → 设置页立即显示。 */
  const importWechatQr = useCallback(async () => {
    try {
      const result = await launchImageLibrary({
        mediaType: 'photo',
        selectionLimit: 1,
        maxWidth: 1200,
        maxHeight: 1200,
        quality: 0.9,
      });
      if (result.didCancel) return;
      const asset = result.assets?.[0];
      const dataUrl = await photoDataUrl(asset);
      if (!dataUrl) throw new Error('没有读到图片内容');
      await setWechatOaQr(dataUrl);
      setWechatQr(dataUrl);
      Alert.alert('已保存', '公众号二维码已保存在这台手机上，设置页会直接显示。');
    } catch (error) {
      Alert.alert('导入失败', String((error as Error)?.message || error || '请重试'));
    }
  }, []);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="设置" onBack={() => nav.goBack()} />

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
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
                void enforceCacheLimit(v).then(result => {
                  void files.storageUsage().then(setUsage);
                  if (result.removed.length) {
                    Alert.alert('已按上限清理缓存', `删除了 ${result.removed.length} 款最旧的缓存表盘（保留刚安装的那款）。`);
                  }
                });
              }}
              accessibilityLabel="离线缓存上限"
            />
            <Text variant="caption" color="muted" style={styles.limit}>
              {limit} MB
            </Text>
          </View>
          <Text variant="label" color="muted2">
            当前已用 {mb} MB / {usage.files} 个文件。超过上限会自动删最旧的缓存；刚安装/刚下载的那款保留。
          </Text>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            存储
          </Text>
          <Button label={`清空缓存（释放约 ${mb} MB）`} variant="danger" onPress={confirmClear} full />
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            关注我们
          </Text>
          <Text variant="label" color="muted2" style={styles.note}>
            {DEFAULT_FOLLOW_CONFIG.wechatName} · 微信扫一扫，关注公众号
          </Text>
          {wechatQr ? (
            <Image source={{uri: wechatQr}} style={styles.qrImage} resizeMode="contain" />
          ) : (
            <Text variant="label" color="muted2" style={styles.note}>
              二维码未导入：开发者模式里可以「导入公众号二维码」；也可以在微信搜「{DEFAULT_FOLLOW_CONFIG.wechatName}」。
            </Text>
          )}
          <View style={styles.followRow}>
            <Button label="打开微信" variant="secondary" onPress={() => void openFollowTarget('wechat', DEFAULT_FOLLOW_CONFIG)} />
            <Button
              label="复制公众号名"
              variant="ghost"
              onPress={copyWechatName}
            />
          </View>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            账号与设备
          </Text>
          <View style={styles.corosHead}>
            <View style={styles.corosHeadMeta}>
              <Text variant="secondary" weight="600">高驰账号</Text>
              <Text variant="label" color="muted2">
                {corosSummary?.accountEmail || (corosSummary?.accountIdTail ? `账号 •••• ${corosSummary.accountIdTail}` : '未登录')}
              </Text>
            </View>
            <Button
              label={corosSummary?.hasWatchKey || corosSummary?.hasSession ? '重新登录 / 切换账号' : '登录高驰'}
              size="small"
              onPress={() => setCorosOpen(true)}
            />
          </View>

          <View style={styles.corosRows}>
            <View style={styles.corosRow}>
              <Text variant="label" color="muted2">云端会话</Text>
              <Text variant="label" weight="600" color={corosSummary?.hasSession ? 'ok' : 'muted2'}>
                {corosSummary?.hasSession
                  ? `已登录 · ${regionLabel}区 · ${whenOf(corosSummary.sessionSavedAt)}`
                  : '未登录 / 已被挤下线（不影响蓝牙直连手表）'}
              </Text>
            </View>
            <View style={styles.corosRow}>
              <Text variant="label" color="muted2">手表认证密钥</Text>
              <Text variant="label" weight="600" color={corosSummary?.hasWatchKey ? 'ok' : 'warn'}>
                {corosSummary?.hasWatchKey
                  ? `已保存 · 密钥 ID ${corosSummary.keyId || '—'} · ${whenOf(corosSummary.savedAt)}`
                  : '未保存（读槽位 / 装表盘前需要登录高驰）'}
              </Text>
            </View>
            {corosSummary?.hasWatchKey ? (
              <View style={styles.corosRow}>
                <Text variant="label" color="muted2">上次认证</Text>
                <Text variant="label" weight="600">
                  {corosSummary.lastUsed ? `${corosSummary.lastUsed.watch} · ${whenOf(corosSummary.lastUsed.at)}` : '还没有用它连过手表'}
                </Text>
              </View>
            ) : null}
            {corosSummary?.issuedAt ? (
              <View style={styles.corosRow}>
                <Text variant="label" color="muted2">密钥签发</Text>
                <Text variant="label" color="muted2">{whenOf(corosSummary.issuedAt)}</Text>
              </View>
            ) : null}
          </View>

          {corosSummary?.problem ? (
            <View style={styles.corosWarn}>
              <Text variant="label" weight="700" color="warn">
                {corosSummary.problem.result === 'mismatch'
                  ? `手表里保存的是另一把密钥（手表 ${corosSummary.problem.watchKeyId || '—'}，本机 ${corosSummary.keyId || '—'}）。请重新登录这只表绑定的高驰账号获取当前密钥。`
                  : '手表没有接受这把密钥。请先用 COROS App 连接一次手表，再回来重新登录高驰账号。'}
              </Text>
              <Text variant="label" color="muted2">
                {corosSummary.problem.watch} · {whenOf(corosSummary.problem.at)}
              </Text>
            </View>
          ) : corosSummary?.hasWatchKey ? (
            <Text variant="label" color="muted2" style={styles.note}>
              手表密钥保存在本机，不会过期；在 COROS App 里重新配对或重置手表后，需要重新登录获取新密钥。退出高驰账号不会删它。
            </Text>
          ) : null}

          <View style={styles.corosActions}>
            {corosSummary?.hasSession ? (
              <Button
                label="退出高驰账号（保留密钥）"
                variant="secondary"
                size="small"
                loading={corosBusy}
                disabled={corosBusy}
                onPress={confirmLogoutCoros}
              />
            ) : null}
            {corosSummary?.hasWatchKey ? (
              <Button
                label="移除手表密钥"
                variant="danger"
                size="small"
                loading={corosBusy}
                disabled={corosBusy}
                onPress={confirmForgetWatchKey}
              />
            ) : null}
          </View>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            关于
          </Text>
          <Row label="应用" value="引力表盘" />
          <Row label="版本" value={version} />
          <Text variant="label" color="muted2" style={styles.note}>
            与网页端同一账号、同一套表盘。
          </Text>
          <View style={styles.gap} />
          <View style={styles.themeRow}>
            <View style={styles.themeMeta}>
              <Text variant="secondary">开发者模式</Text>
              <Text variant="label" color="muted2">
                打开后可重走一次蓝牙引导
              </Text>
            </View>
            <Switch
              trackColor={{false: colors.sandDeep, true: colors.accent}}
              thumbColor={colors.surface}
              value={devMode}
              onValueChange={v => {
                setDevMode(v);
                void kv.set(DEV_KEY, v);
              }}
            />
          </View>
          {devMode ? (
            <>
              <Pressable
                onPress={() => {
                  const options: {id: FollowTargetId; label: string}[] = [
                    {id: 'wechat', label: '打开微信' },
                    {id: 'wechat-oa', label: '微信公众号（引导关注）'},
                    {id: 'douyin', label: '抖音主页' },
                  ];
                  const copyName = {
                    text: '复制公众号名称',
                    onPress: () => {
                      copyWechatName();
                    },
                  };
                  Alert.alert(
                    '测试关注跳转',
                    '选择一个目标：会按 App 深链 → 通用 scheme → 网页 依次尝试，并显示每一步能不能打开。',
                    [
                      copyName,
                      ...options.map(option => ({
                        text: option.label,
                        onPress: () => {
                          void openFollowTarget(option.id, DEFAULT_FOLLOW_CONFIG).then(result => {
                            const lines = result.attempts
                              .map(item => `${item.opened ? '✅' : item.canOpen ? '⚠️' : '❌'} ${item.url}`)
                              .join('\n');
                            Alert.alert(result.ok ? '已跳转' : '没有跳转成功', `${lines}\n\n${result.hint}`);
                          });
                        },
                      })),
                      {text: '取消', style: 'cancel'},
                    ],
                  );
                }}
                scaleTo={0.98}
                style={styles.themeRow}>
                <View style={styles.themeMeta}>
                  <Text variant="secondary" weight="600">
                    测试关注跳转
                  </Text>
                  <Text variant="label" color="muted2">
                    微信 / 公众号 / 抖音：看能不能打开，不能打开会给出降级原因
                  </Text>
                </View>
                <Icon name="chevronRight" size={18} color="muted2" />
              </Pressable>

              <Pressable
                onPress={() => {
                  void bleSession.disconnect().catch(() => {});
                  setGuide(true);
                }}
                scaleTo={0.98}
                style={styles.themeRow}>
                <View style={styles.themeMeta}>
                  <Text variant="secondary" weight="600">
                    重走蓝牙引导
                  </Text>
                  <Text variant="label" color="muted2">
                    断开当前手表并重新扫描，用来验收引导流程
                  </Text>
                </View>
                <Icon name="chevronRight" size={18} color="muted2" />
              </Pressable>

              <Pressable
                onPress={() => void importWechatQr()}
                scaleTo={0.98}
                style={styles.themeRow}
                accessibilityRole="button"
                accessibilityLabel="导入公众号二维码">
                <View style={styles.themeMeta}>
                  <Text variant="secondary" weight="600">
                    导入公众号二维码
                  </Text>
                  <Text variant="label" color="muted2">
                    从相册选一张二维码，只保存在这台手机上
                  </Text>
                </View>
                <Icon name="chevronRight" size={18} color="muted2" />
              </Pressable>
            </>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            诊断
          </Text>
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

      <CorosLoginModal
        visible={corosOpen}
        onClose={() => setCorosOpen(false)}
        onBound={() => {
          setCorosBound(true);
          void refreshCoros();
        }}
      />

      <Modal visible={guide} animationType="slide" onRequestClose={() => setGuide(false)} statusBarTranslucent>
        <OnboardingScreen onDone={() => setGuide(false)} />
      </Modal>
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
  card: {backgroundColor: colors.panel, borderRadius: radius.lg, padding: space.l, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  cardTitle: {marginBottom: space.m},
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.s,
  },
  themeRow: {flexDirection: 'row', alignItems: 'center'},
  themeMeta: {flex: 1, marginLeft: space.m},
  qrImage: {width: 180, height: 180, alignSelf: 'center', marginVertical: space.m, borderRadius: radius.md, backgroundColor: colors.panel},
  followRow: {flexDirection: 'row', gap: space.s, marginTop: space.s},
  devRow: {paddingVertical: space.s, gap: 2},
  motionRow: {flexDirection: 'row', gap: space.s, marginBottom: space.s},
  sliderRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  limit: {width: 66, textAlign: 'right'},
  gap: {height: 12},
  row: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.s},
  note: {marginTop: space.s},
  corosHead: {flexDirection: 'row', alignItems: 'center', gap: space.m},
  corosHeadMeta: {flex: 1, marginLeft: space.m, minWidth: 0},
  corosRows: {marginTop: space.m, gap: space.s},
  corosRow: {gap: 2},
  corosWarn: {
    marginTop: space.m,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.warn,
    gap: 2,
  },
  corosActions: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m},
});
