/**
 * CrashNotice —— 「上次闪退」提示（FX-2237au）
 *
 * 站长 2026-12-13：
 *   「iOS 这边都没办法记录日志，我没办法分析。如果上一次闪退，
 *    我希望下一次进去它能够有一个上次闪退的日志分析。」
 *
 * 做法：`crashLog.ts` 在全局错误处理器里把错误落盘（致命错误会晚 350ms 再崩，给写盘留时间）；
 * 下次启动时这里读「上次启动之后」的崩溃条目，直接弹出来给人看 / 分享。
 * 只读本机，不联网。
 */
import React, {useEffect, useState} from 'react';
import {ScrollView, Share, StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, shadow, space} from '../design/tokens';
import {Text} from '../ui/Text';
import {Button} from '../ui/Button';
import {Pressable} from '../ui/Pressable';
import {Sheet} from '../ui/Sheet';
import {markAppStart, readLastCrashSinceStart, type CrashEntry} from './crashLog';
import {formatBeijingTime} from './beijingTime';

const KIND_LABEL: Record<CrashEntry['kind'], string> = {
  error: '未捕获异常',
  promise: '未处理的 Promise',
  render: '界面渲染异常',
  stall: '界面卡死',
};

export function CrashNotice() {
  const insets = useSafeAreaInsets();
  const [entry, setEntry] = useState<CrashEntry | null>(null);
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const found = await readLastCrashSinceStart();
      /* 先标记本次启动：同一条崩溃只提示一次。 */
      await markAppStart();
      if (!alive || !found) return;
      setEntry(found);
      /* FX-2237aw：**不再启动就弹 Modal** —— 启动阶段开 Modal 在 iOS 上很容易把首帧打崩。
         改成延迟 900ms 显示一条可关闭的横幅，用户点了才打开详情。 */
      setTimeout(() => {
        if (alive) setShow(true);
      }, 900);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const share = () => {
    if (!entry) return;
    const text = [
      `时间：${formatBeijingTime(entry.at)}（北京时间）`,
      `类型：${KIND_LABEL[entry.kind] ?? entry.kind}`,
      entry.route ? `最后页面：${entry.route}` : '',
      `错误：${entry.message}`,
      entry.stack ? `\n${entry.stack}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    void Share.share({message: text}).catch(() => {});
  };

  return (
    <>
      {show && entry && !open ? (
        <View style={[styles.banner, {bottom: insets.bottom + 92}]}>
          <Pressable
            onPress={() => setOpen(true)}
            accessibilityLabel="查看上次闪退的日志"
            scaleTo={0.98}
            style={styles.bannerMain}>
            <Text variant="caption" weight="800" color="err">
              {entry.kind === 'stall' ? '上次卡住了' : '上次闪退了'}
            </Text>
            <Text variant="label" color="text" numberOfLines={1} style={styles.bannerHint}>
              {entry.route ? `最后页面 ${entry.route} · ` : ''}点这里看日志
            </Text>
          </Pressable>
          <Pressable onPress={() => setShow(false)} accessibilityLabel="关闭提示" scaleTo={0.9} style={styles.bannerClose}>
            <Text variant="label" color="muted2">关闭</Text>
          </Pressable>
        </View>
      ) : null}

      <Sheet visible={open} onClose={() => setOpen(false)} heightRatio={0.62}>
        <View style={[styles.body, {paddingBottom: insets.bottom + space.l}]}>
          <Text variant="headline" weight="800">
            {entry?.kind === 'stall' ? '上次卡住了' : '上次闪退了'}
          </Text>
          <Text variant="caption" color="muted" style={styles.hint}>
            下面是上一次运行时记录到的{entry?.kind === 'stall' ? '卡死' : '错误'}（只在本机，不会上传）。发给站长就能定位。
          </Text>
          {entry ? (
            <ScrollView style={styles.log} showsVerticalScrollIndicator={false}>
              <Text variant="label" color="muted2">
                {formatBeijingTime(entry.at)}
                {entry.route ? ` · 最后页面 ${entry.route}` : ''}
              </Text>
              <Text variant="caption" weight="700" color="err" style={styles.kind}>
                {KIND_LABEL[entry.kind] ?? entry.kind}
              </Text>
              <Text variant="caption" style={styles.message} selectable>
                {entry.message}
              </Text>
              {entry.stack ? (
                <Text variant="label" color="muted2" style={styles.stack} selectable>
                  {entry.stack}
                </Text>
              ) : null}
            </ScrollView>
          ) : null}
          <View style={styles.actions}>
            <Button label="分享这段日志" full onPress={share} />
            <Button label="知道了" variant="secondary" full onPress={() => setOpen(false)} />
          </View>
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  /* 启动横幅：不用 Modal / 不用 worklet（启动阶段最稳）。 */
  banner: {
    position: 'absolute',
    left: space.m,
    right: space.m,
    zIndex: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingHorizontal: space.m,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.accent,
    ...shadow.card,
  },
  bannerMain: {flex: 1, minWidth: 0},
  bannerHint: {marginTop: 2},
  bannerClose: {paddingHorizontal: 6, paddingVertical: 2},
  body: {paddingHorizontal: space.l, paddingTop: space.m, gap: space.s},
  hint: {lineHeight: 19},
  log: {
    maxHeight: 260,
    borderRadius: radius.md,
    backgroundColor: colors.panel2,
    padding: space.m,
  },
  kind: {marginTop: 6},
  message: {marginTop: 4, lineHeight: 19},
  stack: {marginTop: 8, lineHeight: 16},
  actions: {gap: space.s, paddingTop: space.s},
});
