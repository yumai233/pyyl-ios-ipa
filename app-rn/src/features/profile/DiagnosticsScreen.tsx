import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useState} from 'react';
import {Alert, Platform, ScrollView, Share, StyleSheet, View} from 'react-native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, space} from '../../design/tokens';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Icon} from '../../ui/Icon';
import {Button} from '../../ui/Button';
import {EmptyState} from '../../ui/EmptyState';
import type {RootStackParamList} from '../../app/navigation/types';
import {clearCrashLog, readCrashLog, type CrashEntry} from '../../app/crashLog';
import {clearCrumbs, readCrumbs} from '../../app/breadcrumb';
import {getAppVersion} from '../../app/appVersion';
import {exitInfoTitle, readExitInfo, readJavaCrashFile, clearJavaCrashFile, clearExitInfo, type ExitInfo} from '../../data/local/exitInfo';
import {formatBeijingTime} from '../../app/beijingTime';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const KIND_LABEL: Record<CrashEntry['kind'], string> = {
  error: 'JS 异常',
  promise: '未处理的 Promise',
  render: '渲染异常',
  stall: '界面卡死',
};

/**
 * 诊断日志：只读本机留痕（`diag:errors`）。
 * 用途是给 iOS 闪退提供上下文 —— 原生的 SIGSEGV / 内存杀进程抓不到，那种要看 `.ips`。
 */
