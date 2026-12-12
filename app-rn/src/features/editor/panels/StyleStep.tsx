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
      {selected ? (
        <View style={styles.currentRow}>
          <Text variant="caption" color="muted2" numberOfLines={1} style={styles.currentName}>
            正在改：{selected.name}
          </Text>
          <Pressable onPress={() => onDelete(selected.id)} scaleTo={0.94} style={styles.currentDel}>
            <Text variant="label" color="err">
              删掉
            </Text>
          </Pressable>
        </View>
      ) : (
        <Text variant="caption" color="muted2" style={styles.empty}>
          先在画布上点一个元素。
        </Text>
      )}

      {selected && scope === 'light' && selected.autoContrast ? (
        <Text variant="label" color="muted2" style={styles.autoHint}>
          颜色和阴影正在跟随壁纸明暗（手动改色后会退出自动）
        </Text>
      ) : null}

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
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: 12, paddingTop: 10},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginBottom: space.l},
  currentRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.m},
  currentName: {flex: 1, minWidth: 0},
  currentDel: {paddingHorizontal: space.s, paddingVertical: 4},
  autoHint: {marginBottom: space.s},
  empty: {marginBottom: space.m},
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
