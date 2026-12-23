import {useFocusEffect} from '@react-navigation/native';
import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Alert, BackHandler, Clipboard, Image, Linking, ScrollView, StyleSheet, Switch, View} from 'react-native';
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
import {OnboardingScreen} from '../onboarding/OnboardingScreen';
import {DEFAULT_FOLLOW_CONFIG, openFollowTarget, type FollowTargetId} from '../../app/follow-links';
import {getWechatOaQr, setWechatOaQr} from '../../app/wechat-oa';
import {enforceCacheLimit, getCacheLimitMb} from '../../data/local/cachePolicy';
import {photoDataUrl} from '../editor/panels/photoData';
import {readShowFullEditor, writeShowFullEditor} from '../../data/local/uiPrefs';
import {readAppIntegrity, identityFromIntegrity, fetchOfficialVersion, type AppIntegrityInfo} from '../../app/appIntegrity';
import {
  OFFICIAL_DOWNLOAD_URL,
  isOfficialHttpsUrl,
  validateOfficialPolicy,
  type PolicyShape,
} from '../../app/updatePolicy';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const LIMIT_KEY = 'settings:cacheLimitMb';
/* FX-2711：完整编辑器默认不对用户开放，只有开发者模式里手动打开「显示完整编辑器」开关才显示。
   开关 key 与读取/写入统一在 data/local/uiPrefs.ts；这里 re-export 给旧测试引用。 */
