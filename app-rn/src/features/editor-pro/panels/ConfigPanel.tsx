/**
 * ConfigPanel.tsx — A 层（config / AODconfig）面板
 *
 * 「所有键都有入口」在这里落地：字段来自 `editor-core/panels.mjs`（796 键，工具生成），
 * 每个字段一个控件；写回只走 `setConfig`（touched 表），所以没碰的键永远保持原文。
 */
import React, {useMemo, useState} from 'react';
import {ScrollView, StyleSheet, TextInput, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {getConfig, panelForZone, valueShapeOf, type PanelField} from '../../../editor-core';
import type {ProEditor} from '../useProEditor';
import {ColorField, FieldRow, PointField, RectField, SectionTitle, TextField} from '../ui/controls';

type Props = {editor: ProEditor; zone: string};

function controlFor(field: PanelField, value: string | undefined) {
  const shape = valueShapeOf(value ?? field.sample ?? '');
  if (shape === 'rect' || field.control === 'rect') return 'rect';
  if (shape === 'point' || field.control === 'point') return 'point';
  if (field.control === 'color') return 'color';
  if (field.control === 'number' || shape === 'number' || shape === 'numberList') return 'number';
  return 'text';
}

export function ConfigPanel({editor, zone}: Props) {
  const {project, mainConfig, setConfigForSelectedZone, version} = editor;
  const [query, setQuery] = useState('');
  const panel = useMemo(() => panelForZone(zone), [zone]);
  const path = useMemo(() => {
    if (zone === 'anim' || zone === 'misc') return mainConfig;
    return mainConfig;
  }, [zone, mainConfig]);

  if (!panel) {
    return (
      <View style={styles.empty}>
        <Text color="muted">这个面板没有字段（zone: {zone}）</Text>
      </View>
    );
  }

  const fields = panel.fields.filter(field => {
    if (!query.trim()) return true;
    const needle = query.trim().toLowerCase();
    return field.key.toLowerCase().includes(needle) || field.label.includes(needle);
  });

  const readValue = (field: PanelField) => (path ? getConfig(project, path, field.key) : undefined);

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SectionTitle title={panel.title} subtitle={panel.subtitle} count={panel.count} />
      <View style={styles.toolbar}>
        <TextInput
          style={styles.search}
          placeholder="搜索键名或中文名"
          placeholderTextColor={colors.tertiary}
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="搜索键"
        />
        <Text variant="caption" color="muted2">
          {fields.length}/{panel.count}
        </Text>
      </View>
      {!path ? (
        <View style={styles.notice}>
          <Text variant="caption" color="warn">
            这个工程没有带模板包（新建稿）。config 键要等第一次编译/导出后才有；当前面板只读。
          </Text>
        </View>
      ) : null}
      {fields.map(field => {
        const value = readValue(field);
        const control = controlFor(field, value);
        const commit = (next: string | null) => {
          if (!path) return;
          setConfigForSelectedZone(path, field.key, next === '' ? null : next);
        };
        return (
          <FieldRow key={field.key} label={field.label} hint={field.key}>
            {control === 'rect' ? (
              <RectField value={value} onCommit={commit} />
            ) : control === 'point' ? (
              <PointField value={value} onCommit={commit} />
            ) : control === 'color' ? (
              <ColorField value={value} onCommit={commit} />
            ) : (
              <TextField
                value={String(value ?? '')}
                placeholder={field.sample || '（空）'}
                keyboard={control === 'number' ? 'numeric' : 'default'}
                onCommit={commit}
              />
            )}
          </FieldRow>
        );
      })}
      {!fields.length ? (
        <Text variant="caption" color="muted2" style={styles.noHit}>
          没有匹配的键。
        </Text>
      ) : null}
      <View style={{height: 60}} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {paddingHorizontal: space.l},
  empty: {padding: space.xl, alignItems: 'center'},
  toolbar: {flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: space.s},
  search: {
    flex: 1,
    minHeight: 38,
    borderRadius: radius.pill,
    backgroundColor: colors.sand,
    paddingHorizontal: space.m,
    color: colors.text,
    fontSize: 14,
  },
  notice: {padding: space.s, borderRadius: radius.md, backgroundColor: colors.accentSoft, marginBottom: space.s},
  noHit: {paddingVertical: space.l, textAlign: 'center'},
});
