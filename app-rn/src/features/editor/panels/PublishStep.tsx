import React, {useState} from 'react';
import {ActivityIndicator, StyleSheet, View} from 'react-native';
import Animated, {FadeIn, FadeOut} from 'react-native-reanimated';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Button} from '../../../ui/Button';
import {Icon} from '../../../ui/Icon';
import {Pressable} from '../../../ui/Pressable';
import {Chip} from '../../../ui/Chip';
import {Slider} from '../../../ui/Slider';
import {WatchCanvas} from '../canvas/WatchCanvas';

export type ExportResult = {path: string; bytes: number; sha256: string; format: string; magic: string};

type Props = {
  design: EditorDesign;
  size: number;
  validation: string[];
  warnings: string[];
  compiling: boolean;
  exported: ExportResult | null;
  onSaveDraft: () => void;
  onCompileAndExport: () => void;
  onInstall: () => void;
  onPublishBlocked: () => void;
  onOpenExported: () => void;
};

const fmt = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** 第 7 步：模拟器 + 本地检查 + 导出。 */
export function PublishStep({
  design,
  size,
  validation,
  warnings,
  compiling,
  exported,
  onSaveDraft,
  onCompileAndExport,
  onInstall,
  onPublishBlocked,
  onOpenExported,
}: Props) {
  const [minutes, setMinutes] = useState(10 * 60 + 24);
  const [aod, setAod] = useState(false);

  return (
    <View style={styles.root}>
      <View style={styles.sim}>
        <WatchCanvas design={design} size={size} aod={aod} time={fmt(minutes)} />
        <View style={styles.toggle}>
          {(['light', 'aod'] as const).map(k => (
            <Chip
              key={k}
              label={k === 'light' ? '亮屏' : '息屏'}
              selected={aod === (k === 'aod')}
              onPress={() => setAod(k === 'aod')}
              style={styles.toggleChip}
            />
          ))}
        </View>
        <View style={styles.timeRow}>
          <Text variant="caption" color="muted" style={styles.timeLabel}>
            {fmt(minutes)}
          </Text>
          <Slider
            value={minutes}
            min={0}
            max={1439}
            step={1}
            onLive={setMinutes}
            onCommit={setMinutes}
            accessibilityLabel="模拟时间"
          />
        </View>
      </View>

      <View style={styles.checklist}>
        <Text variant="caption" weight="600" style={styles.checkTitle}>
          发布前检查
        </Text>
        {validation.length ? (
          validation.map(v => (
            <View key={v} style={styles.checkRow}>
              <Icon name="info" size={14} color="err" />
              <Text variant="caption" color="err" style={styles.checkText}>
                {v}
              </Text>
            </View>
          ))
        ) : (
          <View style={styles.checkRow}>
            <Icon name="check" size={14} color="ok" />
            <Text variant="caption" color="ok" style={styles.checkText}>
              时间有一份，坐标没有越界
            </Text>
          </View>
        )}
        {warnings.map(w => (
          <View key={w} style={styles.checkRow}>
            <Icon name="info" size={14} color="warn" />
            <Text variant="caption" color="warn" style={styles.checkText}>
              {w}
            </Text>
          </View>
        ))}
      </View>

      <View style={styles.actions}>
        <Button label="保存到草稿" variant="secondary" onPress={onSaveDraft} full />
        <View style={styles.gap} />
        {compiling ? (
          <Animated.View entering={FadeIn} exiting={FadeOut} style={styles.compiling}>
            <ActivityIndicator color={colors.accent} />
            <Text variant="caption" color="muted" style={styles.compilingText}>
              正在本地编译…
            </Text>
          </Animated.View>
        ) : (
          <Button
            label="导出 BIN 到下载目录"
            onPress={onCompileAndExport}
            disabled={validation.length > 0}
            full
          />
        )}
        <View style={styles.gap} />
        <Button
          label="上架到市场（需要登录后可用）"
          variant="secondary"
          disabled
          onPress={onPublishBlocked}
          full
        />
        {exported ? (
          <Pressable onPress={onOpenExported} scaleTo={0.98} style={styles.exported}>
            <Text variant="label" color="ok">
              已导出 {exported.format.toUpperCase()} · {exported.bytes} 字节 · 魔数 {exported.magic} · SHA-256 {exported.sha256.slice(0, 12)}…
            </Text>
            <Text variant="label" color="accent">
              打开所在文件夹
            </Text>
          </Pressable>
        ) : null}
        <View style={styles.gap} />
        <Button label="装到手表" variant="ghost" onPress={onInstall} full />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  sim: {alignItems: 'center'},
  toggle: {flexDirection: 'row', marginTop: space.m},
  toggleChip: {marginHorizontal: space.xs},
  timeRow: {flexDirection: 'row', alignItems: 'center', width: '100%', marginTop: space.s},
  timeLabel: {width: 52},
  checklist: {
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.l,
    marginTop: space.l,
  },
  checkTitle: {marginBottom: space.s},
  checkRow: {flexDirection: 'row', alignItems: 'flex-start', marginBottom: space.xs},
  checkText: {marginLeft: space.s, flex: 1},
  actions: {marginTop: space.l},
  gap: {height: space.m},
  compiling: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 52},
  compilingText: {marginLeft: space.s},
  exported: {
    marginTop: space.m,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: space.s,
  },
});