export {SHOW_FULL_EDITOR_KEY} from '../../data/local/uiPrefs';

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function SettingsScreen({version}: {version: string}) {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const toast = useToast();
  const [limit, setLimit] = useState(300);
  const [usage, setUsage] = useState({files: 0, bytes: 0});
  const [devMode, setDevMode] = useState(false);
  const [devOpen, setDevOpen] = useState(false);
  const [showFullEditor, setShowFullEditor] = useState(false);
  const versionTapsRef = useRef(0);
  const lastVersionTapRef = useRef(0);
  const [wechatQr, setWechatQr] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  const [appInfo, setAppInfo] = useState<AppIntegrityInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<PolicyShape | null>(null);
  const [showLicenses, setShowLicenses] = useState(false);

  /* FX-2709：开发者模式不再持久化 —— 每次进设置都要重新连续点版本号 5 次才出现，
     离开设置页就收回入口（避免旧版本留下的已开启状态一直露在外面）。 */
  useFocusEffect(
    useCallback(() => {
      setDevMode(false);
      setDevOpen(false);
      versionTapsRef.current = 0;
      return () => {
        setDevMode(false);
        versionTapsRef.current = 0;
      };
    }, []),
  );

  useEffect(() => {
    void getCacheLimitMb().then(setLimit);
    void files.storageUsage().then(setUsage);
    void readShowFullEditor().then(setShowFullEditor);
    void readAppIntegrity().then(setAppInfo).catch(() => {});
  }, []);

  /* FX-SECURITY-P1：检查官方更新（HTTPS + 官方域 + 包名/签名身份/SHA-256/防回退校验）。 */
  const checkOfficialUpdate = useCallback(async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const info = (await readAppIntegrity().catch(() => null)) || appInfo;
      if (info) setAppInfo(info);
      const local = identityFromIntegrity(info, {version: version});
      const res = await fetchOfficialVersion(local);
      const checked = validateOfficialPolicy(res.body, local);
      if (res.status !== 200 || !checked.ok) {
        throw new Error(checked.ok ? `HTTP ${res.status}` : `更新信息校验失败（${checked.reason}）`);
      }
      const p = checked.policy;
      setUpdateInfo(p);
      const latest = p.latest;
      if (p.mustUpdate || (latest && latest.versionCode > (local.versionCode || local.buildNumber || 0))) {
        const url = isOfficialHttpsUrl(p.updateUrl) ? p.updateUrl! : OFFICIAL_DOWNLOAD_URL;
        Alert.alert(
          `发现新版本 v${latest?.version || ''}`,
          `${latest?.notes?.slice(0, 4).map(n => `· ${n}`).join('\n') || '请通过官方渠道下载最新版本。'}\n\n官方页面：pyyl.club`,
          [
            {text: '稍后', style: 'cancel'},
            {text: '去官网下载', onPress: () => void Linking.openURL(url)},
          ],
        );
      } else {
        Alert.alert('已是最新版本', `当前版本 v${version} 已是官方最新版。`);
      }
    } catch (e) {
      Alert.alert('检查更新失败', `请确认网络正常后重试；更新只从官方渠道 https://pyyl.club/download 获取。\n${String((e as Error)?.message || e)}`);
    } finally {
      setCheckingUpdate(false);
    }
  }, [appInfo, checkingUpdate, version]);

  const toggleFullEditor = useCallback(
    (next: boolean) => {
      setShowFullEditor(next);
      void writeShowFullEditor(next).catch(() => {});
      toast.show(next ? '已开启完整编辑器入口' : '已隐藏完整编辑器入口', 'ok');
    },
    [toast],
  );

  const mb = (usage.bytes / (1024 * 1024)).toFixed(1);
  /* 2026-12-16（FX-2330）：按钮写着「复制公众号名」就真的写进剪贴板，不再只打开系统分享面板。 */
  const copyWechatName = useCallback(() => {
    Clipboard.setString(DEFAULT_FOLLOW_CONFIG.wechatName);
    toast.show(`已复制公众号名「${DEFAULT_FOLLOW_CONFIG.wechatName}」`, 'ok');
  }, [toast]);

  useEffect(() => {
    void getWechatOaQr().then(setWechatQr);
  }, []);

  /* FX-2695：开发者模式的「重走蓝牙引导」不再用原生 Modal，手机返回键要能回到设置页。 */
  useEffect(() => {
    if (!guide) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setGuide(false);
      return true;
    });
    return () => sub.remove();
  }, [guide]);

  const onVersionTap = useCallback(() => {
    /* FX-SECURITY-P0：正式包不提供隐藏开发者入口，仅开发构建可连点开启。 */
    if (!__DEV__) return;
    const now = Date.now();
    if (now - lastVersionTapRef.current > 1200) versionTapsRef.current = 0;
    lastVersionTapRef.current = now;
    versionTapsRef.current += 1;
    if (versionTapsRef.current >= 5) {
      versionTapsRef.current = 0;
      setDevMode(true);
      toast.show('开发者模式已开启', 'ok');
    }
  }, [toast]);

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

  /* FX-2695：开发者模式与蓝牙引导改成同一页面内切换（不再套原生 Modal）。
     以前 devOpen Modal 关闭与 guide Modal 打开同 tick 切换，且引导页里又开连接 Sheet Modal，
     多个原生 Modal 叠着切换会互相吞掉 / 残留全屏遮罩 → 表现为点「重走蓝牙引导」后整页卡死。 */
  if (guide) {
    return <OnboardingScreen onDone={() => setGuide(false)} />;
  }
  if (devOpen && __DEV__) {
    const rowOptions: {id: FollowTargetId; label: string}[] = [
      {id: 'wechat', label: '打开微信'},
      {id: 'wechat-oa', label: '微信公众号（引导关注）'},
      {id: 'douyin', label: '抖音主页'},
    ];
    return (
      <View style={[styles.root, {paddingTop: insets.top}]}>
        <PageHeader title="开发者模式" onBack={() => setDevOpen(false)} />
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <Text variant="label" color="muted2" style={styles.devTopHint}>
            仅在当前设置页临时可见；离开设置后会重新隐藏。
          </Text>
          <View style={styles.devCard}>
            <View style={styles.devRowItem}>
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  显示完整编辑器
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  默认关闭：关闭时点「开始创作」直接进简易编辑器；打开后才会出现完整编辑器入口
                </Text>
              </View>
              <Switch
                value={showFullEditor}
                onValueChange={toggleFullEditor}
                trackColor={{false: colors.line, true: colors.accent}}
                thumbColor="#FFFFFF"
                accessibilityLabel="显示完整编辑器"
              />
            </View>
            <Pressable
              onPress={() => {
                Alert.alert(
                  '测试关注跳转',
                  '选择一个目标：会按 App 深链 → 通用 scheme → 网页 依次尝试，并显示每一步能不能打开。',
                  [
                    {
                      text: '复制公众号名称',
                      onPress: () => copyWechatName(),
                    },
                    ...rowOptions.map(option => ({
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
              style={styles.devRowItem}
              accessibilityRole="button">
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  测试关注跳转
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  微信 / 公众号 / 抖音：检查能否打开以及降级原因
                </Text>
              </View>
              <Icon name="chevronRight" size={18} color="muted2" />
            </Pressable>

            <Pressable
              onPress={() => {
                void bleSession.disconnect().catch(() => {});
                setDevOpen(false);
                setGuide(true);
              }}
              scaleTo={0.98}
              style={styles.devRowItem}
              accessibilityRole="button">
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  重走蓝牙引导
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  断开当前手表并重新扫描，用来验收引导流程
                </Text>
              </View>
              <Icon name="chevronRight" size={18} color="muted2" />
            </Pressable>

            <Pressable
              onPress={() => void importWechatQr()}
              scaleTo={0.98}
              style={[styles.devRowItem, styles.devRowLast]}
              accessibilityRole="button"
              accessibilityLabel="导入公众号二维码">
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  导入公众号二维码
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  从相册选一张二维码，只保存在这台手机上
                </Text>
              </View>
              <Icon name="chevronRight" size={18} color="muted2" />
            </Pressable>
          </View>
        </ScrollView>
      </View>
    );
  }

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

        <View style={styles.gap} />

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            关于
          </Text>
          <Row label="应用" value="引力表盘" />
          {/* FX-2678：开发者模式不再留开关入口 —— 连点版本号 5 下才出现「开发者模式」入口，点一下进入。 */}
          <Pressable onPress={onVersionTap} scaleTo={0.98} style={styles.row} accessibilityLabel="版本号">
            <Text variant="caption" color="muted">
              版本
            </Text>
            <Text variant="caption">{version}</Text>
          </Pressable>
          {appInfo ? (
            <>
              <Row
                label="包标识"
                value={String(appInfo.packageName || appInfo.bundleId || (appInfo.platform === 'ios' ? 'club.pyyl.watchface' : ''))}
              />
              {appInfo.versionCode != null || appInfo.buildNumber ? (
                <Row
                  label="构建号"
                  value={String(appInfo.platform === 'ios' ? appInfo.buildNumber : appInfo.versionCode)}
                />
              ) : null}
              {appInfo.signingCertSha256 ? (
                <View style={styles.row}>
                  <Text variant="caption" color="muted">
                    签名校验码
                  </Text>
                  <Text variant="label" color="muted2" style={styles.fingerprint} selectable>
                    {String(appInfo.signingCertSha256).toUpperCase().replace(/(.{2})(?=.)/g, '$1:')}
                  </Text>
                </View>
              ) : null}
            </>
          ) : null}
          <Text variant="label" color="muted2" style={styles.note}>
            与网页端同一账号、同一套表盘。
          </Text>

          {/* FX-SECURITY-P1：统一免费声明 + 官方渠道 + 更新检查 + 反馈 + 开源许可。 */}
          <View style={styles.freeBox}>
            <Text variant="secondary" weight="700" style={styles.freeTitle}>
              引力表盘永久免费
            </Text>
            <Text variant="label" color="muted" style={styles.freeLine}>
              官方不收取软件下载费、安装费及基础功能使用费。
            </Text>
            <Text variant="label" color="muted" style={styles.freeLine}>
              请通过官方渠道获取最新版本，谨防非官方修改及第三方收费。
            </Text>
            <Text variant="label" weight="600" color="accent" style={styles.freeLine}>
              官方网站：pyyl.club
            </Text>
          </View>
          <Pressable
            onPress={() => void checkOfficialUpdate()}
            scaleTo={0.98}
            style={styles.linkRow}
            accessibilityRole="button"
            accessibilityLabel="检查更新">
            <Text variant="caption" color="accent">
              {checkingUpdate ? '正在检查更新…' : updateInfo ? '检查更新（官方渠道）' : '检查更新'}
            </Text>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={() => void Linking.openURL(OFFICIAL_DOWNLOAD_URL)}
            scaleTo={0.98}
            style={styles.linkRow}
            accessibilityRole="button"
            accessibilityLabel="官方下载渠道">
            <Text variant="caption" color="accent">
              官方下载渠道：pyyl.club/download
            </Text>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={() => void Linking.openURL('https://pyyl.club/download#report')}
            scaleTo={0.98}
            style={styles.linkRow}
            accessibilityRole="button"
            accessibilityLabel="非官方收费及盗版反馈">
            <Text variant="caption" color="accent">
              非官方收费及盗版反馈
            </Text>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
          <Pressable
            onPress={() => setShowLicenses(v => !v)}
            scaleTo={0.98}
            style={styles.linkRow}
            accessibilityRole="button"
            accessibilityLabel="第三方开源许可证">
            <Text variant="caption" color="accent">
              第三方开源许可证
            </Text>
            <Icon name={showLicenses ? 'chevronDown' : 'chevronRight'} size={16} color="muted2" />
          </Pressable>
          {showLicenses ? (
            <View style={styles.licenseBox}>
              <Text variant="label" color="muted" style={styles.licenseText}>
                引力表盘包含并改编自开源组件：CorosLink（C-LINK）表盘编译 / 渲染 / BIN-ZIP 解析逻辑，以及 React Native、Hermes 等依赖。相关版权与许可归各自作者所有；本项目自有代码、品牌与用户作品版权归各自权利人所有。用户作品保留作者归属与原始版权信息。
              </Text>
            </View>
          ) : null}
          {devMode && __DEV__ ? (
            <>
              <View style={styles.gap} />
              <Pressable
                onPress={() => setDevOpen(true)}
                scaleTo={0.98}
                style={styles.themeRow}
                accessibilityRole="button"
                accessibilityLabel="开发者模式">
                <View style={styles.themeMeta}>
                  <Text variant="secondary" weight="600">
                    开发者模式
                  </Text>
                  <Text variant="label" color="muted2">
                    点击进入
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
  themeRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: space.s},
  themeMeta: {flex: 1, minWidth: 0, gap: 3},
  devTopHint: {lineHeight: 18},
  devCard: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: 'hidden',
  },
  devRowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingHorizontal: space.l,
    paddingVertical: 15,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  devRowLast: {borderBottomWidth: 0},
  devRowMeta: {flex: 1, minWidth: 0, gap: 4},
  devRowTitle: {lineHeight: 20},
  devRowDesc: {lineHeight: 18},
  qrImage: {width: 180, height: 180, alignSelf: 'center', marginVertical: space.m, borderRadius: radius.md, backgroundColor: colors.panel},
  followRow: {flexDirection: 'row', gap: space.s, marginTop: space.s},
  devRow: {paddingVertical: space.s, gap: 2},
  motionRow: {flexDirection: 'row', gap: space.s, marginBottom: space.s},
  sliderRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  limit: {width: 66, textAlign: 'right'},
  gap: {height: 12},
  row: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.s},
  note: {marginTop: space.s},
  fingerprint: {flex: 1, textAlign: 'right', marginLeft: space.m, lineHeight: 16},
  freeBox: {
    marginTop: space.m,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: 3,
  },
  freeTitle: {lineHeight: 20},
  freeLine: {lineHeight: 18},
  licenseBox: {
    marginTop: space.s,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  licenseText: {lineHeight: 18},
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
