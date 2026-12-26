import React from 'react';
import {LayoutAnimation, Platform, StyleSheet, UIManager, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, Layer} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';
import {Chip} from '../../../ui/Chip';
import {Button} from '../../../ui/Button';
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
  /** FX-2714：第 7 步一键把所有息屏元素描边化（内填背景色）。 */
  onOutlineAll?: () => void;
  /** FX-SECURITY-P1（9.5）：只给当前选中的息屏元素单独描边化。 */
  onOutlineSelected?: () => void;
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
  onOutlineAll,
  onOutlineSelected,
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

  const splitLayers = selected && SPLIT_METRIC_KINDS.includes(selected.kind)
    ? layers.filter(l => l && l.kind === selected.kind)
    : [];
  /* 2026-12-26：控件槽部件（控件槽 / 控件槽图标）的点选从第 3 步（添加元素）挪到第 4 步（样式），
     不管当前选没选中控件槽，只要稿子里有控件槽就能在这里明确点选要改 / 要删的那一块。 */
  const slotLayers = layers.filter(l => l && l.kind === 'slot');

  return (
    <View style={styles.root}>
      {/* FX-SECURITY-P1（9.5）：描边化入口只在息屏（scope === 'aod'）出现，亮屏样式里绝不显示/生效。 */}
      {scope === 'aod' && onOutlineAll ? (
        <Button
          label="所有息屏元素描边化"
          variant="secondary"
          full
          onPress={onOutlineAll}
          style={styles.outlineBtn}
        />
      ) : null}
      {scope === 'aod' && selected && onOutlineSelected ? (
        <Button
          label={`只描边选中元素${selected.name ? `（${selected.name}）` : ''}`}
          variant="secondary"
          full
          onPress={onOutlineSelected}
          style={styles.outlineBtn}
        />
      ) : null}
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

      {/* 2026-12-26：控件槽部件点选（原在第 3 步底部，站长要求挪到第 4 步样式里）。 */}
      {slotLayers.length ? (
        <View style={styles.slotParts}>
          <Text variant="label" color="muted2">控件槽部件（点选要改/要删的那一块）</Text>
          <View style={styles.partRow}>
            {slotLayers.map(layer => {
              const on = layer.id === selectedId;
              const hidden = layer.visible === false;
              return (
                <Pressable
                  key={`slot-part-${layer.id}`}
                  onPress={() => onSelect(layer.id)}
                  accessibilityRole="button"
                  accessibilityLabel={layer.iconOnly ? '选中控件槽图标' : '选中控件槽'}
                  accessibilityState={{selected: on}}
                  style={[styles.partChip, on && styles.partChipOn]}>
                  <Text variant="label" weight="700" color={on ? 'accent' : 'text'}>
                    {layer.iconOnly ? '控件槽图标' : '控件槽'}{hidden ? '（隐藏）' : ''}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* FX-2714：控件槽数据层 / 独立图标层（含隐藏图标）都能在这里直接点选，选中后即可改样式或删除。 */}
      {selected && selected.kind !== 'slot' && splitLayers.length > 1 ? (
        <View style={styles.partRow}>
          {splitLayers.map(layer => {
            const on = layer.id === selectedId;
            return (
              <Pressable
                key={`part-${layer.id}`}
                onPress={() => onSelect(layer.id)}
                accessibilityRole="button"
                accessibilityLabel={layer.iconOnly ? `选中${selected.kind}图标` : `选中${selected.kind}`}
                accessibilityState={{selected: on}}
                style={[styles.partChip, on && styles.partChipOn]}>
                <Text variant="label" weight="700" color={on ? 'accent' : 'text'}>
                  {selected.kind === 'slot'
                    ? (layer.iconOnly ? '控件槽图标' : '控件槽')
                    : (layer.iconOnly ? '图标' : '数据')}{layer.visible === false ? '（隐藏）' : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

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
  outlineBtn: {marginBottom: space.m},
  slotParts: {marginBottom: space.m, gap: 6},
  partRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: space.m},
  partChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
  },
  partChipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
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
