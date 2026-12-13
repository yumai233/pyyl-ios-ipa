import React from 'react';
import {StyleSheet, View} from 'react-native';
import {colors, radius, space} from '../../../design/tokens';
import type {EditorDesign, LayerKind} from '../../../domain/types';
import {Text} from '../../../ui/Text';
import {Pressable} from '../../../ui/Pressable';
import {Icon} from '../../../ui/Icon';

type Props = {
  design: EditorDesign;
  selectedId?: string | null;
  onChange: (patch: Partial<EditorDesign['aod']>) => void;
  onAddAodLayer: (kind: LayerKind) => void;
  onSelect?: (id: string) => void;
  onDelete?: (id: string) => void;
  mip: boolean;
};

const AOD_KINDS: {kind: LayerKind; label: string; hint: string; icon: 'dial' | 'heart' | 'battery' | 'sliders'}[] = [
  {kind: 'steps', label: '步数', hint: '实时', icon: 'dial'},
  {kind: 'heart', label: '心率', hint: '实时', icon: 'heart'},
  {kind: 'battery', label: '电量', hint: '百分比', icon: 'battery'},
  {kind: 'slot', label: '控件槽', hint: '可切换', icon: 'sliders'},
];

export function AodStep({design, selectedId, onChange, onAddAodLayer, onSelect, onDelete, mip}: Props) {
  const current = design.aod.layers.find(l => l.id === selectedId) ?? null;

  return (
    <View style={styles.root}>
      <View style={styles.aodCurrent}>
        <View style={styles.aodBadge}>
          <Text variant="label" weight="800" color="onAccent">
            息屏
          </Text>
        </View>
        <Text variant="label" color="onAccent" style={styles.aodCurrentText}>
          正在编辑息屏
        </Text>
      </View>
      {mip ? (
        <View style={styles.mipNote}>
          <Icon name="info" size={16} color="warn" />
          <Text variant="caption" color="warn" style={styles.mipText}>
            这台没有息屏，这一步会跳过。
          </Text>
        </View>
      ) : null}

      {current ? (
        <View style={styles.currentRow}>
          <Text variant="caption" color="muted2" numberOfLines={1} style={styles.currentName}>
            正在改：{current.name}
          </Text>
          {onDelete ? (
            <Pressable onPress={() => onDelete(current.id)} scaleTo={0.94} style={styles.currentDel}>
              <Text variant="label" color="err">
                删掉
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <Pressable
        onPress={() => onChange({mode: design.aod.mode === 'follow' ? 'custom' : 'follow'})}
        scaleTo={0.98}
        style={[styles.followTop, design.aod.mode === 'follow' && styles.followOn]}>
        <View style={styles.chipMain}>
          <View style={[styles.chipIcon, design.aod.mode === 'follow' && styles.chipIconOn]}>
            <Icon name="check" size={14} color={design.aod.mode === 'follow' ? 'onAccent' : 'accent'} />
          </View>
          <View style={styles.followMeta}>
            <Text variant="caption" weight="700" color={design.aod.mode === 'follow' ? 'accent' : 'text'}>
              {design.aod.mode === 'follow' ? '一键跟随亮屏（已开启）' : '一键跟随亮屏'}
            </Text>
            <Text variant="label" color="muted2" numberOfLines={2}>
              {design.aod.mode === 'follow'
                ? '再点一下可改成「单独加息屏元素」。'
                : '开启后息屏直接用亮屏的布局，不需要单独加元素。'}
            </Text>
          </View>
        </View>
      </Pressable>

      <Text variant="label" color="muted2" style={styles.gridHint}>
        {design.aod.mode === 'follow'
          ? '跟随亮屏时下面的按钮不可用；要单独加元素，先关掉「一键跟随亮屏」。'
          : '或者自己选几项息屏要显示的数据：'}
      </Text>
      <View style={styles.grid}>
        {AOD_KINDS.map(k => {
          const existing = design.aod.layers.find(l => l.kind === k.kind);
          const exists = Boolean(existing);
          const follow = design.aod.mode === 'follow';
          return (
            <Pressable
              key={k.kind}
              onPress={() => {
                if (follow) return;
                if (existing && onSelect) onSelect(existing.id);
                else onAddAodLayer(k.kind);
              }}
              disabled={follow}
              scaleTo={0.97}
              accessibilityLabel={follow ? '跟随亮屏时不可单独添加' : exists ? `${k.label}，已添加` : `添加息屏${k.label}`}
              style={[styles.chip, exists && styles.chipOn, follow && styles.chipDisabled]}>
              <View style={styles.chipMain}>
                <View style={[styles.chipIcon, exists && styles.chipIconOn]}>
                  <Icon name={k.icon} size={14} color={exists ? 'onAccent' : 'accent'} />
                </View>
                <Text variant="caption" weight="600" numberOfLines={1} style={[styles.chipLabel, exists && styles.chipLabelOn]}>
                  {k.label}
                </Text>
              </View>
              <Text variant="label" color={exists ? 'text' : 'muted2'} numberOfLines={1} style={styles.chipHint}>
                {exists ? '已添加' : k.hint}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {paddingHorizontal: 12, paddingTop: 10},
  aodCurrent: {flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: space.m, padding: 10, borderRadius: radius.sm, backgroundColor: '#000000'},
  aodBadge: {paddingHorizontal: space.m, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: colors.accent},
  aodCurrentText: {opacity: 0.86},
  mipNote: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    padding: space.m,
    marginBottom: space.l,
  },
  mipText: {marginLeft: space.s, flex: 1},
  currentRow: {flexDirection: 'row', alignItems: 'center', marginBottom: space.s},
  currentName: {flex: 1, minWidth: 0},
  currentDel: {paddingHorizontal: space.s, paddingVertical: 4},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: space.s},
  gridHint: {marginTop: space.s, marginBottom: space.s},
  followTop: {
    marginBottom: space.s,
    minHeight: 64,
    justifyContent: 'center',
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
  },
  followMeta: {flex: 1, minWidth: 0},
  chip: {
    /* FX-2208：固定两列等宽（48.5%），不再靠 flexGrow + minWidth 猜 —— 四张卡左右一定对齐。 */
    width: '48.5%',
    flexGrow: 0,
    flexShrink: 0,
    minHeight: 72,
    justifyContent: 'center',
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
  },
  chipOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
  /* FX-2237aq：跟随亮屏时，单独加元素的按钮不可用（灰掉，不响应）。 */
  chipDisabled: {opacity: 0.45},
  chipMain: {flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0},
  chipIcon: {
    width: 26,
    height: 26,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  chipIconOn: {backgroundColor: colors.accent},
  chipLabel: {flex: 1, minWidth: 0},
  chipLabelOn: {color: colors.accent},
  chipHint: {marginTop: 4},
  follow: {
    marginTop: space.l,
    minHeight: 68,
    justifyContent: 'center',
    paddingHorizontal: space.m,
    paddingVertical: space.m,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.panel2,
  },
  followOn: {borderColor: colors.accent, backgroundColor: colors.accentSoft},
});
