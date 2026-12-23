/**
 * ConfigAssetCards.tsx —— 「部件」卡（负号 · 全局 / 控件槽）
 *
 * 站长 2026-12-14（网页截图）：
 *   「负号（全局）」「负号（控件槽）」这两张卡也要有：上传 PNG / 纯色小条 / 恢复样式 /
 *   用我的替换 / 删除。
 *
 * 数据源与网页同一份：`design.configAssetOverrides[config:<key>]` + `design.removedLayers`。
 * 写入一律走内核 `merge /design`（一条命令 = 一步撤销）。
 */
import React, {useState} from 'react';
import {Image, StyleSheet, View} from 'react-native';
import {launchImageLibrary} from 'react-native-image-picker';
import {photoDataUrl} from '../../editor/panels/photoData';
import {decodeBase64} from '../../../data/local/base64';
import {colors, radius, space} from '../../../design/tokens';

/* 14×6 的纯色小条（浅色 #F4EFE6），打包进 JS，不再依赖截图库。 */
const BAR_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAGCAIAAAB8eTjrAAAAEklEQVR4nGP48v4ZkYhheCoFAPBp6fUk2DrgAAAAAElFTkSuQmCC';
import {Text} from '../../../ui/Text';
import {Icon} from '../../../ui/Icon';
import {Pressable} from '../../../ui/Pressable';
import type {ProEditor} from '../useProEditor';

const DEFS = [
  {
    key: 'negative_sign_icon',
    label: '负号（全局）',
    hint: '模板用它显示「--」（睡眠分数 / 压力不可用时）。不是可拖动元素。',
  },
  {
    key: 'control_negative_sign_icon',
    label: '负号（控件槽）',
    hint: '只在控件槽的数值为负时出现；模板里没有位置键，固件按数值排版。',
  },
];

export function ConfigAssetCards({editor}: {editor: ProEditor}) {
  const design = editor.project.design as Record<string, any>;
  const overrides = (design.configAssetOverrides ?? {}) as Record<string, any>;
  const removed = (Array.isArray(design.removedLayers) ? design.removedLayers : []) as string[];
  const [busy, setBusy] = useState('');

  const statusOf = (key: string) => {
    const id = `config:${key}`;
    if (removed.includes(id)) return {text: '已删除', tone: 'muted' as const};
    const override = overrides[id];
    if (override?.replacement) return {text: '用我的替换', tone: 'accent' as const};
    if (override?.enabled === false) return {text: '已停用', tone: 'warn' as const};
    return {text: '模板里没有', tone: 'muted' as const};
  };

  const pickPng = (key: string) => {
    void launchImageLibrary({mediaType: 'photo', selectionLimit: 1}, response => {
      const asset = response.assets?.[0];
      if (!asset) return;
      void (async () => {
        const dataUrl = await photoDataUrl(asset, 'icon');
        if (!/^data:image\/png;base64,/i.test(dataUrl)) {
          editor.say('这张图读不出来，请换一张 PNG 图片再试');
          return;
        }
        let width = Number(asset?.width) || 14;
        let height = Number(asset?.height) || 6;
        try {
          const raw = decodeBase64(dataUrl.slice(dataUrl.indexOf(',') + 1));
          if (raw.length >= 24) {
            width = ((raw[16] << 24) | (raw[17] << 16) | (raw[18] << 8) | raw[19]) >>> 0;
            height = ((raw[20] << 24) | (raw[21] << 16) | (raw[22] << 8) | raw[23]) >>> 0;
          }
        } catch { /* 读不到尺寸用原值 */ }
        const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
        setBusy(key);
        const result = editor.setConfigAsset(key, {
          enabled: true,
          replacement: {dataUrl: `data:image/png;base64,${data}`, width, height},
        });
        setBusy('');
        if (result?.ok === false) editor.say('部件样式没写进去：先解锁图层再试');
      })();
    });
  };

  const applyBar = (key: string) => {
    setBusy(key);
    editor.setConfigAsset(key, {enabled: true, replacement: {dataUrl: BAR_PNG, width: 14, height: 6}});
    setBusy('');
  };

  return (
    <View style={{gap: space.m}}>
      {DEFS.map(def => {
        const status = statusOf(def.key);
        const ov = overrides[`config:${def.key}`] as {dataUrl?: string; enabled?: boolean; replacement?: {dataUrl?: string}} | undefined;
        const replacement = ov?.replacement;
        const active = Boolean(replacement) && ov?.enabled !== false;
        const isRemoved = status.text === '已删除';
        return (
          <View key={def.key} style={styles.card}>
            <View style={styles.head}>
              <View style={styles.thumb}>
                {replacement?.dataUrl ? (
                  <Image source={{uri: String(replacement.dataUrl)}} style={styles.thumbImg} resizeMode="contain" />
                ) : (
                  <Text variant="label" color="muted2">无图</Text>
                )}
              </View>
              <View style={styles.headText}>
                <Text variant="body" weight="700">{def.label}</Text>
                <Text variant="label" color="muted2" style={styles.hint}>{def.hint}</Text>
              </View>
              <Text variant="label" color={status.tone}>{status.text}</Text>
            </View>

            <View style={styles.row}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`上传 ${def.label} 的 PNG`}
                disabled={busy === def.key}
                onPress={() => pickPng(def.key)}
                style={styles.btn}>
                <Text variant="caption" weight="700">{busy === def.key ? '处理中…' : '上传 PNG'}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${def.label} 用纯色小条`}
                disabled={busy === def.key}
                onPress={() => applyBar(def.key)}
                style={styles.btn}>
                <Text variant="caption" weight="700">纯色小条</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`恢复 ${def.label} 的样式`}
                onPress={() => editor.restoreConfigAsset(def.key)}
                style={styles.btnGhost}>
                <Text variant="caption" weight="700" color="muted">恢复样式</Text>
              </Pressable>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${def.label}：用我的替换`}
              onPress={() => editor.setConfigAsset(def.key, {enabled: !active})}
              style={styles.checkRow}>
              <View style={[styles.check, active && styles.checkOn]}>
                {active ? <Icon name="check" size={13} color="onAccent" strokeWidth={2.4} /> : null}
              </View>
              <Text variant="caption" weight="600">用我的替换</Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isRemoved ? `恢复 ${def.label}` : `删除 ${def.label}`}
              onPress={() => (isRemoved ? editor.restoreConfigAsset(def.key) : editor.removeConfigAsset(def.key))}
              style={styles.danger}>
              <Text variant="caption" weight="700" color="err">{isRemoved ? '恢复这个部件' : '删除'}</Text>
            </Pressable>
          </View>
        );
      })}

    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: space.l,
    marginBottom: space.l,
    backgroundColor: colors.panel,
    borderRadius: radius.xl,
    padding: space.l,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    gap: 10,
  },
  head: {flexDirection: 'row', alignItems: 'flex-start', gap: 10},
  thumb: {
    width: 56,
    height: 56,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumbImg: {width: 48, height: 48},
  headText: {flex: 1, minWidth: 0, gap: 2},
  hint: {lineHeight: 17},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  btn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    borderWidth: 1,
    borderColor: colors.line,
  },
  btnGhost: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
  },
  checkRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  check: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: {backgroundColor: colors.accent, borderColor: colors.accent},
  danger: {
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.err,
    alignItems: 'center',
  },
});
