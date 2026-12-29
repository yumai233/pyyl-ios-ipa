import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Alert, BackHandler, Clipboard, Image, ScrollView, StyleSheet, Switch, View} from 'react-native';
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
import {readShowFullEditor, writeShowFullEditor, readEnableRemix, writeEnableRemix, readAllowAppInstall, writeAllowAppInstall, readShowMaterialImport, writeShowMaterialImport, readShowAfterInstallTip, writeShowAfterInstallTip} from '../../data/local/uiPrefs';
import {getRecorderState, setRecordModeEnabled, subscribeRecorder} from '../../app/recorder/recorder';
import {useSyncExternalStore} from 'react';
import {getStartupCrash, primeCrashNotice, type CrashEntry} from '../../app/crashLog';
import {WechatJumpTestScreen} from './WechatJumpTestScreen';
import {canEnterDeveloperMode, recordDevTap, type DevTapState} from './devGesture';
import {shareFullDiagnostics} from '../../app/diagnostics/share';

const LICENSE_TEXT =
  '引力表盘包含并改编自开源组件：CorosLink（C-LINK）表盘编译 / 渲染 / BIN-ZIP 解析逻辑，以及 React Native、Hermes 等依赖。相关版权与许可归各自作者所有；本项目自有代码、品牌与用户作品版权归各自权利人所有。用户作品保留作者归属与原始版权信息。';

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
  const [devOpen, setDevOpen] = useState(false);
  const [wechatTestOpen, setWechatTestOpen] = useState(false);
  const [showFullEditor, setShowFullEditor] = useState(false);
  const [enableRemix, setEnableRemix] = useState(false);
  const [allowAppInstall, setAllowAppInstall] = useState(false);
  const [showMaterialImport, setShowMaterialImport] = useState(false);
  const [showAfterInstallTip, setShowAfterInstallTip] = useState(false);
  const recorderState = useSyncExternalStore(subscribeRecorder, getRecorderState, getRecorderState);
  const [wechatQr, setWechatQr] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  const [crash, setCrash] = useState<CrashEntry | null>(() => getStartupCrash());

  useEffect(() => {
    void getCacheLimitMb().then(setLimit);
    void files.storageUsage().then(setUsage);
    void readShowFullEditor().then(setShowFullEditor);
    void readEnableRemix().then(setEnableRemix);
    void readAllowAppInstall().then(setAllowAppInstall);
    void readShowMaterialImport().then(setShowMaterialImport);
    void readShowAfterInstallTip().then(setShowAfterInstallTip);
    void primeCrashNotice().then(() => setCrash(getStartupCrash()));
  }, []);

  const toggleFullEditor = useCallback(
    (next: boolean) => {
      setShowFullEditor(next);
      void writeShowFullEditor(next).catch(() => {});
      toast.show(next ? '已开启完整编辑器入口' : '已隐藏完整编辑器入口', 'ok');
    },
    [toast],
  );

  const toggleRemix = useCallback(
    (next: boolean) => {
      setEnableRemix(next);
      void writeEnableRemix(next).catch(() => {});
      toast.show(next ? '已开启改编功能' : '已关闭改编功能', 'ok');
    },
    [toast],
  );

  const toggleAllowAppInstall = useCallback(
    (next: boolean) => {
      setAllowAppInstall(next);
      void writeAllowAppInstall(next).catch(() => {});
      toast.show(next ? '已开启 App 内安装表盘' : '已关闭 App 内安装，表盘详情将引导前往网页安装', 'ok');
    },
    [toast],
  );

  const toggleMaterialImport = useCallback(
    (next: boolean) => {
      setShowMaterialImport(next);
      void writeShowMaterialImport(next).catch(() => {});
      toast.show(next ? '已显示创作页「导入素材」' : '已隐藏创作页「导入素材」', 'ok');
    },
    [toast],
  );

  const toggleAfterInstallTip = useCallback(
    (next: boolean) => {
      setShowAfterInstallTip(next);
      void writeShowAfterInstallTip(next).catch(() => {});
      toast.show(next ? '已开启安装完成后打赏弹窗' : '已关闭安装完成后打赏弹窗', 'ok');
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

  useEffect(() => {
    if (!wechatTestOpen) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setWechatTestOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [wechatTestOpen]);

  /* 隐藏开发者入口：点「关于」标题至少 5 下，再长按「关于」才进入（不再挂在版本号那一行）。 */
  const aboutTapRef = useRef<DevTapState>({count: 0, lastTapAt: 0});
  const onAboutTap = useCallback(() => {
    aboutTapRef.current = recordDevTap(aboutTapRef.current, Date.now());
  }, []);
  const onAboutLongPress = useCallback(() => {
    if (!canEnterDeveloperMode(aboutTapRef.current, Date.now())) return;
    aboutTapRef.current = {count: 0, lastTapAt: 0};
    setDevOpen(true);
    toast.show('开发者模式已开启', 'ok');
  }, [toast]);

  const openWechatGuide = useCallback(() => {
    Clipboard.setString(DEFAULT_FOLLOW_CONFIG.wechatName);
    void openFollowTarget('wechat-oa', DEFAULT_FOLLOW_CONFIG).then(result => {
      if (!result.ok) toast.show(result.hint, 'err');
    });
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
  if (wechatTestOpen) {
    return <WechatJumpTestScreen onBack={() => setWechatTestOpen(false)} />;
  }
  if (devOpen) {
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
                  记录模式
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  开启后屏幕出现悬浮小球：点小球开始录制，显示红色手指轨迹并保存触摸与函数调用日志
                </Text>
              </View>
              <Switch
                value={recorderState.enabled}
                onValueChange={next => {
                  void setRecordModeEnabled(next).catch(() => {});
                  toast.show(next ? '记录模式已开启，点屏幕上的小球开始录制' : '记录模式已关闭', 'ok');
                }}
                trackColor={{false: colors.line, true: colors.accent}}
                thumbColor="#FFFFFF"
                accessibilityLabel="记录模式"
              />
            </View>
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
            <View style={styles.devRowItem}>
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  启用改编功能
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  默认关闭：关闭时详情页不显示「改编」入口；打开后才会出现
                </Text>
              </View>
              <Switch
                value={enableRemix}
                onValueChange={toggleRemix}
                trackColor={{false: colors.line, true: colors.accent}}
                thumbColor="#FFFFFF"
                accessibilityLabel="启用改编功能"
              />
            </View>
            <View style={styles.devRowItem}>
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  显示「导入素材」
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  默认关闭：创作页不显示「导入素材」入口；打开后才显示，供内部测试外部模板 / 官方表盘 / 外部草稿导入
                </Text>
              </View>
              <Switch
                value={showMaterialImport}
                onValueChange={toggleMaterialImport}
                trackColor={{false: colors.line, true: colors.accent}}
                thumbColor="#FFFFFF"
                accessibilityLabel="显示导入素材"
              />
            </View>
            <View style={styles.devRowItem}>
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  允许 App 内安装表盘
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  默认关闭：分享版本早期阶段，表盘详情安装按钮为灰色，点击会打开网页端安装；打开后恢复 App 内下载安装表盘
                </Text>
              </View>
              <Switch
                value={allowAppInstall}
                onValueChange={toggleAllowAppInstall}
                trackColor={{false: colors.line, true: colors.accent}}
                thumbColor="#FFFFFF"
                accessibilityLabel="允许 App 内安装表盘"
              />
            </View>
            <View style={styles.devRowItem}>
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  安装完成后弹出打赏
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  默认关闭：安装成功后才弹打赏弹窗；用户支付过会记录到账号，之后不再主动弹出
                </Text>
              </View>
              <Switch
                value={showAfterInstallTip}
                onValueChange={toggleAfterInstallTip}
                trackColor={{false: colors.line, true: colors.accent}}
                thumbColor="#FFFFFF"
                accessibilityLabel="安装完成后弹出打赏"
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
              onPress={() => setWechatTestOpen(true)}
              scaleTo={0.98}
              style={styles.devRowItem}
              accessibilityRole="button"
              accessibilityLabel="微信公众号跳转测试">
              <View style={styles.devRowMeta}>
                <Text variant="secondary" weight="700" style={styles.devRowTitle}>
                  微信公众号跳转测试
                </Text>
                <Text variant="label" color="muted2" style={styles.devRowDesc}>
                  逐个测试 OpenSDK / weixin://profile / 二维码链接 / profile_ext / 公众号文章 / 其他方案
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
        {crash ? (
          <View style={styles.card}>
            <Text variant="caption" weight="600" style={styles.cardTitle}>
              {crash.kind === 'stall' ? '上次卡住了' : '上次闪退了'}
            </Text>
            <Text variant="secondary" weight="600" numberOfLines={3}>
              {crash.message}
            </Text>
            <View style={styles.crashMetaRow}>
              <Text variant="label" color="muted2" style={styles.crashMeta}>
                {crash.kind === 'stall' ? '界面卡住记录' : '异常记录'}
              </Text>
              <Button
                label="分享给站长"
                variant="secondary"
                size="small"
                onPress={() => {
                  void shareFullDiagnostics('crash-card').then(result => {
                    if (!result.ok) {
                      Alert.alert('分享没打开', `系统分享面板没有响应。日志文件保存在：\n${result.path || '本机诊断目录'}\n可以再点一次重试。`);
                    }
                  });
                }}
              />
            </View>
          </View>
        ) : null}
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
          <Pressable
            onPress={onAboutTap}
            onLongPress={onAboutLongPress}
            delayLongPress={450}
            hitSlop={8}
            style={styles.aboutTitlePressable}
            accessibilityLabel="关于"
            accessibilityHint="点击五次后长按进入开发者模式">
            <Text variant="caption" weight="600">
              关于
            </Text>
          </Pressable>
          <Row label="应用" value="引力表盘" />
          <Row label="版本" value={version} />

          <View style={styles.freeBox}>
            <Text variant="secondary" weight="700" style={styles.freeTitle}>
              引力表盘永久免费
            </Text>
            <Text variant="label" color="muted" style={styles.freeLine}>
              官方不收取软件下载费、安装费及基础功能使用费。
            </Text>
            <Text variant="label" color="muted" style={styles.freeLine}>
              请通过官方微信公众号获取最新版本，谨防非官方修改及第三方收费。
            </Text>
          </View>

          {/* 关于页只保留唯一的官方更新/下载指引：微信公众号「跑有引力」。 */}
          <View style={styles.wechatBox}>
            <Text variant="secondary" weight="700" style={styles.wechatTitle}>
              关注微信公众号「{DEFAULT_FOLLOW_CONFIG.wechatName}」
            </Text>
            <Text variant="label" color="muted" style={styles.wechatLine}>
              最新版本、更新与官方下载只在这个公众号发布；请从公众号获取，其他渠道均非官方。
            </Text>
            {wechatQr ? (
              <Image source={{uri: wechatQr}} style={styles.qrImage} resizeMode="contain" fadeDuration={0} />
            ) : null}
            <View style={styles.followRow}>
              <Button label="复制公众号名" variant="secondary" size="small" onPress={copyWechatName} style={styles.wechatBtn} />
              <Button label="打开微信" size="small" onPress={openWechatGuide} style={styles.wechatBtn} />
            </View>
          </View>

          <Pressable
            onPress={() => Alert.alert('第三方开源许可证', LICENSE_TEXT)}
            scaleTo={0.98}
            style={styles.linkRow}
            accessibilityRole="button"
            accessibilityLabel="第三方开源许可证">
            <Text variant="caption" color="accent">
              第三方开源许可证
            </Text>
            <Icon name="chevronRight" size={16} color="muted2" />
          </Pressable>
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
  aboutTitlePressable: {alignSelf: 'flex-start', paddingVertical: 2, marginBottom: space.m},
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
  crashMetaRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.m, gap: space.s},
  crashMeta: {flex: 1},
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
  wechatBox: {
    marginTop: space.s,
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: 4,
  },
  wechatTitle: {lineHeight: 20},
  wechatLine: {lineHeight: 18},
  wechatBtn: {flex: 1},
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