import {useSafeAreaInsets} from 'react-native-safe-area-context';
export function DiagnosticsScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const [list, setList] = useState<CrashEntry[]>([]);
  const [crumbs, setCrumbs] = useState<string[]>([]);
  const [exits, setExits] = useState<ExitInfo[]>([]);
  const [javaCrash, setJavaCrash] = useState('');
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    setLoading(true);
    void Promise.all([readCrashLog(), readCrumbs(), readExitInfo(), readJavaCrashFile()])
      .then(([entries, steps, systemExits, javaText]) => {
        setList(entries);
        setCrumbs(steps);
        setExits(systemExits);
        setJavaCrash(javaText);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(reload, [reload]);

  const clear = () => {
    Alert.alert('清空诊断日志', '会清空面包屑、系统退出原因、原生崩溃堆栈和 JS 异常/卡死记录，不影响任何数据。', [
      {text: '取消', style: 'cancel'},
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          void Promise.all([
            clearCrashLog(),
            clearCrumbs(),
            clearExitInfo(),
            clearJavaCrashFile(),
          ]).finally(reload);
        },
      },
    ]);
  };

  /**
   * 2026-12-14（站长：截图效率太低、信息还丢）：一次性把屏幕上这些区块**全部**导出成文本分享。
   * 不联网、不上传，只走系统分享面板（微信 / 文件 / 邮件都由用户自己选）。
   * 每段堆栈限量，避免整条消息超过系统 intent 的传递上限。
   */
  const shareAll = () => {
    const cap = (s: string, n = 20000) => (s.length > n ? `${s.slice(0, n)}\n…（已截断，原长 ${s.length}）` : s);
    const lines: string[] = [];
    lines.push('跑有引力 · 诊断日志');
    lines.push(`导出时间：${formatBeijingTime(new Date())}（北京时间）`);
    const v = getAppVersion();
    if (v) lines.push(`App 版本：${v}`);
    lines.push(`平台：${Platform.OS} ${String(Platform.Version ?? '')}`);
    const c: Record<string, unknown> = (Platform.constants as Record<string, unknown>) || {};
    const model = [c.Brand, c.Model].filter(Boolean).join(' ');
    if (model) lines.push(`设备：${model}`);

    lines.push(`\n## 最近走过的步骤（${crumbs.length}）`);
    if (crumbs.length) lines.push(cap(crumbs.join('\n')));
    else lines.push('（无）');

    lines.push(`\n## 系统记录的退出原因（${exits.length}）`);
    if (exits.length) {
      lines.push(cap(exits.map((row, i) => [
        `[${i + 1}] ${exitInfoTitle(row)}`,
        row.description ? row.description : '',
        row.trace ? `---\n${row.trace}` : '',
      ].filter(Boolean).join('\n')).join('\n\n')));
    } else lines.push('（无）');

    lines.push('\n## 原生崩溃堆栈（Java）');
    lines.push(javaCrash ? cap(javaCrash) : '（无）');

    lines.push(`\n## JS 异常 / Promise / 卡死（${list.length}）`);
    if (list.length) {
      lines.push(cap(list.map((e, i) => [
        `[${i + 1}] ${KIND_LABEL[e.kind] || e.kind} · ${formatBeijingTime(e.at)}`,
        e.message,
        e.stack ? `---\n${e.stack}` : '',
      ].filter(Boolean).join('\n')).join('\n\n')));
    } else lines.push('（无）');

    const message = lines.join('\n');
    void Share.share({title: '跑有引力 · 诊断日志', message}).catch(() => {
      Alert.alert('分享没打开', '系统分享面板没有响应。可以再点一次；若仍不行，把这一段文本复制到任意聊天窗口发给我们。');
    });
  };

  const hasAnything = Boolean(list.length || crumbs.length || exits.length || javaCrash);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="诊断日志" onBack={() => nav.goBack()} />

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <Text variant="label" color="muted" style={styles.hint}>
          只记本机的 JS 异常与未处理的 Promise，不上传。原生闪退（内存被杀等）要看 iOS 的 .ips 文件。
        </Text>

        {!loading && !hasAnything ? (
          <EmptyState title="还没有记录" body="如果 App 出过错，这里会出现最近的异常、卡死与退出记录。" />
        ) : null}

        {hasAnything ? (
          <View style={styles.shareAll}>
            <Button label="一键分享全部日志" onPress={shareAll} />
            <Text variant="label" color="muted2" style={styles.shareHint}>
              会把面包屑、系统退出原因、原生堆栈和 JS 异常合成一份文本，走系统分享面板；不联网、不上传。
            </Text>
          </View>
        ) : null}

        {crumbs.length ? (
          <View style={styles.card}>
            <Text variant="label" weight="700" color="accent">
              最近走过的步骤（面包屑）
            </Text>
            {crumbs.slice(-12).map((line, i) => (
              <Text key={`${line}-${i}`} variant="label" color="muted2" style={styles.crumb} selectable>
                {line}
              </Text>
            ))}
          </View>
        ) : null}

        {exits.length ? (
          <View style={styles.card}>
            <Text variant="label" weight="700" color="accent">
              系统记录的退出原因（Android）
            </Text>
            {exits.map((row, i) => (
              <View key={`exit-${row.at}-${i}`} style={styles.exitRow}>
                <Text variant="label" color="muted2" style={styles.crumb} selectable>
                  {exitInfoTitle(row)}
                  {row.description ? `\n${row.description}` : ''}
                </Text>
                {row.trace ? (
                  <>
                    <Text variant="label" color="muted2" style={styles.stack} selectable numberOfLines={6}>
                      {row.trace.split('\n').slice(0, 6).join('\n')}
                    </Text>
                    <Pressable
                      onPress={() => void Share.share({message: `${exitInfoTitle(row)}\n\n${row.trace}`}).catch(() => {})}
                      style={styles.shareBtn}>
                      <Text variant="label" weight="700" color="accent">
                        分享这条堆栈
                      </Text>
                    </Pressable>
                  </>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}

        {javaCrash ? (
          <View style={styles.card}>
            <Text variant="label" weight="700" color="accent">
              原生崩溃堆栈（Java）
            </Text>
            <Text variant="label" color="muted2" style={styles.stack} selectable numberOfLines={14}>
              {javaCrash}
            </Text>
            <Pressable
              onPress={() => void Share.share({message: javaCrash}).catch(() => {})}
              style={styles.shareBtn}>
              <Text variant="label" weight="700" color="accent">
                分享完整堆栈
              </Text>
            </Pressable>
            <Pressable onPress={() => void clearJavaCrashFile().then(reload)} style={styles.shareBtn}>
              <Text variant="label" color="muted2">
                清掉这份堆栈
              </Text>
            </Pressable>
          </View>
        ) : null}

        {list.map((e, i) => (
          <View key={`${e.at}-${i}`} style={styles.card}>
            <View style={styles.row}>
              <Text variant="label" weight="700" color="accent">
                {KIND_LABEL[e.kind] || e.kind}
              </Text>
              <Text variant="label" color="muted2">
                {formatBeijingTime(e.at)}
              </Text>
            </View>
            <Text variant="secondary" style={styles.msg} selectable>
              {e.message}
            </Text>
            {e.stack ? (
              <Text variant="label" color="muted2" style={styles.stack} selectable numberOfLines={8}>
                {e.stack}
              </Text>
            ) : null}
          </View>
        ))}

        {hasAnything ? (
          <View style={styles.actions}>
            <Button label="清空日志" variant="secondary" onPress={clear} />
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.screenPadding,
    paddingVertical: space.s,
  },
  back: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  body: {paddingHorizontal: space.screenPadding, paddingBottom: 40, gap: space.m},
  hint: {lineHeight: 17},
  card: {
    padding: space.m,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: 6,
  },
  row: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  msg: {lineHeight: 20},
  crumb: {marginTop: 2, lineHeight: 15},
  stack: {lineHeight: 15},
  exitRow: {gap: 4},
  shareBtn: {alignSelf: 'flex-start', paddingVertical: 4, paddingRight: 8},
  actions: {marginTop: space.s},
  shareAll: {gap: 6},
  shareHint: {lineHeight: 16},
});
