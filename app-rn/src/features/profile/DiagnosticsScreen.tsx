import {PageHeader} from '../../ui/PageHeader';
import React, {useCallback, useEffect, useState} from 'react';
import {Alert, ScrollView, Share, StyleSheet, View} from 'react-native';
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
import {exitInfoTitle, readExitInfo, readJavaCrashFile, clearJavaCrashFile, clearExitInfo, type ExitInfo} from '../../data/local/exitInfo';
import {formatBeijingTime} from '../../app/beijingTime';
import {shareFullDiagnostics} from '../../app/diagnostics/share';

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
  const [sharing, setSharing] = useState(false);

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
   * 一键分享：不再只发屏幕上的几段文本。
   * 生成完整 TXT（手机型号/系统/电量/存储/网络/蓝牙/定位/权限/已安装高驰 App/当前表盘与编辑器上下文/草稿/崩溃与退出记录），
   * 优先走系统文件分享（内容再长也能发），原生文件分享不可用时才退回文本分享。
   */
  const shareAll = () => {
    if (sharing) return;
    setSharing(true);
    void shareFullDiagnostics('diagnostics-screen')
      .then(result => {
        if (!result.ok) {
          Alert.alert(
            '分享没打开',
            `系统分享面板没有响应${result.path ? `。日志 TXT 已保存在：\n${result.path}` : `。${result.error || '请再点一次重试'}`}`,
          );
        }
      })
      .finally(() => setSharing(false));
  };

  const hasAnything = Boolean(list.length || crumbs.length || exits.length || javaCrash);

  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title="诊断日志" onBack={() => nav.goBack()} />

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {!loading && !hasAnything ? (
          <EmptyState title="还没有记录" body="如果 App 出过错，这里会出现最近的异常、卡死与退出记录。" />
        ) : null}

        <View style={styles.shareAll}>
          <Button
            label={sharing ? '正在生成诊断文件…' : '一键分享全部日志（TXT）'}
            onPress={shareAll}
            disabled={sharing}
          />
          <Text variant="label" color="muted2" style={styles.shareHint}>
            TXT 完整包含：手机/系统/网络/权限、系统已配对与 GATT 已连蓝牙设备、蓝牙全链路操作日志（扫描/连接/认证/MTU/读写/槽位/安装分块与补发/断线）、当前表盘与编辑器上下文、最近崩溃与退出记录。
          </Text>
        </View>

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
