/**
 * LayersPanel.tsx —— 「已添加」元素清单（不是弹窗，嵌在下方菜单卡里）
 *
 * 只做：搜索 / 重命名 / 显示 / 锁定 / 选中高亮；每行给出「类型 · 尺寸」，
 * 点一下就在画布上选中它（选中后上方就是它的属性面板）。
 * 2026-12-14（站长）：点开不能解释任何多余文字，也不许开悬浮窗。
 */
import React, {useMemo, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {Icon} from '../../../ui/Icon';
import type {ProEditor} from '../useProEditor';

const TYPE_LABEL: Record<string, string> = {
  time: '时间',
  analog: '指针时钟',
  date: '日期',
  number: '数字',
  heartRate: '心率',
  battery: '电量',
  progress: '进度',
  text: '文字',
  image: '图片',
  shape: '形状',
  stateIcon: '状态图标',
};

export function ElementsPanel({editor, embedded = false}: {editor: ProEditor; embedded?: boolean}) {
  const [query, setQuery] = useState('');
  const layers = useMemo(() => {
    const needle = query.trim();
    return editor.scene.layers.filter(layer => {
      if (!needle) return true;
      const component = editor.findLayer(layer.id)?.component ?? {};
      return `${component.name ?? ''} ${component.type ?? layer.type} ${layer.id}`.includes(needle);
    });
  }, [editor.scene.layers, editor.selection, editor.version, query]);

  const body = (
    <>
      <View style={styles.searchRow}>
        <Icon name="search" size={16} color="muted2" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索元素名称 / 类型"
          placeholderTextColor={colors.muted2}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      {layers.map(layer => {
        const component = (editor.findLayer(layer.id)?.component ?? {}) as Record<string, any>;
        const active = editor.selection === layer.id;
        const type = String(component.type ?? layer.type ?? '');
        const label = TYPE_LABEL[type] ?? type ?? '元素';
        return (
          <Pressable
            key={layer.id}
            accessibilityRole="button"
            accessibilityLabel={`选中 ${component.name ?? layer.id}`}
            accessibilityState={{selected: active}}
            onPress={() => editor.setSelection(layer.id)}
            style={[styles.row, active && styles.rowActive]}>
            <View style={[styles.badge, active && styles.badgeActive]}>
              <Text variant="caption" weight="800" color={active ? 'accent' : 'muted2'}>{label.slice(0, 1)}</Text>
            </View>
            <View style={styles.rowMain}>
              <TextInput
                value={String(component.name ?? layer.id)}
                onChangeText={value => editor.renameLayer(layer.id, value)}
                placeholder="名称"
                placeholderTextColor={colors.muted2}
                style={[styles.name, active && styles.nameActive]}
              />
              <Text variant="label" color="muted2" numberOfLines={1}>
                {label} · {Math.round(layer.box.w)}×{Math.round(layer.box.h)}
                {component.visible === false ? ' · 已隐藏' : ''}
                {component.locked ? ' · 已锁定' : ''}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={component.visible === false ? '显示' : '隐藏'}
              onPress={() => editor.toggleVisible(layer.id)}
              style={styles.iconBtn}>
              <Icon name={component.visible === false ? 'eyeOff' : 'eye'} size={16} color={component.visible === false ? 'muted2' : 'text'} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={component.locked ? '解锁' : '锁定'}
              onPress={() => editor.toggleLock(layer.id)}
              style={styles.iconBtn}>
              <Icon name="lock" size={16} color={component.locked ? 'accent' : 'muted2'} />
            </Pressable>
          </Pressable>
        );
      })}

      {!layers.length ? (
        <Text variant="label" color="muted2" style={styles.empty}>
          {query ? '没有匹配的元素。' : '还没有元素。'}
        </Text>
      ) : null}
    </>
  );

  if (embedded) return <View style={styles.embedded}>{body}</View>;
  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {body}
    </ScrollView>
  );
}

/* 兼容旧名字（其它地方 import 过 LayersPanel）。 */
export const LayersPanel = ElementsPanel;

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l},
  embedded: {paddingTop: 2},
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.sand,
    marginBottom: 6,
  },
  search: {flex: 1, minWidth: 0, color: colors.text, fontSize: 14, paddingVertical: 0},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: radius.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowActive: {backgroundColor: colors.accentPill, borderBottomColor: 'transparent'},
  badge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sand,
  },
  badgeActive: {backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.accent},
  rowMain: {flex: 1, minWidth: 0, gap: 1},
  name: {color: colors.text, fontSize: 14, fontWeight: '600', paddingVertical: 0},
  nameActive: {color: colors.accent},
  iconBtn: {width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 17, backgroundColor: colors.sand},
  empty: {paddingVertical: 18},
});
