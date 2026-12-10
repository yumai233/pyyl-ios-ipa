import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Image, Modal, ScrollView, StyleSheet, Switch, View, Share} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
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
import {files} from '../../data/local/files';
import {clearCache} from '../../data/local/cache';
import type {RootStackParamList} from '../../app/navigation/types';
import {bleSession} from '../../ble/session';
import {OnboardingScreen} from '../onboarding/OnboardingScreen';
import {DEFAULT_FOLLOW_CONFIG, openFollowTarget, type FollowTargetId} from '../../app/follow-links';
import {getWechatOaQr, setWechatOaQr} from '../../app/wechat-oa';
import {corosUserStatus} from '../../data/remote/corosAccount';
import {CorosLoginModal} from '../editor-pro/ui/CorosLoginModal';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const LIMIT_KEY = 'settings:cacheLimitMb';
const MOTION_KEY = 'settings:motionLevel';
const DEV_KEY = 'settings:developerMode';

import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function SettingsScreen({version}: {version: string}) {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const [limit, setLimit] = useState(300);
  const [usage, setUsage] = useState({files: 0, bytes: 0});
  const [motionLevel, setLevel] = useState<MotionLevel>(getMotionLevel());
  const [devMode, setDevMode] = useState(false);
  const [wechatQr, setWechatQr] = useState<string | null>(null);
  const [corosBound, setCorosBound] = useState<boolean | null>(null);
  const [corosOpen, setCorosOpen] = useState(false);
  const [guide, setGuide] = useState(false);

  useEffect(() => {
    void kv.get<boolean>(DEV_KEY).then(v => setDevMode(v === true));
  }, []);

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

  useEffect(() => {
    void getWechatOaQr().then(setWechatQr);
    void corosUserStatus().then(status => setCorosBound(Boolean(status.loggedIn))).catch(() => setCorosBound(false));
  }, [corosOpen]);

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
              onPress={() => void Share.share({message: DEFAULT_FOLLOW_CONFIG.wechatName, title: '公众号名称'})}
            />
          </View>
        </View>

        <View style={styles.card}>
          <Text variant="caption" weight="600" style={styles.cardTitle}>
            账号与设备
          </Text>
          <View style={styles.themeRow}>
            <View style={styles.themeMeta}>
              <Text variant="secondary">高驰账号</Text>
              <Text variant="label" color="muted2">
                {corosBound ? '已绑定，可用于官方表盘、官方模板和装机' : '未绑定；官方表盘/模板与装机需要它'}
              </Text>
            </View>
            <Button label={corosBound ? '管理' : '去绑定'} size="small" onPress={() => setCorosOpen(true)} />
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
              <Divider style={styles.divider} />
              <Divider style={styles.divider} />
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
                      void Share.share({message: DEFAULT_FOLLOW_CONFIG.wechatName, title: '公众号名称'});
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

      <CorosLoginModal visible={corosOpen} onClose={() => setCorosOpen(false)} onBound={() => setCorosBound(true)} />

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
  qrImage: {width: 180, height: 180, alignSelf: 'center', marginVertical: space.m, borderRadius: radius.md, backgroundColor: colors.panel},
  followRow: {flexDirection: 'row', gap: space.s, marginTop: space.s},
  devRow: {paddingVertical: space.s, gap: 2},
  motionRow: {flexDirection: 'row', gap: space.s, marginBottom: space.s},
  sliderRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  limit: {width: 66, textAlign: 'right'},
  gap: {height: 12},
  row: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.s},
  note: {marginTop: space.s},
});
