/**
 * LayersPanel.tsx — 图层/排列（W04）
 * C-LINK 的 Arrange 是「点手表选部件 + 拖」，桌面端才有列表；这里给列表 + 画布联动：
 * 选中即高亮，上/下移 = `set /design/layerOrder`（一次一条撤销）。
 */
import React from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Pressable} from '../../../ui/Pressable';
import {Text} from '../../../ui/Text';
import {SectionTitle, TextField} from '../ui/controls';
import type {ProEditor} from '../useProEditor';

export function LayersPanel({editor}: {editor: ProEditor}) {
  const layers = editor.scene.layers.slice().sort((a, b) => b.order - a.order);
  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SectionTitle title="图层" subtitle="上 = 画在最上面（层序来自 ParityScene，与编译同源）" count={layers.length} />
      {layers.map(layer => {
        const component = editor.findLayer(layer.id)?.component ?? {};
        const active = editor.selection === layer.id;
        return (
          <View key={layer.id} style={[styles.row, active && styles.rowActive]}>
            <Pressable accessibilityRole="button" accessibilityState={{selected: active}} onPress={() => editor.setSelection(layer.id)} style={styles.main}>
              <View style={styles.dot} />
              <View style={{flex: 1}}>
                <TextField
                  value={String(component.name ?? layer.id)}
                  onCommit={value => editor.renameLayer(layer.id, value)}
                  placeholder="名称"
                />
                <Text variant="caption" color="muted2">
                  {String(component.type ?? layer.type)} · {Math.round(layer.box.w)}×{Math.round(layer.box.h)}
                </Text>
              </View>
            </Pressable>
            <View style={styles.buttons}>
              <Pressable accessibilityRole="button" accessibilityLabel="上移" onPress={() => editor.reorderLayer(layer.id, 1)} style={styles.iconButton}>
                <Text weight="800">↑</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="下移" onPress={() => editor.reorderLayer(layer.id, -1)} style={styles.iconButton}>
                <Text weight="800">↓</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={component.visible === false ? '显示' : '隐藏'}
                onPress={() => editor.toggleVisible(layer.id)}
                style={styles.iconButton}>
                <Text weight="800">{component.visible === false ? '◌' : '●'}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={component.locked ? '解锁' : '锁定'}
                onPress={() => editor.toggleLock(layer.id)}
                style={styles.iconButton}>
                <Text weight="800">{component.locked ? '🔒' : '🔓'}</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
      <View style={{height: 80}} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowActive: {backgroundColor: colors.accentSoft, borderRadius: radius.md},
  main: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.s},
  dot: {width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent},
  buttons: {flexDirection: 'row', gap: 4},
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sand,
  },
});
