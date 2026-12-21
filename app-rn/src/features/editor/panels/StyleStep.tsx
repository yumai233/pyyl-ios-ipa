import React from 'react';
import {LayoutAnimation, Platform, StyleSheet, UIManager, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, Layer} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {Chip} from '../../../ui/Chip';
import {StyleControls} from './StyleControls';
import {SPLIT_METRIC_KINDS, targetById} from '../wizard/createDesign';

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
  onFixLayout?: () => void;
  slotPreviewOverride?: string;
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
  onFixLayout,
  slotPreviewOverride = '',
}: Props) {
  const layers = scope === 'aod' ? design.aod.layers : design.layers;
  const selected = layers.find(l => l.id === selectedId) ?? null;
  /* FX-2672：控件槽「显示图标」开关回显的是独立图标层是否可见（不是数据层自带图标）。 */
  const splitIconOn = selected && selected.kind === 'slot' && selected.iconOnly !== true
    ? layers.some(l => l.kind === 'slot' && l.iconOnly === true && l.visible !== false)
    : false;
  /* FX-2681：拆分指标的「数据层 ↔ 独立图标层」配对（供「统一颜色」一键同步两者颜色）。 */
  const sibling = selected && SPLIT_METRIC_KINDS.includes(selected.kind)
    ? (layers.find(l => l.id !== selected.id && l.kind === selected.kind
        && (selected.iconOnly === true ? l.iconOnly !== true : l.iconOnly === true)) ?? null)
    : null;

  return (
    <View style={styles.root}>
      {selected ? (
        <View style={styles.currentRow}>
          <Text variant="caption" color="muted2" numberOfLines={1} style={styles.currentName}>
            正在改：{selected.name}
          </Text>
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
        onFixLayout={onFixLayout}
        screen={targetById(design.targetId)?.width || 466}
        slotPreviewOverride={slotPreviewOverride}
        splitIconOn={splitIconOn}
        sibling={sibling}
        onPatchSibling={(id, patch) => onCommit(id, patch)}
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
