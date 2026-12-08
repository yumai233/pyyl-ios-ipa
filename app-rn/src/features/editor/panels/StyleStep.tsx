import React from 'react';
import {LayoutAnimation, Platform, StyleSheet, UIManager, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, Layer} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {Chip} from '../../../ui/Chip';
import {StyleControls} from './StyleControls';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

type Props = {
  design: EditorDesign;
  /** 亮屏或息屏图层集合。 */
  scope: 'light' | 'aod';
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onLive: (id: string, patch: Partial<Layer>) => void;
  onCommit: (id: string, patch: Partial<Layer>) => void;
  onDelete: (id: string) => void;
  onToggleVisible: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onOpenFonts?: (kind: 'official' | 'open' | 'upload') => void;
  layoutProblems?: number;
  onFixLayout?: () => void;
};

export function StyleStep({
  design,
  scope,
  selectedId,
  onSelect,
  onLive,
  onCommit,
  onDelete,
  onToggleVisible,
  onMove,
  onOpenFonts,
  layoutProblems,
  onFixLayout,
}: Props) {
  const layers = scope === 'aod' ? design.aod.layers : design.layers;
  const selected = layers.find(l => l.id === selectedId) ?? null;

  return (
    <View style={styles.root}>
      <View style={styles.chips}>
        {layers.map(l => (
          <Chip
            key={l.id}
            label={l.name}
            selected={selectedId === l.id}
            onPress={() => onSelect(l.id)}
            style={styles.chip}
            tone={scope === 'aod' ? 'quiet' : 'default'}
          />
        ))}
      </View>

      <StyleControls
        layer={selected}
        aod={scope === 'aod'}
        onLive={patch => selected && onLive(selected.id, patch)}
        onCommit={patch => selected && onCommit(selected.id, patch)}
        onOpenFonts={onOpenFonts}
        onDelete={selected ? () => onDelete(selected.id) : undefined}
        layoutProblems={layoutProblems}
        onFixLayout={onFixLayout}
      />

      <Text variant="caption" weight="600" style={styles.listTitle}>
        图层（从上到下 = 从后到前）
      </Text>
      {layers
        .slice()
        .reverse()
        .map(l => (
          <View key={l.id} style={styles.layerRow}>
            <Pressable
              onPress={() => onToggleVisible(l.id)}
              scaleTo={0.9}
              accessibilityLabel={l.visible ? `隐藏${l.name}` : `显示${l.name}`}
              style={styles.iconBtn}>
              <Icon name={l.visible ? 'eye' : 'eyeOff'} size={18} color={l.visible ? 'text' : 'muted2'} />
            </Pressable>
            <Pressable onPress={() => onSelect(l.id)} scaleTo={0.98} style={styles.layerNameWrap}>
              <Text variant="caption" color={l.visible ? 'text' : 'muted2'}>
                {l.name}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => onCommit(l.id, {locked: !l.locked})}
              scaleTo={0.9}
              style={styles.iconBtn}
              accessibilityLabel={l.locked ? `解锁${l.name}` : `锁定${l.name}`}>
              <Icon name="lock" size={16} color={l.locked ? 'accent' : 'muted2'} />
            </Pressable>
            <Pressable
              onPress={() => onMove(l.id, 1)}
              scaleTo={0.9}
              style={styles.iconBtn}
              accessibilityLabel="上移一层">
              <Icon name="chevronDown" size={16} color="muted" />
            </Pressable>
            <Pressable
              onPress={() => onMove(l.id, -1)}
              scaleTo={0.9}
              style={styles.iconBtn}
              accessibilityLabel="下移一层">
              <Icon name="chevronRight" size={16} color="muted" />
            </Pressable>
            <Pressable
              onPress={() => {
                LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                onDelete(l.id);
              }}
              scaleTo={0.9}
              style={styles.iconBtn}
              accessibilityLabel={`删除${l.name}`}>
              <Icon name="trash" size={16} color="err" />
            </Pressable>
          </View>
        ))}
      {!layers.length ? (
        <Text variant="caption" color="muted2">
          {scope === 'aod' ? '还没有息屏图层：可以在上一步选「自定义息屏」再添加。' : '还没有图层。'}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: space.screenPadding, paddingTop: space.l},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.l},
  chip: {marginRight: space.s},
  listTitle: {marginBottom: space.s},
  layerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  iconBtn: {width: 32, height: 32, alignItems: 'center', justifyContent: 'center'},
  layerNameWrap: {flex: 1, paddingVertical: space.xs},
});
